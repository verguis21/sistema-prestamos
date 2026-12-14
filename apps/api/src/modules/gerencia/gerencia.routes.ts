import { Router } from "express";
import { prisma } from "../../lib/prisma.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { requireRole } from "../../middleware/require-role.js";
import { evaluarPrestamo, fechaPeru, centimos } from "../prestamos/estados.js";

import { saldoCuota, saldoPrestamo } from "../prestamos/cobranzas.js";

const router = Router();
router.use(requireAuth, requireRole("GERENTE"));

type EstadoCartera = ReturnType<typeof evaluarPrestamo>['estadoCalculado'];

function registrarEstado(clientes: Map<string, Set<EstadoCartera>>, id: string, estado: EstadoCartera) {
  const estados = clientes.get(id) ?? new Set<EstadoCartera>();
  estados.add(estado);
  clientes.set(id, estados);
}

function contarClientes(clientes: ReadonlyMap<string, ReadonlySet<EstadoCartera>>, total: number) {
  const conteo = { VIGENTE: 0, MOROSO: 0, EXTRAJUDICIAL: 0, SIN_DEUDA: 0, SIN_PRESTAMOS: total - clientes.size };
  for (const estados of clientes.values()) {
    if (estados.has('EXTRAJUDICIAL')) conteo.EXTRAJUDICIAL++;
    else if (estados.has('MOROSO')) conteo.MOROSO++;
    else if (estados.has('VIGENTE')) conteo.VIGENTE++;
    else conteo.SIN_DEUDA++;
  }
  return conteo;
}

router.get("/resumen", async (req, res, next) => {
  try {
    const agenciaId = req.query.agenciaId;
    if (agenciaId !== undefined && (typeof agenciaId !== 'string' || !agenciaId.trim())) {
      res.status(400).json({ message: 'Sucursal inválida.' });
      return;
    }
    const where = agenciaId ? { agenciaId } : {};
    const hoy = fechaPeru();
    // Un solo recorrido de créditos/cuotas evita N consultas por cliente y estados desactualizados.
    const [totalClientes, creditos, pagos, pagosPorAgencia, agencias] = await Promise.all([
      agenciaId ? 0 : prisma.cliente.count(),
      prisma.prestamo.findMany({
        where,
        select: {
          id: true, clienteId: true, agenciaId: true, estado: true, monto: true, interesTotal: true, moraPendiente:true, moraCalculadaHasta:true, moraSuspendidaHasta:true,
          cuotas: { select: { fechaVencimiento: true, estado: true, montoCuota: true, capital: true, interes: true, capitalPagado:true, interesPagado:true } },
        },
      }),
      prisma.pago.aggregate({where,_sum:{monto:true,capital:true,interes:true,mora:true}}),
      prisma.pago.groupBy({where,by:['agenciaId'],_sum:{monto:true}}),
      prisma.agencia.findMany({
        where: agenciaId ? { id: agenciaId } : {},
        select: { id: true, nombre: true, clientesAtendidos: { select: { clienteId: true } } },
        orderBy: { nombre: 'asc' },
      }),
    ]);
    const resumenEstados = { VIGENTE: 0, MOROSO: 0, EXTRAJUDICIAL: 0, LIQUIDADO: 0 };
    const clientesEstados = new Map<string, Set<EstadoCartera>>();
    const carteraPorAgencia = new Map(agencias.map(agencia => [agencia.id, {
      agencia: agencia.nombre,
      clientes: new Set(agencia.clientesAtendidos.map(cliente => cliente.clienteId)),
      estados: new Map<string, Set<EstadoCartera>>(),
      capitalOtorgado: 0,
      capitalPendiente: 0,
    }]));
    let capitalOtorgado = 0;
    let capitalOriginalActivo = 0;
    let interesesProgramados = 0;
    let capitalPendiente = 0;
    let interesesPendientes = 0;
    let capitalVencido = 0;
    let importeCuotasVencidas = 0;
    let capitalMoroso = 0;
    let capitalExtrajudicial = 0;
    let cuotasVencidas = 0;
    let moraPorCobrar=0;
    for (const prestamo of creditos) {
      const r = evaluarPrestamo(prestamo, hoy);
      moraPorCobrar+=saldoPrestamo(prestamo,hoy).mora;
      resumenEstados[r.estadoCalculado]++;
      registrarEstado(clientesEstados, prestamo.clienteId, r.estadoCalculado);
      const desembolso = centimos(prestamo.monto);
      const agencia = carteraPorAgencia.get(prestamo.agenciaId);
      if (agencia) {
        agencia.clientes.add(prestamo.clienteId);
        registrarEstado(agencia.estados, prestamo.clienteId, r.estadoCalculado);
        agencia.capitalOtorgado += desembolso;
        agencia.capitalPendiente += r.capitalDeCuotasPendientesCentimos;
      }
      capitalOtorgado += desembolso;
      interesesProgramados += Math.round(Number(prestamo.interesTotal) * 100);
      if (prestamo.estado === 'ACTIVO') capitalOriginalActivo += Math.round(Number(prestamo.monto) * 100);
      for (const cuota of prestamo.cuotas) {
        if (cuota.estado === 'PENDIENTE') {
          capitalPendiente += saldoCuota(cuota).capital;
          interesesPendientes += saldoCuota(cuota).interes;
          if ((cuota.fechaVencimiento instanceof Date ? cuota.fechaVencimiento.toISOString() : String(cuota.fechaVencimiento)).slice(0, 10) < hoy) {
            capitalVencido += saldoCuota(cuota).capital;
          }
        }
      }
      importeCuotasVencidas += r.importeCuotasVencidasCentimos;
      cuotasVencidas += r.cuotasVencidas;
      if (r.estadoCalculado === 'MOROSO') capitalMoroso += r.capitalDeCuotasPendientesCentimos;
      if (r.estadoCalculado === 'EXTRAJUDICIAL') capitalExtrajudicial += r.capitalDeCuotasPendientesCentimos;
    }
    const sol = (centimos: number) => (centimos / 100).toFixed(2);
    const sucursal = agenciaId ? carteraPorAgencia.get(agenciaId) : undefined;
    if (agenciaId && !sucursal) {
      res.status(404).json({ message: 'Sucursal no encontrada.' });
      return;
    }
    const clientes = sucursal?.clientes.size ?? totalClientes;
    const cobrosPorAgencia = new Map(pagosPorAgencia.map(p => [p.agenciaId, sol(centimos(p._sum.monto ?? 0))]));
    res.setHeader("Cache-Control", "no-store");
    res.json({
      fechaCorte: hoy, alcance: agenciaId ? 'AGENCIA' : 'TODAS_LAS_AGENCIAS',
      clientesUnicos: clientes, prestamosRegistrados: creditos.length,
      prestamosActivos: resumenEstados.VIGENTE + resumenEstados.MOROSO + resumenEstados.EXTRAJUDICIAL,
      prestamosCancelados: resumenEstados.LIQUIDADO,
      prestamosPorEstado: resumenEstados, clientesPorEstado: contarClientes(clientesEstados, clientes),
      sucursales: [...carteraPorAgencia].map(([id, sucursal]) => ({
        id, nombre: sucursal.agencia, clientes: sucursal.clientes.size,
        clientesPorEstado: contarClientes(sucursal.estados, sucursal.clientes.size),
        capitalOtorgado: sol(sucursal.capitalOtorgado),
        capitalPendiente: sol(sucursal.capitalPendiente),
        pagosRecibidos: cobrosPorAgencia.get(id) ?? '0.00',
      })),
      cuotasVencidas, importeCuotasVencidas: sol(importeCuotasVencidas),
      capitalPendienteProgramado: sol(capitalPendiente),
      interesesPendientesProgramados: sol(interesesPendientes),
      capitalEnCuotasVencidas: sol(capitalVencido),
      capitalPrestamosMorosos: sol(capitalMoroso),
      capitalPrestamosExtrajudiciales: sol(capitalExtrajudicial),
      capitalOtorgadoHistorico: sol(capitalOtorgado),
      capitalComprometidoSinAmortizar: sol(capitalOriginalActivo),
      interesesProgramadosNoCobrados: sol(interesesProgramados),
      pagosRecibidos: sol(centimos(pagos._sum.monto??0)),
      capitalRecuperado: sol(centimos(pagos._sum.capital??0)),
      interesesCobrados: sol(centimos(pagos._sum.interes??0)),
      moraCobrada: sol(centimos(pagos._sum.mora??0)), moraPorCobrar:sol(moraPorCobrar),
      pagosPorAgencia: [...cobrosPorAgencia].map(([id, monto]) => ({ agencia: carteraPorAgencia.get(id)?.agencia ?? id, monto })),
      beneficioNeto: null,
      reglaExtrajudicial: 'Judicial a los 360 días desde la primera cuota vencida impaga (regla académica)',
      nota: 'Los pagos recibidos provienen del historial de transacciones. La mora académica pendiente no es dinero cobrado. No se calcula utilidad neta sin gastos.',
    });
  } catch (error) { next(error); }
});

export default router;
