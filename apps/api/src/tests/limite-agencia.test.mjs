import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluarCupoAgencia, LIMITE_AGENCIA_CENTIMOS } from '../modules/prestamos/limite-agencia.ts';

test('cupo S/ 50 000 por agencia: monto máximo expresado en céntimos', () => {
  assert.equal(LIMITE_AGENCIA_CENTIMOS, 5_000_000);
});
test('una agencia sin préstamos dispone de S/ 50 000', () => {
  assert.equal(evaluarCupoAgencia(0, 1_000_000).disponibleCentimos, 5_000_000);
  assert.equal(evaluarCupoAgencia(0, 1_000_000).excedeLimite, false);
});
test('con S/ 46 000, permite S/ 4 000', () => {
  const r = evaluarCupoAgencia(4_600_000, 400_000);
  assert.equal(r.excedeLimite, false);
  assert.equal(r.disponibleCentimos, 400_000);
});
test('con S/ 46 000, rechaza S/ 5 000', () => {
  assert.equal(evaluarCupoAgencia(4_600_000, 500_000).excedeLimite, true);
});
test('no permite préstamo adicional cuando la agencia está llena', () => {
  assert.equal(evaluarCupoAgencia(5_000_000, 100).excedeLimite, true);
});
test('no se admiten montos negativos ni fraccionarios en céntimos', () => {
  assert.throws(() => evaluarCupoAgencia(-1, 100));
  assert.throws(() => evaluarCupoAgencia(0, 0.5));
});
test('si una agencia excede el límite por datos históricos, no habilita nuevas operaciones', () => {
  const r = evaluarCupoAgencia(5_300_000, 100);
  assert.equal(r.disponibleCentimos, 0);
  assert.equal(r.excedeLimite, true);
});
