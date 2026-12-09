/** Control provisional del cupo por sucursal para Sprint 1.
 * Se cuenta el monto ORIGINAL de préstamos en estado ACTIVO otorgados
 * por esa agencia. No se liberan importes por pagos no registrados.
 * La definición contable definitiva debe confirmarla el profesor.
 */
export const LIMITE_AGENCIA_CENTIMOS = 5_000_000; // S/ 50 000.00

export type ResultadoCupoAgencia = {
  limiteCentimos: number;
  comprometidoCentimos: number;
  disponibleCentimos: number;
  excedeLimite: boolean;
};

export function evaluarCupoAgencia(
  comprometidoCentimos: number,
  solicitadoCentimos: number,
): ResultadoCupoAgencia {
  if (!Number.isSafeInteger(comprometidoCentimos) || comprometidoCentimos < 0 ||
      !Number.isSafeInteger(solicitadoCentimos) || solicitadoCentimos < 0) {
    throw new Error('El cupo de agencia requiere importes no negativos expresados en céntimos.');
  }
  return {
    limiteCentimos: LIMITE_AGENCIA_CENTIMOS,
    comprometidoCentimos,
    disponibleCentimos: Math.max(0, LIMITE_AGENCIA_CENTIMOS - comprometidoCentimos),
    excedeLimite: comprometidoCentimos + solicitadoCentimos > LIMITE_AGENCIA_CENTIMOS,
  };
}
