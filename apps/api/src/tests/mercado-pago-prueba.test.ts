import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { configuracionCheckout, crearCheckoutPrueba, estadoCheckoutPrueba, leerCheckoutPrueba, recuperarPagoPrueba } from '../modules/prestamos/mercado-pago-prueba.js';

const entorno = {
  ENABLE_DEMO_SEED: 'true',
  DEMO_DATABASE_CONFIRMATION: 'BASE_AISLADA',
  MERCADO_PAGO_TEST_ACCESS_TOKEN: 'token-ficticio-para-pruebas',
  MERCADO_PAGO_TEST_SELLER_ID: '123',
  MERCADO_PAGO_TEST_BUYER_EMAIL: 'comprador@testuser.com',
  JWT_SECRET: 'clave-ficticia-exclusiva-de-las-pruebas',
};
const config = configuracionCheckout(entorno)!;

test('Checkout Pro requiere el entorno académico y un comprador de prueba', () => {
  assert.ok(config);
  assert.equal(configuracionCheckout({ ...entorno, NODE_ENV: 'production' }), null);
  assert.equal(configuracionCheckout({ ...entorno, MERCADO_PAGO_TEST_BUYER_EMAIL: 'comprador@example.com' }), null);
  assert.equal(configuracionCheckout({ ...entorno, MERCADO_PAGO_TEST_ACCESS_TOKEN: '' }), null);
});

test('crea la preferencia en soles y firma el importe y el préstamo para comprobarla', async (t) => {
  const datos = { prestamoId: randomUUID(), cuotaId: randomUUID(), trabajadorId: randomUUID(), monto: 102 };
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    assert.equal(input, 'https://api.mercadopago.com/checkout/preferences');
    const body = JSON.parse(String(init.body));
    assert.equal(body.items[0].unit_price, 1.02);
    assert.equal(body.items[0].currency_id, 'PEN');
    assert.equal(body.payer.email, 'comprador@testuser.com');
    return Response.json({ init_point:'https://www.mercadopago.com.pe/checkout/v1/redirect?pref_id=1', collector_id:123 });
  });
  const checkout = await crearCheckoutPrueba(config, datos);
  const comprobacion = await leerCheckoutPrueba(config, checkout.comprobacion);
  assert.equal(comprobacion.prestamoId, datos.prestamoId);
  assert.equal(comprobacion.cuotaId, datos.cuotaId);
  assert.equal(comprobacion.trabajadorId, datos.trabajadorId);
  assert.equal(comprobacion.monto, 102);
  await assert.rejects(leerCheckoutPrueba(config, checkout.comprobacion + '.alterado'));
});

test('solo confirma una operación de prueba que coincida con la referencia, el importe, la moneda y el vendedor', async (t) => {
  const intento = { referencia:randomUUID(), prestamoId:randomUUID(), trabajadorId:randomUUID(), monto:255 };
  const valido = { id:987, external_reference:intento.referencia, currency_id:'PEN', collector_id:123,
    transaction_amount:2.55, live_mode:false, status:'approved', payment_type_id:'credit_card' };
  const falsoEnProd = { ...valido, live_mode:true, statement_descriptor:'Mercadopago*fake',
    payer: { email: 'comprador@testuser.com' } };
  const respuestas = [[
    { ...valido, live_mode:true }, { ...valido, transaction_amount:2.50 },
    { ...valido, currency_id:'USD' }, { ...valido, collector_id:456 },
    { ...valido, external_reference:randomUUID() },
    { ...falsoEnProd, payer: { email: 'persona@example.com' } },
  ], [{ ...valido, status:'rejected' }], [valido], [falsoEnProd]];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    assert.equal(new URL(input).searchParams.get('external_reference'), intento.referencia);
    return Response.json({ results: respuestas.shift() });
  });
  assert.equal((await estadoCheckoutPrueba(config, intento)).estado, 'PENDIENTE');
  assert.equal((await estadoCheckoutPrueba(config, intento)).estado, 'RECHAZADO');
  const aprobado = { estado: 'APROBADO', operacion: '987', medio: 'TARJETA' };
  assert.deepEqual(await estadoCheckoutPrueba(config, intento), aprobado);
  assert.deepEqual(await estadoCheckoutPrueba(config, intento), aprobado);
});

test('recupera solo una operación aprobada con el artículo y el vendedor de la demo', async (t) => {
  const referencia = randomUUID();
  const pago = {
    id: 987, external_reference: referencia, collector_id: 123, currency_id: 'PEN', transaction_amount: 5,
    status: 'approved', live_mode: true, statement_descriptor: 'Mercadopago*fake',
    payer: { email: 'comprador@testuser.com' }, payment_type_id: 'credit_card',
    description: 'Cuota de préstamo académica', additional_info: { items: [{ id: referencia }] },
  };
  const respuestas = [pago, { ...pago, additional_info: { items: [{ id: randomUUID() }] } }, { ...pago, collector_id: 321 }];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://api.mercadopago.com/v1/payments/987');
    return Response.json(respuestas.shift());
  });
  assert.deepEqual(await recuperarPagoPrueba(config, '987'), { referencia, monto: 500, medio: 'TARJETA' });
  assert.equal(await recuperarPagoPrueba(config, '987'), null);
  assert.equal(await recuperarPagoPrueba(config, '987'), null);
});
