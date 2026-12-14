import { Router } from 'express';
import type { RequestHandler } from 'express';
import { documentoCorrespondeACliente } from '../clientes/documentos.js';
import { evaluarPrestamo, estadoDeCliente, estadoDeCuota, fechaPeru, centimos } from './estados.js';
import { z } from 'zod';
import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { requireRole } from '../../middleware/require-role.js';
import { bloquearCaja, cajaAbierta } from '../cajas/cajas.routes.js';
import { centimosDeMonto, convertirFecha, dinero, generarCronograma, MAX_CUOTAS_TECNICO } from './calculo.js';

import { calcularPago, clasificarCartera, saldoCuota, saldoPrestamo, iso, visibleEnCartera } from './cobranzas.js';
import { configuracionCheckout, crearCheckoutPrueba, esEntornoCheckoutAcademico, estadoCheckoutPrueba, leerCheckoutPrueba, recuperarPagoPrueba } from './mercado-pago-prueba.js';
import {
  abrirProntoPaga, configuracionProntoPaga, ErrorProntoPaga, idProntoPaga, mediosProntoPaga, verificarProntoPaga,
  type ConfigProntoPaga,
} from './prontopaga.js';
import type { CobroProntoPaga, MedioPago } from '../../../generated/prisma/client.js';
import type { OrdenMercadoPago } from '../../../generated/prisma/client.js';
import { cancelarOrdenMercadoPago, configMercadoPagoOrders, crearOrdenMercadoPago, ErrorMercadoPagoOrders, firmaWebhookMercadoPago,
  consultarImporteMercadoPago, leerOrdenMercadoPago, medioMercadoPago, prepararOrdenMercadoPago, resultadoOrden } from './mercado-pago-orders.js';

const router = Router();
router.use(requireAuth, requireRole('ASESOR'));

const detalleIncluido = {
  cliente: { select: { nombres: true, apellidos: true, numeroDocumento: true, tipoDocumento: true } },
  empresa: { select: { razonSocial: true, ruc: true } },
  agencia: { select: { nombre: true } },
  cuotas: { orderBy: { numeroCuota: 'asc' } },
  pagos: {
    orderBy: [{ fechaPago: 'desc' }, { creadoEn: 'desc' }],
    include: { agencia: { select: { nombre: true } }, cuota: { select: { numeroCuota: true } },
      trabajador: { select: { nombres: true, apellidos: true } } },
  },
} satisfies Prisma.PrestamoInclude;

function detallePrestamo(prestamo: Prisma.PrestamoGetPayload<{ include: typeof detalleIncluido }>) {
  const hoy = fechaPeru();
  const estado = evaluarPrestamo(prestamo, hoy);
  const saldo = saldoPrestamo(prestamo, hoy);
  return { ...prestamo, ...estado, ...clasificarCartera(prestamo, hoy, estado.estadoCalculado), fechaCorte: hoy,
    cuotas: prestamo.cuotas.map(c => {
      const saldo = saldoCuota(c);
      return { ...c, estadoVisible: estadoDeCuota(c, hoy), saldoCuotaCentimos: saldo.total,
        saldoCapitalCentimos: saldo.capital, saldoInteresCentimos: saldo.interes };
    }),
    moraCentimos: saldo.mora, saldoTotalCentimos: saldo.total,
  };
}

const identidadOperacion = z.object({
  clienteId: z.string().uuid(),
  tipoDocumentoOperacion: z.enum(['DNI', 'RUC10', 'RUC20']),
  numeroDocumentoOperacion: z.string().trim().min(8).max(11),
  empresaId: z.string().uuid().optional(),
}).strict();
const solicitud = identidadOperacion.extend({
  monto: z.string().trim(),
  plazoMeses: z.number().int().min(1).max(MAX_CUOTAS_TECNICO),
  fechaPrestamo: z.string(),
});

class ReglaNegocioError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

function interpretar(body: unknown) {
  const parsed = solicitud.safeParse(body);
  if (!parsed.success) throw new ReglaNegocioError(400, 'Indica un cliente, monto, fecha y plazo válidos.');
  try {
    const montoCentimos = centimosDeMonto(parsed.data.monto);
    const fecha = convertirFecha(parsed.data.fechaPrestamo);
    return { ...parsed.data, montoCentimos, fecha };
  } catch (error) {
    throw new ReglaNegocioError(400, error instanceof Error ? error.message : 'Datos inválidos.');
  }
}

async function comprobarCliente(clienteId: string, cliente: Pick<typeof prisma, 'cliente'>) {
  const existente = await cliente.cliente.findUnique({
    where: { id: clienteId }, select: { id: true, nombres: true, apellidos: true, tipoDocumento: true,
      numeroDocumento: true, proveedorIdentidad: true },
  });
  if (!existente || !existente.proveedorIdentidad) {
    throw new ReglaNegocioError(400, 'Selecciona un cliente registrado con datos consultados al proveedor.');
  }
  return existente;
}

async function consultarElegibilidad(datos: z.infer<typeof identidadOperacion>, db: Pick<typeof prisma, 'cliente' | 'empresa' | 'prestamo'>) {
  const cliente = await comprobarCliente(datos.clienteId, db);
  await validarDocumentoDelPrestamo(cliente, datos, db);
  const prestamos = await db.prestamo.findMany({
    where: datos.empresaId ? { empresaId: datos.empresaId } : { clienteId: cliente.id, empresaId: null },
    select: {
      estado: true, moraPendiente: true, moraCalculadaHasta: true, moraSuspendidaHasta: true,
      cuotas: { select: { fechaVencimiento: true, estado: true, montoCuota: true, capital: true, interes: true, capitalPagado: true, interesPagado: true } },
    },
  });
  const hoy = fechaPeru();
  const estado = estadoDeCliente(prestamos.map(p => evaluarPrestamo(p, hoy).estadoCalculado));
  const sujeto = datos.empresaId ? 'La empresa' : 'El solicitante';
  const motivo = estado === 'EXTRAJUDICIAL' ? `${sujeto} tiene un préstamo en cobranza judicial.`
    : estado === 'MOROSO' ? `${sujeto} tiene cuotas o mora pendientes de regularización.` : null;
  return { cliente, estado, motivo };
}

async function validarDocumentoDelPrestamo(
  cliente: { id: string; tipoDocumento: 'DNI' | 'RUC10' | 'RUC20'; numeroDocumento: string },
  datos: { tipoDocumentoOperacion: 'DNI' | 'RUC10' | 'RUC20'; numeroDocumentoOperacion: string; empresaId?: string },
  db: Pick<typeof prisma, 'empresa'>,
) {
  if (cliente.tipoDocumento === 'RUC20') throw new ReglaNegocioError(400, 'La ficha principal del deudor debe ser de persona natural.');
  if (datos.tipoDocumentoOperacion === 'RUC20') {
    if (!datos.empresaId || !/^20\d{9}$/.test(datos.numeroDocumentoOperacion)) {
      throw new ReglaNegocioError(400, 'Selecciona una empresa RUC 20 registrada con representante legal.');
    }
    const empresa = await db.empresa.findUnique({ where: { id: datos.empresaId }, select: {
      ruc: true, representanteId: true, representacionRevisadaEn: true,
    } });
    if (!empresa || empresa.ruc !== datos.numeroDocumentoOperacion || empresa.representanteId !== cliente.id || !empresa.representacionRevisadaEn) {
      throw new ReglaNegocioError(400, 'La empresa no está vinculada al representante seleccionado. Revisa los datos de RUC 20.');
    }
    return;
  }
  if (datos.empresaId) throw new ReglaNegocioError(400, 'Una operación personal no debe asociar una empresa.');
  if (!documentoCorrespondeACliente({ tipoDocumento: cliente.tipoDocumento, numeroDocumento: cliente.numeroDocumento }, {
    tipoDocumento: datos.tipoDocumentoOperacion,
    numeroDocumento: datos.numeroDocumentoOperacion,
  })) {
    throw new ReglaNegocioError(400, 'El documento presentado no pertenece a este cliente. Comprueba su DNI o RUC 10.');
  }
}

function cronogramaValidado(datos: ReturnType<typeof interpretar>) {
  try { return generarCronograma(datos.montoCentimos,datos.plazoMeses,datos.fechaPrestamo); }
  catch(e) { throw new ReglaNegocioError(400,e instanceof Error?e.message:'Cronograma inválido.'); }
}

function responderError(res: import('express').Response, next: import('express').NextFunction, error: unknown) {
  if (error instanceof ReglaNegocioError) { res.status(error.status).json({ message: error.message }); return; }
  next(error);
}

router.get('/elegibilidad', async (req, res, next) => {
  const identidad = identidadOperacion.safeParse(req.query);
  if (!identidad.success) { res.status(400).json({ message: 'Selecciona un documento registrado.' }); return; }
  try {
    const { estado, motivo } = await consultarElegibilidad(identidad.data, prisma);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ estado, motivo });
  } catch (e) { responderError(res, next, e); }
});

router.post('/simular', async (req, res, next) => {
  try {
    const datos = interpretar(req.body);
    const { cliente, motivo } = await consultarElegibilidad(datos, prisma);
    if (motivo) throw new ReglaNegocioError(409, motivo);
    const cronograma = cronogramaValidado(datos);
    res.json({
      cliente,
      documentoOperacion: { tipoDocumento: datos.tipoDocumentoOperacion, numeroDocumento: datos.numeroDocumentoOperacion },
      cronograma,
    });
  } catch (e) { responderError(res, next, e); }
});

router.post('/', async (req, res, next) => {
  try {
    const datos = interpretar(req.body);
    const cronograma = cronogramaValidado(datos);
    const trabajador = res.locals.trabajador as { id: string; agencia: { id: string } };
    // Comprobación y creación dentro de la misma operación transaccional.
    const registrado = await prisma.$transaction(async tx => {
      await bloquearCaja(tx, trabajador.id);
      const caja = await cajaAbierta(tx, trabajador);
      if (!caja) throw new ReglaNegocioError(409, 'Abre tu caja en la sucursal antes de desembolsar el préstamo.');
      // Las altas simultáneas del mismo deudor comparten este bloqueo.
      if (datos.tipoDocumentoOperacion === 'RUC20' && datos.empresaId) {
        await tx.$queryRaw`SELECT "id" FROM "Empresa" WHERE "id" = ${datos.empresaId} FOR UPDATE`;
      } else {
        await tx.$queryRaw`SELECT "id" FROM "Cliente" WHERE "id" = ${datos.clienteId} FOR UPDATE`;
      }
      const { motivo } = await consultarElegibilidad(datos, tx);
      if (motivo) throw new ReglaNegocioError(409, motivo);
      const nuevoPrestamo = await tx.prestamo.create({
        data: {
          clienteId: datos.clienteId,
          agenciaId: trabajador.agencia.id,
          trabajadorId: trabajador.id,
          cajaId: caja.id,
          empresaId: datos.tipoDocumentoOperacion === 'RUC20' ? datos.empresaId : null,
          monto: dinero(datos.montoCentimos),
          plazoMeses: datos.plazoMeses,
          fechaPrestamo: datos.fecha,
          tipoDocumentoOperacion: datos.tipoDocumentoOperacion,
          numeroDocumentoOperacion: datos.numeroDocumentoOperacion,
          tea: '0.30', baseDias: 360, diasPeriodo: 30,
          cuotaFija: cronograma.cuotaFija,
          interesTotal: cronograma.interesTotal,
          montoTotal: cronograma.montoTotal,
          cuotas: {
            create: cronograma.cuotas.map(c => ({
              numeroCuota: c.numeroCuota,
              fechaVencimiento: convertirFecha(c.fechaVencimiento),
              capital: c.capital, interes: c.interes,
              montoCuota: c.montoCuota, saldoRestante: c.saldoRestante,
            })),
          },
        },
        include: detalleIncluido,
      });
      // La operación presencial asocia al cliente a esta agencia, sin duplicarlo.
      await tx.clienteAgencia.upsert({
        where: { clienteId_agenciaId: { clienteId: datos.clienteId, agenciaId: trabajador.agencia.id } },
        create: { clienteId: datos.clienteId, agenciaId: trabajador.agencia.id, trabajadorId: trabajador.id },
        update: {},
      });
      return detallePrestamo(nuevoPrestamo);
    });
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json({ id: registrado.id, prestamo: registrado, message: 'Préstamo y cronograma registrados correctamente.' });
  } catch (e) { responderError(res, next, e); }
});

const filtrosListado = z.object({
  pagina: z.coerce.number().int().min(1).max(100000).default(1),
  buscar: z.string().trim().max(100).default(''),
  estado: z.enum(['INICIAL', 'TODOS', 'VIGENTE', 'MOROSO', 'EXTRAJUDICIAL', 'LIQUIDADO', 'HOY', 'SEMANA']).default('INICIAL'),
  agencia: z.enum(['AUTO','PROPIA', 'TODAS']).default('AUTO'),
});

router.get('/', async (req, res, next) => {
  const parsed = filtrosListado.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ message: 'Filtros de préstamos no válidos.' });
    return;
  }
  try {
    const { pagina, buscar, estado, agencia } = parsed.data;
    const trabajador = res.locals.trabajador as { agencia: { id: string } };
    const donde: Prisma.PrestamoWhereInput = agencia === "TODAS" || (agencia === "AUTO" && buscar) ? {} : { agenciaId: trabajador.agencia.id };
    // El estado visible se calcula con las cuotas, no se persiste un texto que pueda quedarse obsoleto.

    // Cada palabra puede coincidir en nombres, apellidos o documento.
    // Búsqueda explícita entre agencias; la cartera inicial se limita a la propia.
    const palabras = buscar.split(/\s+/).filter(Boolean).slice(0, 8);
    if (palabras.length) {
      donde.AND = palabras.map(palabra => ({
        OR: [
          { cliente: { is: { nombres: { contains: palabra, mode: 'insensitive' } } } },
          { cliente: { is: { apellidos: { contains: palabra, mode: 'insensitive' } } } },
          { cliente: { is: { numeroDocumento: { contains: palabra } } } },
          { numeroDocumentoOperacion: { contains: palabra } },
          { empresa: { is: { razonSocial: { contains: palabra, mode: 'insensitive' } } } },
        ],
      }));
    }

    const porPagina = 10;
    const todosLosPrestamos = await prisma.prestamo.findMany({
        where: donde,
        orderBy: [{ creadoEn: 'desc' }, { id: 'desc' }],
        select: {
          id: true, fechaPrestamo: true, monto: true, plazoMeses: true,
          cuotaFija: true, montoTotal: true, estado: true, moraPendiente: true, moraCalculadaHasta: true, moraSuspendidaHasta: true,
          tipoDocumentoOperacion: true, numeroDocumentoOperacion: true,
          cliente: { select: { nombres: true, apellidos: true, numeroDocumento: true, tipoDocumento: true } },
          empresa: { select: { razonSocial: true, ruc: true } },
          agencia: { select: { nombre: true } },
          cuotas: { select: { estado: true, fechaVencimiento: true, montoCuota: true, capital: true, interes: true, capitalPagado: true, interesPagado: true } },
        },
      });
    const hoy = fechaPeru();
    const evaluados = todosLosPrestamos.map(({ cuotas, ...datos }) => {
      const p = {...datos, cuotas};
      const e = evaluarPrestamo(p,hoy);
      return {...datos,...e,...clasificarCartera(p,hoy,e.estadoCalculado)};
    });
    const filtrados = evaluados.filter(p=>visibleEnCartera(p,estado,!buscar && agencia!=='TODAS'));
    // Priorizar cartera de cobro: atrasados, hoy, semana, restantes.
    const orden = { rojo:0, amarillo:1, verde:2, neutro:3, negro:4 };
    filtrados.sort((a,b)=>orden[a.color]-orden[b.color] || (a.proximoVencimiento??'9999').localeCompare(b.proximoVencimiento??'9999'));
    const total = filtrados.length;
    const prestamos = filtrados.slice((pagina - 1) * porPagina, pagina * porPagina);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ fechaCorte: hoy, prestamos, total, pagina, porPagina, totalPaginas: Math.max(1, Math.ceil(total / porPagina)) });
  } catch (e) { next(e); }
});

router.get('/:id', async (req, res, next) => {
  const id = req.params.id;
  if (typeof id !== 'string' || !z.string().uuid().safeParse(id).success) {
    res.status(400).json({ message: 'Identificador de préstamo inválido.' }); return;
  }
  try {
    const prestamo = await prisma.prestamo.findUnique({ where: { id }, include: detalleIncluido });
    if (!prestamo) { res.status(404).json({ message: 'Préstamo no encontrado.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ prestamo: detallePrestamo(prestamo) });

  } catch (e) { next(e); }
});

const solicitudPago = z.object({
  cuotaId:z.string().uuid(), claveOperacion:z.string().uuid(),
  monto:z.string().regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/),
  medio:z.enum(['EFECTIVO','YAPE','TRANSFERENCIA']),
  referencia:z.string().trim().max(100).optional(),
}).strict();

router.post('/:id/checkout-prueba', async (req, res, next) => {
  if (!esEntornoCheckoutAcademico()) {
    res.sendStatus(404);
    return;
  }
  const config = configuracionCheckout();
  if (!config) {
    res.status(503).json({ message: 'Falta configurar la cuenta de prueba de Mercado Pago.' });
    return;
  }
  const id = z.uuid().safeParse(req.params.id);
  const datos = solicitudPago.pick({ cuotaId: true, monto: true }).safeParse(req.body);
  const monto = datos.success ? centimos(datos.data.monto) : 0;
  if (!id.success || !datos.success || monto < 100 || monto > 500) {
    res.status(400).json({ message: 'Para probar Mercado Pago elige una cuota e ingresa entre S/ 1 y S/ 5.' });
    return;
  }
  try {
    const prestamo = await prisma.prestamo.findUnique({ where: { id: id.data }, include: { cuotas: true } });
    if (!prestamo) throw new ReglaNegocioError(404, 'Préstamo no encontrado.');
    const hoy = fechaPeru();
    if (hoy < iso(prestamo.fechaPrestamo)) throw new ReglaNegocioError(400, 'El préstamo tiene una fecha futura.');
    try {
      calcularPago(prestamo, datos.data.cuotaId, monto, hoy);
    } catch (error) {
      throw new ReglaNegocioError(400, error instanceof Error ? error.message : 'Pago inválido.');
    }
    try {
      const checkout = await crearCheckoutPrueba(config, {
        prestamoId: id.data, cuotaId: datos.data.cuotaId, trabajadorId: res.locals.trabajador.id, monto,
      });
      res.status(201).json(checkout);
    } catch {
      res.status(502).json({ message: 'Mercado Pago no abrió el checkout. Revisa la cuenta y las credenciales de prueba.' });
    }
  } catch (error) { responderError(res, next, error); }
});

router.post('/:id/checkout-prueba/estado', async (req, res, next) => {
  const config = configuracionCheckout();
  if (!config) { res.sendStatus(404); return; }
  const entrada = z.object({ comprobacion: z.string().max(1600) }).strict().safeParse(req.body);
  const intento = entrada.success
    ? await leerCheckoutPrueba(config, entrada.data.comprobacion).catch(() => null)
    : null;
  if (!intento || intento.prestamoId !== req.params.id || intento.trabajadorId !== res.locals.trabajador.id) {
    res.status(400).json({ message: 'La sesión de pago de prueba venció o no corresponde a este préstamo.' });
    return;
  }
  const resultado = await estadoCheckoutPrueba(config, intento).catch(() => null);
  if (!resultado) {
    res.status(502).json({ message: 'Mercado Pago no respondió a la consulta de estado.' });
    return;
  }
  if (resultado.estado !== 'APROBADO' || !intento.cuotaId || !resultado.operacion || !resultado.medio) {
    res.json({ estado: resultado.estado });
    return;
  }
  try {
    const pago = await registrarPagoCuota(intento.prestamoId, {
      cuotaId: intento.cuotaId, claveOperacion: intento.referencia, medio: resultado.medio,
      referencia: `Mercado Pago prueba ${resultado.operacion}`,
    }, intento.monto, res.locals.trabajador);
    res.json({ estado: 'APROBADO', pagoId: pago.id });
  } catch (error) {
    if (error instanceof ReglaNegocioError) {
      res.status(409).json({ message: 'Mercado Pago aprobó la prueba, pero el pago no pudo aplicarse. Revisa el historial y el saldo antes de intentar otro pago.' });
      return;
    }
    next(error);
  }
});

router.post('/:id/checkout-prueba/recuperar', async (req, res, next) => {
  const config = configuracionCheckout();
  if (!config) { res.sendStatus(404); return; }
  const id = z.uuid().safeParse(req.params.id);
  const entrada = z.object({ cuotaId: z.uuid(), operacion: z.string().trim().regex(/^\d{1,20}$/) }).strict().safeParse(req.body);
  if (!id.success || !entrada.success) {
    res.status(400).json({ message: 'Indica la cuota y el número de operación del pago de prueba.' });
    return;
  }
  const { cuotaId, operacion } = entrada.data;
  const pago = await recuperarPagoPrueba(config, operacion).catch(() => null);
  if (!pago) {
    res.status(422).json({ message: 'No se pudo verificar una operación de prueba aprobada para esta demo.' });
    return;
  }
  try {
    const pagoRegistrado = await registrarPagoCuota(id.data, {
      cuotaId, claveOperacion: pago.referencia, medio: pago.medio, referencia: `Mercado Pago prueba ${operacion}`,
    }, pago.monto, res.locals.trabajador);
    res.json({ pagoId: pagoRegistrado.id });
  } catch (error) { responderError(res, next, error); }
});

type ReceptorPago = { id: string; agencia: { id: string } };

async function registrarPagoCuota(id: string, d: {
  cuotaId: string; claveOperacion: string; medio: MedioPago; referencia?: string;
}, monto: number, trabajador: ReceptorPago, presencial = false) {
  const hoy=fechaPeru();
  return prisma.$transaction(async tx=>{
      if (presencial) await bloquearCaja(tx, trabajador.id);
      // Serializar pagos del mismo préstamo, incluso desde otras sucursales.
      await tx.$queryRaw`SELECT "id" FROM "Prestamo" WHERE "id" = ${id} FOR UPDATE`;
      const existente=await tx.pago.findUnique({where:{claveOperacion:d.claveOperacion}});
      if(existente) {
        if(existente.prestamoId!==id || existente.cuotaId!==d.cuotaId || existente.trabajadorId!==trabajador.id ||
          centimos(existente.monto)!==monto || existente.medio!==d.medio || (existente.referencia??'')!==(d.referencia??''))
          throw new ReglaNegocioError(409,'La clave de esta operación ya fue utilizada.');
        return existente;
      }
      const caja = presencial ? await cajaAbierta(tx, trabajador) : null;
      if (presencial && !caja) throw new ReglaNegocioError(409, 'Abre tu caja en la sucursal antes de registrar un pago presencial.');
      const p=await tx.prestamo.findUnique({where:{id},include:{cuotas:true}});
      if(!p) throw new ReglaNegocioError(404,'Préstamo no encontrado.');
      if(hoy<iso(p.fechaPrestamo) || (p.moraCalculadaHasta && hoy<iso(p.moraCalculadaHasta)))
        throw new ReglaNegocioError(400,'La fecha de pago es anterior al préstamo o al último pago.');
      const c=p.cuotas.find(c=>c.id===d.cuotaId);
      if(!c) throw new ReglaNegocioError(400,'Cuota no encontrada.');
      let r:ReturnType<typeof calcularPago>;
      try { r=calcularPago(p,d.cuotaId,monto,hoy); }
      catch(e){throw new ReglaNegocioError(400,e instanceof Error?e.message:'Pago inválido.');}
      await tx.cuota.update({where:{id:c.id},data:{
        capitalPagado:dinero(centimos(c.capitalPagado)+r.capital),
        interesPagado:dinero(centimos(c.interesPagado)+r.interes),
        estado:r.cuotaPagada?'PAGADA':'PENDIENTE'
      }});
      await tx.prestamo.update({where:{id},data:{
        moraPendiente:dinero(r.moraPendiente), moraCalculadaHasta:convertirFecha(hoy),
        moraSuspendidaHasta:r.suspension?convertirFecha(r.suspension):null,
        estado:r.totalPendiente===0?'CANCELADO':'ACTIVO'
      }});
      return tx.pago.create({data:{
        claveOperacion:d.claveOperacion,prestamoId:id,cuotaId:c.id,agenciaId:trabajador.agencia.id,
        trabajadorId:trabajador.id,cajaId:caja?.id,fechaPago:convertirFecha(hoy),medio:d.medio,referencia:d.referencia||null,
        monto:dinero(monto),capital:dinero(r.capital),interes:dinero(r.interes),mora:dinero(r.mora),
        capitalPendiente:dinero(r.capitalPendiente),moraPendiente:dinero(r.moraPendiente)
      }});
  });
}

router.post('/:id/pagos', async (req,res,next)=>{
  const id = z.uuid().safeParse(req.params.id);
  const parsed = solicitudPago.safeParse(req.body);
  if (!id.success || !parsed.success) {
    res.status(400).json({message:'Datos de pago inválidos.'}); return;
  }
  const d=parsed.data;
  const monto=centimos(d.monto);
  if (!Number.isSafeInteger(monto) || monto<=0) { res.status(400).json({message:'El pago debe ser mayor a cero.'}); return; }
  if (d.medio!=='EFECTIVO' && !d.referencia) { res.status(400).json({message:'Ingresa la referencia de la operación.'}); return; }
  try {
    const pago=await registrarPagoCuota(id.data, d, monto, res.locals.trabajador, true);
    res.status(201).json({pago, message:'Pago registrado correctamente.'});
  } catch (e) {
    // Otro préstamo puede reclamar la misma clave mientras este pago se procesa.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      res.status(409).json({ message: 'La clave de esta operación ya fue utilizada.' });
      return;
    }
    responderError(res, next, e);
  }
});

const solicitudProntoPaga = solicitudPago.pick({ cuotaId: true, monto: true }).extend({
  medio: mediosProntoPaga,
  correo: z.email().max(254),
  celular: z.string().regex(/^9\d{8}$/),
}).strict();

function resumirCobro(cobro: CobroProntoPaga, pagoId?: string) {
  return {
    id: cobro.id, estado: cobro.estado, medio: cobro.medio, referencia: cobro.uid,
    url: cobro.estado === 'PENDIENTE' ? cobro.url : null, pagoId,
  };
}

async function conciliarProntoPaga(config: ConfigProntoPaga, cobro: CobroProntoPaga) {
  const { id, prestamoId, cuotaId, trabajadorId, agenciaId, medio } = cobro;
  if (cobro.estado === 'APLICADO') {
    const pago = await prisma.pago.findUniqueOrThrow({ where: { claveOperacion: id }, select: { id: true } });
    return resumirCobro(cobro, pago.id);
  }
  if (cobro.estado === 'REVISION') return resumirCobro(cobro);
  const monto = centimos(cobro.monto);
  const verificado = await verificarProntoPaga(config, { id, uid: cobro.uid, monto });
  if (verificado.estado === 'PENDIENTE') {
    if (!cobro.uid) {
      await prisma.cobroProntoPaga.updateMany({ where: { id, uid: null }, data: { uid: verificado.uid } });
    }
    return resumirCobro(await prisma.cobroProntoPaga.findUniqueOrThrow({ where: { id } }));
  }
  if (verificado.estado === 'RECHAZADO') {
    await prisma.cobroProntoPaga.updateMany({ where: { id, estado: 'PENDIENTE' }, data: { estado: 'RECHAZADO' } });
    return resumirCobro(await prisma.cobroProntoPaga.findUniqueOrThrow({ where: { id } }));
  }
  let pago;
  try {
    pago = await registrarPagoCuota(prestamoId, { cuotaId, claveOperacion: id, medio, referencia: `ProntoPaga ${verificado.uid}` },
      monto, { id: trabajadorId, agencia: { id: agenciaId } });
  } catch (error) {
    if (!(error instanceof ReglaNegocioError)) throw error;
    const revision = await prisma.cobroProntoPaga.update({ where: { id }, data: { uid: verificado.uid, estado: 'REVISION' } });
    return resumirCobro(revision);
  }
  const aplicado = await prisma.cobroProntoPaga.update({ where: { id }, data: { uid: verificado.uid, estado: 'APLICADO' } });
  return resumirCobro(aplicado, pago.id);
}

router.get('/prontopaga/configuracion', (_req, res) => {
  res.json({ ambiente: configuracionProntoPaga()?.ambiente ?? null });
});

router.post('/:id/prontopaga', async (req, res, next) => {
  const config = configuracionProntoPaga();
  if (!config) { res.sendStatus(404); return; }
  const id = z.uuid().safeParse(req.params.id);
  const entrada = solicitudProntoPaga.safeParse(req.body);
  if (!id.success || !entrada.success) {
    res.status(400).json({ message: 'Indica una cuota, el importe, el correo y un celular peruano válidos.' });
    return;
  }
  const { cuotaId, medio, correo, celular } = entrada.data;
  const monto = centimos(entrada.data.monto);
  if (!Number.isSafeInteger(monto) || monto < 100 || (config.ambiente === 'sandbox' && monto > 500)) {
    res.status(400).json({ message: config.ambiente === 'sandbox' ? 'Indica entre S/ 1 y S/ 5.' : 'El mínimo es S/ 1.' });
    return;
  }
  if (medio === 'YAPE' && monto > 200_000) {
    res.status(400).json({ message: 'El máximo de Yape por operación es S/ 2.000.' });
    return;
  }
  const trabajador: ReceptorPago = res.locals.trabajador;
  try {
    const { cobro, cliente } = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Prestamo" WHERE "id" = ${id.data} FOR UPDATE`;
      const p = await tx.prestamo.findUnique({ where: { id: id.data }, include: { cuotas: true, cliente: true } });
      if (!p) throw new ReglaNegocioError(404, 'Préstamo no encontrado.');
      const hoy = fechaPeru();
      if (hoy < iso(p.fechaPrestamo) || (p.moraCalculadaHasta && hoy < iso(p.moraCalculadaHasta))) {
        throw new ReglaNegocioError(400, 'La fecha de pago es anterior al préstamo o al último pago.');
      }
      const pendiente = await tx.cobroProntoPaga.findFirst({ where: {
        prestamoId: p.id, cuotaId, ambiente: config.ambiente, estado: { in: ['PENDIENTE', 'REVISION'] },
      } });
      if (pendiente) throw new ReglaNegocioError(409, 'La cuota ya tiene un cobro en curso o en revisión. Consulta su estado.');
      try { calcularPago(p, cuotaId, monto, hoy); }
      catch (error) { throw new ReglaNegocioError(400, error instanceof Error ? error.message : 'Pago inválido.'); }
      const cobro = await tx.cobroProntoPaga.create({ data: {
        id: crypto.randomUUID(), prestamoId: p.id, cuotaId, medio, monto: dinero(monto),
        trabajadorId: trabajador.id, agenciaId: trabajador.agencia.id, ambiente: config.ambiente,
      } });
      return { cobro, cliente: p.cliente };
    });
    try {
      const checkout = await abrirProntoPaga(config, {
        orden: cobro.id, monto, medio, correo, celular, nombre: `${cliente.nombres} ${cliente.apellidos}`,
        dni: cliente.tipoDocumento === 'RUC10' ? cliente.numeroDocumento.slice(2, 10) : cliente.numeroDocumento,
      });
      const actualizado = await prisma.cobroProntoPaga.update({ where: { id: cobro.id }, data: checkout });
      res.status(201).json(resumirCobro(actualizado));
    } catch (error) {
      if (error instanceof ErrorProntoPaga && [400, 401, 403, 422].includes(error.status)) {
        await prisma.cobroProntoPaga.updateMany({ where: { id: cobro.id, estado: 'PENDIENTE' }, data: { estado: 'RECHAZADO' } });
        throw new ReglaNegocioError(502, 'ProntoPaga rechazó la creación del cobro. Revisa el medio habilitado y los datos del cliente.');
      }
      throw new ReglaNegocioError(502, 'No se pudo verificar si ProntoPaga creó el cobro. Consulta su estado antes de reintentar.');
    }
  } catch (error) { responderError(res, next, error); }
});

router.get('/:id/cuotas/:cuotaId/prontopaga', async (req, res, next) => {
  const config = configuracionProntoPaga();
  if (!config) { res.sendStatus(404); return; }
  const { id, cuotaId } = req.params;
  const trabajador: ReceptorPago = res.locals.trabajador;
  if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(cuotaId).success) { res.sendStatus(400); return; }
  try {
    const cobro = await prisma.cobroProntoPaga.findFirst({
      where: { prestamoId: id, cuotaId, trabajadorId: trabajador.id, ambiente: config.ambiente },
      orderBy: { creadoEn: 'desc' },
    });
    if (!cobro) { res.json({ cobro: null }); return; }
    try {
      res.json({ cobro: await conciliarProntoPaga(config, cobro) });
    } catch (error) {
      if (error instanceof ErrorProntoPaga && !cobro.uid && [400, 404].includes(error.status)) {
        res.json({ cobro: resumirCobro(cobro) });
        return;
      }
      throw error;
    }
  } catch (error) { responderError(res, next, error); }
});

export const webhookProntoPaga: RequestHandler = async (req, res, next) => {
  const config = configuracionProntoPaga();
  if (!config) { res.sendStatus(404); return; }
  const entrada = z.object({ order: z.uuid(), uid: idProntoPaga }).safeParse(req.body);
  if (!entrada.success) { res.sendStatus(400); return; }
  try {
    const cobro = await prisma.cobroProntoPaga.findUnique({ where: { id: entrada.data.order } });
    if (!cobro || cobro.ambiente !== config.ambiente || (cobro.uid && cobro.uid !== entrada.data.uid)) {
      res.sendStatus(404); return;
    }
    // El webhook solo activa la consulta autenticada. El cuerpo entrante no acredita dinero.
    await conciliarProntoPaga(config, cobro);
    res.sendStatus(200);
  } catch (error) { next(error); }
};

type ConfigOrders = NonNullable<ReturnType<typeof configMercadoPagoOrders>>;
const nuevaOrden = solicitudPago.pick({ cuotaId: true, monto: true }).extend({ medio: medioMercadoPago }).strict();

function verOrden(orden: OrdenMercadoPago, pagoId?: string) {
  return { id: orden.id, estado: orden.estado, monto: orden.monto.toFixed(2), medio: orden.medio, motivo: orden.motivo,
    url: orden.estado === 'PENDIENTE' ? orden.url : null, cancelable: orden.estado === 'PENDIENTE' && Boolean(orden.proveedorId), pagoId };
}

function comprobarReusoOrden(orden: OrdenMercadoPago, receptor: ReceptorPago, medio: string, monto: number) {
  if (orden.trabajadorId !== receptor.id) throw new ReglaNegocioError(409, 'Otro asesor está atendiendo esta orden.');
  if (orden.estado === 'REVISION') throw new ReglaNegocioError(409, 'El cobro anterior está en revisión.');
  if (orden.medio !== medio || centimos(orden.monto) !== monto) {
    throw new ReglaNegocioError(409, 'Esta cuota tiene otro enlace pendiente. Consulta su estado o ciérralo antes de cambiar el medio o el importe.');
  }
}

async function conciliarOrden(orden: OrdenMercadoPago, proveedor: Awaited<ReturnType<typeof leerOrdenMercadoPago>>) {
  if (orden.id !== proveedor.external_reference || (orden.proveedorId && orden.proveedorId !== proveedor.id)) {
    throw new Error('No coincide la referencia de Mercado Pago.');
  }
  const medio = medioMercadoPago.parse(orden.medio);
  const resultado = resultadoOrden(proveedor, centimos(orden.monto), medio);
  if (resultado.estado === 'PENDIENTE' && orden.estado !== 'PENDIENTE') return orden;
  if (resultado.estado !== 'ACREDITADO') {
    // Una orden que ya se aplicó puede pasar a revisión por devolución o contracargo.
    if (resultado.estado === 'RECHAZADO' && orden.estado === 'APLICADO') return orden;
    await prisma.ordenMercadoPago.updateMany({ where: { id: orden.id, estado: orden.estado }, data: {
      proveedorId: proveedor.id, estado: resultado.estado, motivo: resultado.motivo,
    } });
    return prisma.ordenMercadoPago.findUniqueOrThrow({ where: { id: orden.id } });
  }
  if (orden.estado === 'APLICADO' || orden.estado === 'REVISION') return orden;
  try {
    await registrarPagoCuota(orden.prestamoId, {
      cuotaId: orden.cuotaId, claveOperacion: orden.id, medio,
      referencia: `Mercado Pago ${resultado.pagoId}`,
    }, centimos(orden.monto), { id: orden.trabajadorId, agencia: { id: orden.agenciaId } });
  } catch (error) {
    if (!(error instanceof ReglaNegocioError)) throw error;
    await prisma.ordenMercadoPago.updateMany({ where: { id: orden.id, estado: orden.estado }, data: {
      proveedorId: proveedor.id, estado: 'REVISION', motivo: 'saldo_no_disponible',
    } });
    return prisma.ordenMercadoPago.findUniqueOrThrow({ where: { id: orden.id } });
  }
  await prisma.ordenMercadoPago.updateMany({ where: { id: orden.id, estado: orden.estado }, data: {
    proveedorId: proveedor.id, estado: 'APLICADO', motivo: resultado.motivo,
  } });
  return prisma.ordenMercadoPago.findUniqueOrThrow({ where: { id: orden.id } });
}

async function iniciarOrdenPendiente(config: ConfigOrders, orden: OrdenMercadoPago) {
  if (orden.proveedorId || orden.estado !== 'PENDIENTE') return orden;
  try {
    const checkout = await crearOrdenMercadoPago(config, orden.id, orden.solicitud);
    return prisma.ordenMercadoPago.update({ where: { id: orden.id }, data: checkout });
  } catch (error) {
    if (!(error instanceof ErrorMercadoPagoOrders) || ![400, 401, 403, 422].includes(error.http)) throw error;
    await prisma.ordenMercadoPago.updateMany({ where: { id: orden.id, estado: 'PENDIENTE', proveedorId: null },
      data: { estado: 'RECHAZADO', motivo: 'solicitud_rechazada' } });
    return prisma.ordenMercadoPago.findUniqueOrThrow({ where: { id: orden.id } });
  }
}

router.get('/mercado-pago/configuracion', (_req, res) => {
  res.json({ modo: configMercadoPagoOrders()?.modo ?? (configuracionCheckout() ? 'preferences' : null) });
});

router.get('/mercado-pago/consultar-importe', async (req, res) => {
  const config = configMercadoPagoOrders();
  if (!config) { res.status(404).json({ message: 'Mercado Pago no está habilitado.' }); return; }
  const importe = nuevaOrden.shape.monto.safeParse(req.query.monto);
  const monto = importe.success ? centimos(importe.data) : 0;
  if (!Number.isSafeInteger(monto) || monto <= 0) {
    res.status(400).json({ message: 'Indica un importe positivo en soles.' });
    return;
  }
  try {
    res.json(await consultarImporteMercadoPago(config, monto));
  } catch {
    res.status(502).json({ message: 'Mercado Pago no pudo confirmar los importes admitidos.' });
  }
});

router.post('/:id/mercado-pago/ordenes', async (req, res, next) => {
  const config = configMercadoPagoOrders();
  if (!config) { res.sendStatus(404); return; }
  const id = z.uuid().safeParse(req.params.id);
  const parsed = nuevaOrden.safeParse(req.body);
  if (!id.success || !parsed.success) { res.status(400).json({ message: 'Indica la cuota, el importe y el medio de pago.' }); return; }
  const { cuotaId, medio } = parsed.data;
  const monto = centimos(parsed.data.monto);
  if (!Number.isSafeInteger(monto) || monto <= 0) { res.status(400).json({ message: 'Indica un importe positivo en soles.' }); return; }
  const receptor: ReceptorPago = res.locals.trabajador;
  try {
    const pendiente = await prisma.ordenMercadoPago.findFirst({ where: {
      prestamoId: id.data, cuotaId, modo: config.modo, estado: { in: ['PENDIENTE', 'REVISION'] },
    } });
    if (pendiente) {
      comprobarReusoOrden(pendiente, receptor, medio, monto);
      res.json(verOrden(await iniciarOrdenPendiente(config, pendiente)));
      return;
    }
    const clave = crypto.randomUUID();
    const solicitud = await prepararOrdenMercadoPago(config, clave, monto, medio);
    if (!solicitud.ok) throw new ReglaNegocioError(400, solicitud.mensaje);
    const orden = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Prestamo" WHERE "id" = ${id.data} FOR UPDATE`;
      const prestamo = await tx.prestamo.findUnique({ where: { id: id.data }, include: { cuotas: true } });
      if (!prestamo) throw new ReglaNegocioError(404, 'Préstamo no encontrado.');
      const existente = await tx.ordenMercadoPago.findFirst({ where: {
        prestamoId: id.data, cuotaId, modo: config.modo, estado: { in: ['PENDIENTE', 'REVISION'] },
      } });
      if (existente) {
        comprobarReusoOrden(existente, receptor, medio, monto);
        return existente;
      }
      const hoy = fechaPeru();
      if (hoy < iso(prestamo.fechaPrestamo) || (prestamo.moraCalculadaHasta && hoy < iso(prestamo.moraCalculadaHasta))) {
        throw new ReglaNegocioError(400, 'La fecha de pago es anterior al préstamo o al último pago.');
      }
      try { calcularPago(prestamo, cuotaId, monto, hoy); }
      catch (error) { throw new ReglaNegocioError(400, error instanceof Error ? error.message : 'Importe inválido para esta cuota.'); }
      return tx.ordenMercadoPago.create({ data: {
        id: clave, prestamoId: id.data, cuotaId, trabajadorId: receptor.id, agenciaId: receptor.agencia.id,
        medio, monto: dinero(monto), modo: config.modo, solicitud: solicitud.cuerpo,
      } });
    });
    res.status(201).json(verOrden(await iniciarOrdenPendiente(config, orden)));
  } catch (error) {
    if (error instanceof ErrorMercadoPagoOrders || error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError')) {
      res.status(502).json({ message: 'Mercado Pago no respondió. Consulta el estado de la misma orden antes de reintentar.' });
      return;
    }
    responderError(res, next, error);
  }
});

router.post('/:id/cuotas/:cuotaId/mercado-pago/cancelar', async (req, res, next) => {
  const config = configMercadoPagoOrders();
  if (!config) { res.sendStatus(404); return; }
  const parametros = z.object({ id: z.uuid(), cuotaId: z.uuid() }).safeParse(req.params);
  const entrada = z.object({ ordenId: z.uuid() }).strict().safeParse(req.body);
  if (!parametros.success || !entrada.success) { res.status(400).json({ message: 'Orden de pago inválida.' }); return; }
  const { id, cuotaId } = parametros.data;
  try {
    const orden = await prisma.ordenMercadoPago.findFirst({ where: {
      id: entrada.data.ordenId, prestamoId: id, cuotaId,
      trabajadorId: res.locals.trabajador.id, modo: config.modo,
    } });
    if (!orden) { res.status(404).json({ message: 'No se encontró ese enlace de pago.' }); return; }
    let actual = orden;
    if (orden.estado === 'PENDIENTE' && orden.proveedorId) {
      let proveedor = await leerOrdenMercadoPago(config, orden.proveedorId);
      if (proveedor.external_reference !== orden.id) throw new ReglaNegocioError(409, 'La orden no corresponde al préstamo.');
      if (['created', 'action_required'].includes(proveedor.status) && centimos(proveedor.total_paid_amount ?? '0') === 0) {
        try {
          proveedor = await cancelarOrdenMercadoPago(config, orden.proveedorId, orden.id);
        } catch (error) {
          if (!(error instanceof ErrorMercadoPagoOrders) || ![400, 409, 422].includes(error.http)) throw error;
          // Un pago o vencimiento puede cambiar la orden entre la consulta y la cancelación.
          proveedor = await leerOrdenMercadoPago(config, orden.proveedorId);
        }
      }
      actual = await conciliarOrden(orden, proveedor);
    }
    if (actual.estado === 'PENDIENTE') {
      throw new ReglaNegocioError(409, 'Mercado Pago aún no confirma el cierre del enlace. Consulta su estado antes de generar otro.');
    }
    const pago = actual.estado === 'APLICADO' ? await prisma.pago.findUnique({ where: { claveOperacion: actual.id } }) : null;
    res.json(verOrden(actual, pago?.id));
  } catch (error) {
    if (error instanceof ErrorMercadoPagoOrders) {
      res.status(502).json({ message: 'Mercado Pago no confirmó el cierre. Consulta el enlace antes de generar otro.' });
      return;
    }
    responderError(res, next, error);
  }
});

router.get(['/:id/cuotas/:cuotaId/mercado-pago', '/:id/cuotas/:cuotaId/mercado-pago/estado-proveedor'], async (req, res, next) => {
  const config = configMercadoPagoOrders();
  if (!config) { res.sendStatus(404); return; }
  const parametros = z.object({ id: z.uuid(), cuotaId: z.uuid() }).safeParse(req.params);
  if (!parametros.success) { res.sendStatus(400); return; }
  const { id, cuotaId } = parametros.data;
  try {
    const orden = await prisma.ordenMercadoPago.findFirst({
      where: { prestamoId: id, cuotaId, trabajadorId: res.locals.trabajador.id, modo: config.modo },
      orderBy: { creadoEn: 'desc' },
    });
    if (!orden) { res.json(null); return; }
    if (req.path.endsWith('/estado-proveedor')) {
      res.setHeader('Cache-Control', 'no-store');
      const proveedor = orden.proveedorId ? await leerOrdenMercadoPago(config, orden.proveedorId) : null;
      if (proveedor && proveedor.external_reference !== orden.id) {
        throw new ReglaNegocioError(409, 'La orden devuelta no corresponde al préstamo.');
      }
      res.json({ estadoLocal: orden.estado, estadoProveedor: proveedor?.status ?? null,
        motivoProveedor: proveedor?.status_detail ?? null,
        admiteCerrarEnlace: orden.estado === 'PENDIENTE' && Boolean(proveedor &&
          ['created', 'action_required'].includes(proveedor.status) && centimos(proveedor.total_paid_amount ?? '0') === 0),
      });
      return;
    }
    const actual = orden.estado === 'PENDIENTE' && orden.proveedorId
      ? await conciliarOrden(orden, await leerOrdenMercadoPago(config, orden.proveedorId)) : orden;
    const pago = actual.estado === 'APLICADO' ? await prisma.pago.findUnique({ where: { claveOperacion: actual.id } }) : null;
    res.json(verOrden(actual, pago?.id));
  } catch (error) { responderError(res, next, error); }
});

export const webhookMercadoPago: RequestHandler = async (req, res, next) => {
  const config = configMercadoPagoOrders();
  if (!config) { res.sendStatus(404); return; }
  const proveedorId = req.query['data.id'];
  if (typeof proveedorId !== 'string' ||
    !firmaWebhookMercadoPago(config, proveedorId, req.get('x-request-id') ?? '', req.get('x-signature') ?? '')) {
    res.sendStatus(401); return;
  }
  if (req.body?.type !== 'order' || req.body?.live_mode !== (config.modo === 'produccion')) {
    res.sendStatus(200); return;
  }
  try {
    const proveedor = await leerOrdenMercadoPago(config, proveedorId);
    const orden = await prisma.ordenMercadoPago.findUnique({ where: { id: proveedor.external_reference } });
    if (orden?.modo === config.modo) await conciliarOrden(orden, proveedor);
    res.sendStatus(200);
  } catch (error) { next(error); }
};

export default router;
