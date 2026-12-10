import { saldoCuota, saldoPrestamo } from './cobranzas.js';
/** Estados de lectura, derivados de vencimientos y pagos registrados; nunca crean pagos. */
export type EstadoVisibleCuota = 'PENDIENTE' | 'VENCIDA' | 'PAGADA';
export type EstadoVisiblePrestamo = 'VIGENTE' | 'MOROSO' | 'EXTRAJUDICIAL' | 'LIQUIDADO';
export type EstadoVisibleCliente = EstadoVisiblePrestamo | 'SIN_DEUDA' | 'SIN_PRESTAMOS';

export type CuotaEvaluable = {
  fechaVencimiento: Date | string;
  estado: 'PENDIENTE' | 'PAGADA';
  montoCuota: { toString(): string } | string | number;
  capital: { toString(): string } | string | number;
  interes?: { toString(): string } | string | number;
  capitalPagado?: { toString(): string } | string | number;
  interesPagado?: { toString(): string } | string | number;
};
export type PrestamoEvaluable = {
  estado: 'ACTIVO' | 'CANCELADO';
  cuotas: readonly CuotaEvaluable[];
  moraPendiente?: { toString(): string } | string | number;
  moraCalculadaHasta?: Date | string | null;
  moraSuspendidaHasta?: Date | string | null;
};

/** Fecha del negocio: se usa la zona horaria peruana, no la del servidor Render. */
export function fechaPeru(hora?: Date): string {
  // Reloj académico opcional, únicamente en entorno configurado de demostración.
  if (!hora && process.env.ENABLE_DEMO_SEED === 'true' && process.env.DEMO_FECHA_CORTE) {
    const f = process.env.DEMO_FECHA_CORTE;
    if (/^\d{4}-\d{2}-\d{2}$/.test(f) && new Date(f+'T00:00:00Z').toISOString().slice(0,10) === f) return f;
    throw new Error('DEMO_FECHA_CORTE inválida');
  }
  hora ??= new Date();
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(hora);
  const obtener = (tipo: string) => partes.find(p => p.type === tipo)?.value ?? '';
  return `${obtener('year')}-${obtener('month')}-${obtener('day')}`;
}

function fechaIso(fecha: Date | string): string {
  return fecha instanceof Date ? fecha.toISOString().slice(0, 10) : fecha.slice(0, 10);
}

function diaUTC(fecha: string): number {
  return Date.parse(`${fecha.slice(0, 10)}T00:00:00.000Z`);
}

export function diasTranscurridos(desde: string, hasta: string): number {
  return Math.max(0, Math.floor((diaUTC(hasta) - diaUTC(desde)) / 86_400_000));
}

export function estadoDeCuota(cuota: CuotaEvaluable, hoy = fechaPeru()): EstadoVisibleCuota {
  if (cuota.estado === 'PAGADA') return 'PAGADA';
  return fechaIso(cuota.fechaVencimiento) < hoy ? 'VENCIDA' : 'PENDIENTE';
}

export function centimos(decimal: { toString(): string } | string | number): number {
  return Math.round(Number(decimal.toString()) * 100);
}

export function evaluarPrestamo(prestamo: PrestamoEvaluable, hoy = fechaPeru()) {
  const cuotasVencidas = prestamo.cuotas.filter(c => estadoDeCuota(c, hoy) === 'VENCIDA');
  const cuotasPendientes = prestamo.cuotas.filter(c => saldoCuota(c).total > 0);
  const saldo = saldoPrestamo(prestamo,hoy);
  const primeraImpaga = cuotasVencidas.length
    ? cuotasVencidas.map(c => fechaIso(c.fechaVencimiento)).sort()[0]
    : saldo.mora > 0 && cuotasPendientes.length === 0 ? prestamo.cuotas.map(c=>fechaIso(c.fechaVencimiento)).sort().at(-1) ?? null : null;
  const diasMora = primeraImpaga ? diasTranscurridos(primeraImpaga, hoy) : 0;
  const todasPagadas = prestamo.cuotas.length > 0 && cuotasPendientes.length === 0;
  const estadoCalculado: EstadoVisiblePrestamo = saldo.mora === 0 && (todasPagadas || (prestamo.estado === 'CANCELADO' && cuotasPendientes.length === 0))
    ? 'LIQUIDADO' : !primeraImpaga ? 'VIGENTE' : diasMora >= 360 ? 'EXTRAJUDICIAL' : 'MOROSO';

  return {
    estadoCalculado,
    diasMora,
    primeraCuotaImpaga: primeraImpaga,
    cuotasVencidas: cuotasVencidas.length,
    importeCuotasVencidasCentimos: cuotasVencidas.reduce((s, c) => s + saldoCuota(c).total, 0),
    capitalDeCuotasPendientesCentimos: cuotasPendientes.reduce((s, c) => s + saldoCuota(c).capital, 0),
  };
}

export function estadoDeCliente(estados: readonly EstadoVisiblePrestamo[]): EstadoVisibleCliente {
  if (!estados.length) return 'SIN_PRESTAMOS';
  if (estados.includes('EXTRAJUDICIAL')) return 'EXTRAJUDICIAL';
  if (estados.includes('MOROSO')) return 'MOROSO';
  if (estados.includes('VIGENTE')) return 'VIGENTE';
  return 'SIN_DEUDA';
}
