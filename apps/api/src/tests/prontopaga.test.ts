import assert from 'node:assert/strict';
import test from 'node:test';
import { abrirProntoPaga, configuracionProntoPaga, firmaProntoPaga, verificarProntoPaga } from '../modules/prestamos/prontopaga.js';

const env = {
  PRONTO_PAGA_AMBIENTE: 'sandbox', PRONTO_PAGA_BEARER_TOKEN: 'token-ficticio', PRONTO_PAGA_SECRET_KEY: 'clave-ficticia',
  PRONTO_PAGA_API_PUBLICA: 'https://api.example.com', PRONTO_PAGA_WEB_PUBLICA: 'https://web.example.com',
  ENABLE_DEMO_SEED: 'true', DEMO_DATABASE_CONFIRMATION: 'BASE_AISLADA',
};
const config = configuracionProntoPaga(env)!;
const orden = '68a99120-f080-480e-be37-48b4f94c09bb';
const uid = '01JQS0FA3F17BXMSPB60Z2A2MK';

test('requiere base aislada para sandbox y bloquea producción en esa base', () => {
  assert.ok(config);
  assert.equal(configuracionProntoPaga({ ...env, DEMO_DATABASE_CONFIRMATION: '' }), null);
  assert.equal(configuracionProntoPaga({ ...env, PRONTO_PAGA_AMBIENTE: 'produccion' }), null);
  assert.equal(configuracionProntoPaga({ ...env, PRONTO_PAGA_API_PUBLICA: 'http://localhost:3040' }), null);
});

test('crea el checkout de tarjeta por S/ 1 y admite Yape web sin enlace', async t => {
  const peticion = t.mock.method(globalThis, 'fetch', async (_url: Parameters<typeof fetch>[0], opciones?: RequestInit) => {
    const { sign, ...campos } = JSON.parse(String(opciones?.body));
    assert.equal(sign, firmaProntoPaga(campos, config.secreto));
    assert.equal(campos.amount, '1.00');
    assert.equal(campos.order, orden);
    assert.equal(campos.urlConfirmation, 'https://api.example.com/api/webhooks/prontopaga');
    return Response.json(campos.paymentMethod === 'pe_card_payment'
      ? { uid, urlPay: `https://sandbox.prontopaga.com/payment/rest/${uid}` }
      : { uid, status: 'created', yape: { id: 'ficticio' } });
  });
  const cliente = { orden, monto: 100, nombre: 'Cliente de prueba', correo: 'pago@example.com', celular: '999999999', dni: '90000015' };
  assert.equal((await abrirProntoPaga(config, { ...cliente, medio: 'TARJETA' })).uid, uid);
  assert.deepEqual(await abrirProntoPaga(config, { ...cliente, medio: 'YAPE' }), { uid, url: null });
  assert.equal(peticion.mock.callCount(), 2);
});

test('solo aprueba un pago autenticado que coincide con la orden, la moneda y el importe', async t => {
  const respuesta = { uid, order: orden, amount: '5.00', status: 'success', country: 'PE', currency: 'PEN' };
  let datos: typeof respuesta = respuesta;
  t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0], opciones?: RequestInit) => {
    assert.equal(url, `https://sandbox.prontopaga.com/api/payment/data/${uid}`);
    assert.equal(new Headers(opciones?.headers).get('Authorization'), 'Bearer token-ficticio');
    return Response.json(datos);
  });
  const cobro = { id: orden, uid, monto: 500 };
  assert.equal((await verificarProntoPaga(config, cobro)).estado, 'APROBADO');
  datos = { ...respuesta, status: 'pending' };
  assert.equal((await verificarProntoPaga(config, cobro)).estado, 'PENDIENTE');
  datos = { ...respuesta, status: 'expired' };
  assert.equal((await verificarProntoPaga(config, cobro)).estado, 'RECHAZADO');
  for (const cambio of [{ amount: '4.99' }, { currency: 'USD' }, { order: 'ajena' }, { uid: 'ajeno' }]) {
    datos = { ...respuesta, ...cambio };
    await assert.rejects(verificarProntoPaga(config, cobro));
  }
});
