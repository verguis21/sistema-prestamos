import { centimos, diasTranscurridos, fechaPeru } from './estados.js';

export type Importe = { toString(): string } | string | number;
export type CuotaSaldo = {
  id?: string;
  fechaVencimiento: Date | string;
  estado: 'PENDIENTE' | 'PAGADA';
  capital: Importe;
  interes?: Importe;
  montoCuota: Importe;
  capitalPagado?: Importe;
  interesPagado?: Importe;
};
export type Cartera = {
  estado: 'ACTIVO' | 'CANCELADO';
  cuotas: readonly CuotaSaldo[];
  moraPendiente?: Importe;
  moraCalculadaHasta?: Date | string | null;
  moraSuspendidaHasta?: Date | string | null;
};
export const iso = (d: Date | string) => (d instanceof Date ? d.toISOString() : d).slice(0,10);
export function sumarDias(d: string, n: number) {
  const f = new Date(d + 'T00:00:00Z');
  f.setUTCDate(f.getUTCDate() + n);
  return iso(f);
}
const valor = (n?: Importe) => n == null ? 0 : centimos(n);
export function saldoCuota(c: CuotaSaldo) {
  if (c.estado === 'PAGADA') return { capital: 0, interes: 0, total: 0 };
  const capital = Math.max(0, valor(c.capital) - valor(c.capitalPagado));
  const interes = Math.max(0, (c.interes == null ? valor(c.montoCuota) - valor(c.capital) : valor(c.interes)) - valor(c.interesPagado));
  return { capital, interes, total: capital + interes };
}
/** Mora académica simple, 1% diario sobre TODO el capital pendiente.
 * El día de vencimiento no genera mora. Los pagos congelan el cálculo
 * hasta el siguiente vencimiento (inclusive se retoma ese día).
 * No capitalizamos intereses ni mora previa. */
export function saldoPrestamo(p: Cartera, hoy = fechaPeru()) {
  const cuotas = p.cuotas.map(c => ({ ...c, ...saldoCuota(c) }));
  const capital = cuotas.reduce((s,c) => s+c.capital,0);
  const interes = cuotas.reduce((s,c) => s+c.interes,0);
  const vencidas = cuotas.filter(c => c.total > 0 && iso(c.fechaVencimiento) < hoy);
  const primera = vencidas.map(c=>iso(c.fechaVencimiento)).sort()[0];
  let mora = valor(p.moraPendiente);
  const ultima = p.moraCalculadaHasta ? iso(p.moraCalculadaHasta) : null;
  if (ultima && hoy < ultima) throw new Error('La fecha de corte no puede preceder a un pago ya registrado.');
  if (capital && primera) {
    const desde = [sumarDias(primera,1), ultima ? sumarDias(ultima,1) : '', p.moraSuspendidaHasta ? iso(p.moraSuspendidaHasta) : ''].sort().at(-1)!;
    if (desde <= hoy) mora += Math.round(capital * 0.01 * (diasTranscurridos(desde,hoy)+1));
  }
  return { capital, interes, mora, total: capital+interes+mora, primera, vencidas, cuotas };
}
export function calcularPago(p: Cartera, cuotaId: string, monto: number, hoy: string) {
  if (!Number.isSafeInteger(monto) || monto <= 0) throw new Error('Importe de pago inválido.');
  const saldo = saldoPrestamo(p,hoy);
  const cuota = saldo.cuotas.find(c=>c.id===cuotaId);
  if (!cuota) throw new Error('La cuota no pertenece al préstamo.');
  if (monto > cuota.total + saldo.mora) throw new Error('El importe supera el saldo de la cuota más la mora pendiente.');
  const capital = Math.min(monto,cuota.capital);
  const interes = Math.min(monto-capital,cuota.interes);
  const mora = monto-capital-interes;
  // Solo una amortización de capital de un crédito vencido suspende la mora.
  // Si ya no hay vencimientos futuros, se conserva la periodicidad de 30 días.
  let suspension = p.moraSuspendidaHasta ? iso(p.moraSuspendidaHasta) : null;
  if (capital > 0 && saldo.primera) {
    const fechas = p.cuotas.map(c=>iso(c.fechaVencimiento)).sort();
    let siguiente = fechas.find(f=>f>hoy);
    if (!siguiente) {
      const ultimo = fechas.at(-1) ?? hoy;
      siguiente = sumarDias(ultimo, (Math.floor(diasTranscurridos(ultimo,hoy)/30)+1)*30);
    }
    suspension = siguiente;
  }
  return { capital, interes, mora, capitalPendiente: saldo.capital-capital,
    moraPendiente: saldo.mora-mora, totalPendiente: saldo.total-monto,
    cuotaPagada: cuota.total===capital+interes, suspension };
}
export type ColorCartera = 'rojo'|'amarillo'|'verde'|'negro'|'neutro';
export function clasificarCartera(p: Cartera, hoy: string, estado: string) {
  const saldo=saldoPrestamo(p,hoy);
  const fechas=saldo.cuotas.filter(c=>c.total>0).map(c=>iso(c.fechaVencimiento)).sort();
  const semanaInicio=sumarDias(hoy,-((new Date(hoy+'T00:00:00Z').getUTCDay()+6)%7));
  const semanaFin=sumarDias(semanaInicio,6);
  const enMes=fechas.some(f=>f.slice(0,7)===hoy.slice(0,7));
  const color:ColorCartera = estado==='LIQUIDADO'?'negro':estado==='MOROSO'?'rojo':estado==='EXTRAJUDICIAL'?'neutro':fechas.includes(hoy)?'amarillo':fechas.some(f=>f>=semanaInicio&&f<=semanaFin)?'verde':'neutro';
  return { color, enMes, proximoVencimiento: fechas[0]??null, saldoCapitalCentimos: saldo.capital, moraCentimos: saldo.mora, saldoTotalCentimos: saldo.total };
}

export function visibleEnCartera(p:{estadoCalculado:string;enMes:boolean;color:ColorCartera}, estado:string, inicial:boolean) {
  if (estado==='INICIAL' && inicial) return p.estadoCalculado==='MOROSO' || (p.estadoCalculado==='VIGENTE'&&p.enMes);
  if (estado==='TODOS'||estado==='INICIAL') return true;
  if (estado==='HOY') return p.color==='amarillo';
  if (estado==='SEMANA') return p.color==='verde'||p.color==='amarillo';
  return p.estadoCalculado===estado;
}
