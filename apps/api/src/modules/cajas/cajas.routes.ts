import { Router } from 'express';
import { z } from 'zod';
import type { Caja, Prisma } from '../../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { requireRole } from '../../middleware/require-role.js';
import { centimos } from '../prestamos/estados.js';
import { dinero } from '../prestamos/calculo.js';

type Asesor = { id: string; agencia: { id: string } };
const importe = z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/);
const router = Router();
router.use(requireAuth, requireRole('ASESOR'));
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

export async function bloquearCaja(tx: Prisma.TransactionClient, asesorId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Trabajador" WHERE "id" = ${asesorId} FOR UPDATE`;
}

export function cajaAbierta(tx: Prisma.TransactionClient, asesor: Asesor) {
  return tx.caja.findFirst({ where: { trabajadorId: asesor.id, agenciaId: asesor.agencia.id, cerradaEn: null } });
}

async function resumenCaja(tx: Prisma.TransactionClient, caja: Caja) {
  const [prestamos, pagos] = await Promise.all([
    tx.prestamo.aggregate({ where: { cajaId: caja.id }, _sum: { monto: true } }),
    tx.pago.groupBy({ by: ['medio'], where: { cajaId: caja.id }, _sum: { monto: true } }),
  ]);
  const cobros = new Map(pagos.map(pago => [pago.medio, centimos(pago._sum.monto ?? 0)]));
  const efectivo = cobros.get('EFECTIVO') ?? 0;
  const desembolsos = centimos(prestamos._sum.monto ?? 0);
  const saldo = centimos(caja.montoApertura) + efectivo - desembolsos;
  return {
    id: caja.id, abiertaEn: caja.abiertaEn, cerradaEn: caja.cerradaEn,
    montoApertura: dinero(centimos(caja.montoApertura)),
    desembolsos: dinero(desembolsos), efectivoRecibido: dinero(efectivo),
    yapeRecibido: dinero(cobros.get('YAPE') ?? 0),
    transferenciasRecibidas: dinero(cobros.get('TRANSFERENCIA') ?? 0),
    efectivoEsperado: dinero(saldo), efectivoContado: caja.efectivoContado?.toFixed(2) ?? null,
    diferencia: caja.efectivoContado === null ? null : dinero(centimos(caja.efectivoContado) - saldo),
  };
}

router.get('/', async (_req, res) => {
  const asesor = res.locals.trabajador as Asesor;
  const resultado = await prisma.$transaction(async tx => {
    await bloquearCaja(tx, asesor.id);
    const abierta = await cajaAbierta(tx, asesor);
    const ultimaCerrada = await tx.caja.findFirst({
      where: { trabajadorId: asesor.id, agenciaId: asesor.agencia.id, cerradaEn: { not: null } },
      orderBy: { cerradaEn: 'desc' },
    });
    return {
      abierta: abierta ? await resumenCaja(tx, abierta) : null,
      ultimaCerrada: ultimaCerrada ? await resumenCaja(tx, ultimaCerrada) : null,
    };
  });
  res.json(resultado);
});

router.post('/abrir', async (req, res) => {
  const datos = z.object({ montoApertura: importe }).strict().safeParse(req.body);
  if (!datos.success) { res.status(400).json({ message: 'Ingresa el efectivo inicial de la caja.' }); return; }
  const asesor = res.locals.trabajador as Asesor;
  const caja = await prisma.$transaction(async tx => {
    await bloquearCaja(tx, asesor.id);
    if (await tx.caja.findFirst({ where: { trabajadorId: asesor.id, cerradaEn: null } })) return null;
    return tx.caja.create({ data: { trabajadorId: asesor.id, agenciaId: asesor.agencia.id, montoApertura: datos.data.montoApertura } });
  });
  if (!caja) { res.status(409).json({ message: 'Ya tienes una caja abierta. Consulta su estado.' }); return; }
  res.status(201).json({ id: caja.id });
});

router.post('/:id/cerrar', async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  const datos = z.object({ efectivoContado: importe }).strict().safeParse(req.body);
  if (!id.success || !datos.success) { res.status(400).json({ message: 'Ingresa el efectivo que contaste al cerrar.' }); return; }
  const asesor = res.locals.trabajador as Asesor;
  const caja = await prisma.$transaction(async tx => {
    await bloquearCaja(tx, asesor.id);
    const actual = await cajaAbierta(tx, asesor);
    if (actual?.id !== id.data) return null;
    return tx.caja.update({ where: { id: actual.id }, data: { cerradaEn: new Date(), efectivoContado: datos.data.efectivoContado } });
  });
  if (!caja) { res.status(409).json({ message: 'La caja seleccionada ya no está abierta.' }); return; }
  res.json({ id: caja.id });
});

export default router;
