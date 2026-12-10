import { Router } from 'express';
import { documentoCorrespondeACliente } from '../clientes/documentos.js';
import { evaluarPrestamo, estadoDeCuota, fechaPeru, centimos } from './estados.js';
import { z } from 'zod';
import { Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { requireRole } from '../../middleware/require-role.js';
import { centimosDeMonto, convertirFecha, dinero, generarCronograma, MAX_CUOTAS_TECNICO } from './calculo.js';

import { calcularPago, clasificarCartera, saldoCuota, saldoPrestamo, iso, visibleEnCartera } from './cobranzas.js';

const router = Router();
router.use(requireAuth, requireRole('ASESOR'));

const solicitud = z.object({
  clienteId: z.string().uuid(),
  monto: z.string().trim(),
  plazoMeses: z.number().int().min(1).max(MAX_CUOTAS_TECNICO),
  fechaPrestamo: z.string(),
  tipoDocumentoOperacion: z.enum(['DNI', 'RUC10', 'RUC20']),
  numeroDocumentoOperacion: z.string().trim().min(8).max(11),
  empresaId: z.string().uuid().optional(),
}).strict();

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

async function comprobarCliente(clienteId: string, cliente: Pick<typeof prisma, 'prestamo' | 'cliente'>) {
  const existente = await cliente.cliente.findUnique({
    where: { id: clienteId }, select: { id: true, nombres: true, apellidos: true, tipoDocumento: true,
      numeroDocumento: true, proveedorIdentidad: true },
  });
  if (!existente || !existente.proveedorIdentidad) {
    throw new ReglaNegocioError(400, 'Selecciona un cliente registrado con datos consultados al proveedor.');
  }
  return existente;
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

router.post('/simular', async (req, res, next) => {
  try {
    const datos = interpretar(req.body);
    const cliente = await comprobarCliente(datos.clienteId, prisma);
    await validarDocumentoDelPrestamo(cliente, datos, prisma);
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
      const cliente = await tx.cliente.findUnique({
        where: { id: datos.clienteId },
        select: { id: true, proveedorIdentidad: true, tipoDocumento: true, numeroDocumento: true },
      });
      if (!cliente?.proveedorIdentidad) throw new ReglaNegocioError(400, 'Cliente no registrado o sin datos del proveedor.');
      // Se valida otra vez al GUARDAR. Nunca confiar solo en la vista previa del navegador.
      await validarDocumentoDelPrestamo(cliente, datos, tx);
      const nuevoPrestamo = await tx.prestamo.create({
        data: {
          clienteId: datos.clienteId,
          agenciaId: trabajador.agencia.id,
          trabajadorId: trabajador.id,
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
        select: { id: true },
      });
      // La operación presencial asocia al cliente a esta agencia, sin duplicarlo.
      await tx.clienteAgencia.upsert({
        where: { clienteId_agenciaId: { clienteId: datos.clienteId, agenciaId: trabajador.agencia.id } },
        create: { clienteId: datos.clienteId, agenciaId: trabajador.agencia.id, trabajadorId: trabajador.id },
        update: {},
      });
      return nuevoPrestamo;
    });
    res.status(201).json({ id: registrado.id, message: 'Préstamo y cronograma registrados correctamente.' });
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
    const prestamo = await prisma.prestamo.findFirst({
      where: { id },
      include: {
        cliente: { select: { nombres: true, apellidos: true, numeroDocumento: true, tipoDocumento: true } },
        empresa: { select: { razonSocial: true, ruc: true } },
        agencia: { select: { nombre: true } },
        cuotas: { orderBy: { numeroCuota: 'asc' } },
        pagos: { orderBy: [{fechaPago:'desc'},{creadoEn:'desc'}], include: { agencia:{select:{nombre:true}}, cuota:{select:{numeroCuota:true}}, trabajador:{select:{nombres:true,apellidos:true}} } },
      },
    });
    if (!prestamo) { res.status(404).json({ message: 'Préstamo no encontrado.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    const hoy = fechaPeru();
    const estado = evaluarPrestamo(prestamo, hoy);
    const saldo = saldoPrestamo(prestamo,hoy);
    res.json({ prestamo: { ...prestamo, ...estado, ...clasificarCartera(prestamo,hoy,estado.estadoCalculado), fechaCorte:hoy,
      cuotas: prestamo.cuotas.map(c => ({ ...c, estadoVisible: estadoDeCuota(c,hoy), saldoCuotaCentimos: saldoCuota(c).total,
        saldoCapitalCentimos: saldoCuota(c).capital, saldoInteresCentimos: saldoCuota(c).interes })),
      moraCentimos: saldo.mora, saldoTotalCentimos: saldo.total } });

  } catch (e) { next(e); }
});

const solicitudPago = z.object({
  cuotaId:z.string().uuid(), claveOperacion:z.string().uuid(),
  monto:z.string().regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/),
  medio:z.enum(['EFECTIVO','YAPE','TRANSFERENCIA']),
  referencia:z.string().trim().max(100).optional(),
}).strict();

router.post('/:id/pagos', async (req,res,next)=>{
  const id = req.params.id;
  const parsed = solicitudPago.safeParse(req.body);
  if (typeof id !== 'string' || !z.string().uuid().safeParse(id).success || !parsed.success) {
    res.status(400).json({message:'Datos de pago inválidos.'}); return;
  }
  const d=parsed.data;
  const monto=centimos(d.monto);
  if (!Number.isSafeInteger(monto) || monto<=0) { res.status(400).json({message:'El pago debe ser mayor a cero.'}); return; }
  if (d.medio!=='EFECTIVO' && !d.referencia) { res.status(400).json({message:'Ingresa la referencia de la operación.'}); return; }
  const trabajador=res.locals.trabajador as {id:string; agencia:{id:string}};
  const hoy=fechaPeru();
  try {
    const pago=await prisma.$transaction(async tx=>{
      // Serializar pagos del mismo préstamo, incluso desde otras sucursales.
      await tx.$queryRaw`SELECT "id" FROM "Prestamo" WHERE "id" = ${id} FOR UPDATE`;
      const existente=await tx.pago.findUnique({where:{claveOperacion:d.claveOperacion}});
      if(existente) {
        if(existente.prestamoId!==id || existente.cuotaId!==d.cuotaId || existente.trabajadorId!==trabajador.id ||
          centimos(existente.monto)!==monto || existente.medio!==d.medio || (existente.referencia??'')!==(d.referencia??''))
          throw new ReglaNegocioError(409,'La clave de esta operación ya fue utilizada.');
        return existente;
      }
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
        trabajadorId:trabajador.id,fechaPago:convertirFecha(hoy),medio:d.medio,referencia:d.referencia||null,
        monto:dinero(monto),capital:dinero(r.capital),interes:dinero(r.interes),mora:dinero(r.mora),
        capitalPendiente:dinero(r.capitalPendiente),moraPendiente:dinero(r.moraPendiente)
      }});
    });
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

export default router;
