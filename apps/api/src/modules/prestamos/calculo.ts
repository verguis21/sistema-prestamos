/** Motor de cronograma francés: TEA 30%, año comercial 360, periodos de 30 días. */
export const TEA = 0.30;
export const DIAS_PERIODO = 30;
export const BASE_ANUAL = 360;
// Límites técnicos de Decimal(12,2) y tamaño del cronograma; no son cupos comerciales.
export const MAX_CENTIMOS_DB = 999_999_999_999;
export const MAX_CUOTAS_TECNICO = 1200;
export const TASA_PERIODO = Math.pow(1 + TEA, DIAS_PERIODO / BASE_ANUAL) - 1;

export type FilaCronograma = {
  numeroCuota: number;
  fechaVencimiento: string;
  capital: string;
  interes: string;
  montoCuota: string;
  saldoRestante: string;
};

export type ResultadoCronograma = {
  cuotaFija: string;
  interesTotal: string;
  montoTotal: string;
  tasaPeriodoPorcentaje: number;
  cuotas: FilaCronograma[];
  avisoRedondeo: string | null;
};

export function centimosDeMonto(valor: string): number {
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(valor)) {
    throw new Error('El monto debe tener como máximo dos decimales.');
  }
  const [entero, decimal = ''] = valor.split('.');
  const centimos = Number(entero) * 100 + Number(decimal.padEnd(2, '0'));
  if (!Number.isSafeInteger(centimos) || centimos < 1 || centimos > MAX_CENTIMOS_DB) {
    throw new Error('Introduce un monto positivo representable con dos decimales.');
  }
  return centimos;
}

export function dinero(centimos: number): string {
  return (centimos / 100).toFixed(2);
}

export function convertirFecha(fecha: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error('La fecha debe utilizar AAAA-MM-DD.');
  const valor = new Date(`${fecha}T00:00:00.000Z`);
  if (!Number.isFinite(valor.getTime()) || valor.toISOString().slice(0, 10) !== fecha) {
    throw new Error('La fecha del préstamo no es válida.');
  }
  return valor;
}

export function generarCronograma(montoCentimos: number, plazoMeses: number, fecha: string): ResultadoCronograma {
  if (!Number.isSafeInteger(montoCentimos) || montoCentimos < 1 || montoCentimos > MAX_CENTIMOS_DB) {
    throw new Error('Introduce un monto positivo representable con dos decimales.');
  }
  if (!Number.isInteger(plazoMeses) || plazoMeses < 1 || plazoMeses > MAX_CUOTAS_TECNICO) {
    throw new Error('El plazo debe ser positivo y no superar 1200 cuotas (capacidad técnica).');
  }
  if (montoCentimos < plazoMeses) throw new Error('El capital debe permitir al menos un céntimo por cuota.');
  const fechaBase = convertirFecha(fecha);
  const cuotaIdeal = montoCentimos * TASA_PERIODO / (1 - Math.pow(1 + TASA_PERIODO, -plazoMeses));
  const cuotaBase = Math.max(1, Math.round(cuotaIdeal));
  if (cuotaBase <= 0) throw new Error('No fue posible calcular una cuota válida.');

  let saldoExacto = montoCentimos;
  let saldo = montoCentimos;
  let sumaIntereses = 0;
  let sumaCuotas = 0;
  const cuotas: FilaCronograma[] = [];
  for (let n = 1; n <= plazoMeses; n++) {
    // Calcular internamente sin redondear el saldo; redondear sólo valores monetarios mostrados.
    // Así también se admite S/ 1 con plazos largos sin cuotas de S/ 0.
    const interesExacto = saldoExacto * TASA_PERIODO;
    const amortizacionExacta = cuotaIdeal - interesExacto;
    saldoExacto = Math.max(0, saldoExacto - amortizacionExacta);
    // Reservar al menos S/ 0.01 para cada una de las cuotas restantes.
    // Evita amortizaciones en cero al simular S/ 1 con 60 cuotas.
    const restanteMinimo = Math.min(Math.max(0, saldo - 1), plazoMeses - n);
    const siguienteSaldo = n === plazoMeses ? 0 : Math.max(0, Math.min(Math.max(0, saldo - 1), Math.max(restanteMinimo, Math.round(saldoExacto))));
    const amortizacion = saldo - siguienteSaldo;
    const interes = Math.round(interesExacto);
    const totalCuota = interes + amortizacion;
    saldo = siguienteSaldo;
    sumaIntereses += interes;
    sumaCuotas += totalCuota;

    const vencimiento = new Date(fechaBase.getTime());
    // El desembolso cuenta como día 1 del primer periodo.
    vencimiento.setUTCDate(vencimiento.getUTCDate() + DIAS_PERIODO * n - 1);
    cuotas.push({
      numeroCuota: n,
      fechaVencimiento: vencimiento.toISOString().slice(0, 10),
      capital: dinero(amortizacion),
      interes: dinero(interes),
      montoCuota: dinero(totalCuota),
      saldoRestante: dinero(saldo),
    });
  }
  if (sumaCuotas > MAX_CENTIMOS_DB || cuotas.some(c => !/^\d{4}-\d{2}-\d{2}$/.test(c.fechaVencimiento))) throw new Error('Cronograma fuera de la capacidad de almacenamiento.');
  const maxDiferencia = Math.max(...cuotas.map(c => Math.abs(Math.round(Number(c.montoCuota) * 100) - cuotaBase)));
  return {
    cuotaFija: dinero(cuotaBase),
    interesTotal: dinero(sumaIntereses),
    montoTotal: dinero(sumaCuotas),
    tasaPeriodoPorcentaje: Number((TASA_PERIODO * 100).toFixed(8)),
    cuotas,
    avisoRedondeo: maxDiferencia > 1
      ? 'Por el redondeo a céntimos, la última cuota tiene un ajuste. Este efecto puede ser considerable en préstamos pequeños y plazos largos.'
      : null,
  };
}
