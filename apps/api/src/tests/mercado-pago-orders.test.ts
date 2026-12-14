import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { cancelarOrdenMercadoPago, configMercadoPagoOrders, consultarImporteMercadoPago, crearOrdenMercadoPago, firmaWebhookMercadoPago,
  leerOrdenMercadoPago, prepararOrdenMercadoPago, resultadoOrden } from '../modules/prestamos/mercado-pago-orders.js';

const entorno = {
  MERCADO_PAGO_MODO: 'prueba', ENABLE_DEMO_SEED: 'true', DEMO_DATABASE_CONFIRMATION: 'BASE_AISLADA',
  MERCADO_PAGO_ACCESS_TOKEN: 'token-ficticio', MERCADO_PAGO_SELLER_ID: '123',
  MERCADO_PAGO_APP_ID: '456', MERCADO_PAGO_WEBHOOK_SECRET: 'secreto-ficticio', WEB_ORIGIN: 'https://demo.example.com',
};
const config = configMercadoPagoOrders(entorno)!;
const referencia = randomUUID();
const id = 'ORDTST01KS5AJ6HTK2HRQ3XJ3C2JCKP9';
const orden = {
  id, external_reference: referencia, currency: 'PEN', user_id: '123', integration_data: { application_id: '456' },
  status: 'processed', status_detail: 'accredited', total_amount: '5.00', total_paid_amount: '5.00',
  checkout_url: `https://www.mercadopago.com.pe/checkout/v1/redirect?order_id=${id}`,
  transactions: { payments: [{ id: 'PAY001', status: 'processed', status_detail: 'accredited',
    paid_amount: '5.00', payment_method: { id: 'visa', type: 'credit_card' } }] },
} as const;

test('las credenciales de prueba y producción quedan separadas por la base académica', () => {
  assert.ok(config);
  assert.equal(configMercadoPagoOrders({ ...entorno, ENABLE_DEMO_SEED: 'false' }), null);
  assert.equal(configMercadoPagoOrders({ ...entorno, MERCADO_PAGO_MODO: 'produccion' }), null);
});

test('el retorno de Mercado Pago usa HTTPS y el mismo origen que la aplicación', () => {
  const retorno = (url: string) => configMercadoPagoOrders({ ...entorno, MERCADO_PAGO_RETURN_URL: url })?.retorno;
  assert.equal(config.retorno, 'https://demo.example.com/');
  assert.equal(retorno('https://demo.example.com/?origen=mercadopago'), 'https://demo.example.com/?origen=mercadopago');
  assert.equal(retorno('http://demo.example.com/'), undefined);
  assert.equal(retorno('https://otra.example.com/'), undefined);
});

test('no prepara un cobro por debajo del mínimo ni habilita reintentos de checkout', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { id: 'visa', payment_type_id: 'credit_card', status: 'active', min_allowed_amount: 3 },
    { id: 'debvisa', payment_type_id: 'debit_card', status: 'active', min_allowed_amount: 3 },
    { id: 'yape', payment_type_id: 'bank_transfer', status: 'active', min_allowed_amount: 1 },
    { id: 'otro', payment_type_id: 'bank_transfer', status: 'active', min_allowed_amount: 1 },
  ]));
  assert.deepEqual(await consultarImporteMercadoPago(config, 100), {
    TARJETA: { admiteImporte: false, minimo: 3, metodos: [] },
    YAPE: { admiteImporte: true, minimo: 1, metodos: ['yape'] },
  });
  assert.deepEqual(await prepararOrdenMercadoPago(config, referencia, 100, 'TARJETA'),
    { ok: false, mensaje: 'El mínimo informado por Mercado Pago para este medio es S/ 3.00.' });
  const permitido = await prepararOrdenMercadoPago(config, referencia, 500, 'TARJETA');
  assert.ok(permitido.ok);
  assert.deepEqual((await consultarImporteMercadoPago(config, 500)).TARJETA.metodos, ['visa', 'debvisa']);
  assert.equal(permitido.cuerpo?.config.online.retries.allowed, false);
  assert.equal(permitido.cuerpo?.total_amount, '5.00');
  assert.deepEqual(permitido.cuerpo.config.payment_method.not_allowed_types, ['bank_transfer']);
  const yape = await prepararOrdenMercadoPago(config, referencia, 100, 'YAPE');
  assert.ok(yape.ok);
  assert.deepEqual(yape.cuerpo.config.payment_method, {
    not_allowed_types: ['credit_card', 'debit_card'], not_allowed_ids: ['otro'],
  });
});

test('reusa la clave de idempotencia y confirma solo el importe y medio de la orden', async t => {
  let respuesta: unknown = orden;
  t.mock.method(globalThis, 'fetch', async (_url: string, opciones?: RequestInit) => {
    if (opciones?.method === 'POST') assert.equal(new Headers(opciones.headers).get('X-Idempotency-Key'), referencia);
    return Response.json(respuesta);
  });
  assert.equal((await crearOrdenMercadoPago(config, referencia, {})).proveedorId, id);
  const verificada = await leerOrdenMercadoPago(config, id);
  assert.equal(resultadoOrden(verificada, 500, 'TARJETA').estado, 'ACREDITADO');
  assert.equal(resultadoOrden(verificada, 500, 'YAPE').estado, 'REVISION');
  assert.throws(() => resultadoOrden(verificada, 100, 'TARJETA'));
  const rechazada = { ...verificada, status: 'failed', status_detail: 'failed', transactions: { payments: [
    { id: 'PAY001', status: 'failed', status_detail: 'card_disabled' },
  ] } };
  assert.deepEqual(resultadoOrden(rechazada, 500, 'TARJETA'), { estado: 'RECHAZADO', motivo: 'card_disabled' });
  respuesta = { ...orden, user_id: 'otro' };
  await assert.rejects(leerOrdenMercadoPago(config, id));
});

test('valida la firma de la notificación y rechaza un id alterado', () => {
  const ts = '1742505638683';
  const requestId = 'prueba-http';
  const hash = createHmac('sha256', config.secreto).update(`id:${id.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  assert.equal(firmaWebhookMercadoPago(config, id, requestId, `ts=${ts},v1=${hash}`), true);
  assert.equal(firmaWebhookMercadoPago(config, id + 'A', requestId, `ts=${ts},v1=${hash}`), false);
});

test('cierra el enlace con una clave independiente y verifica el resultado en Mercado Pago', async t => {
  const claves: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, opciones?: RequestInit) => {
    if (opciones?.method === 'POST') {
      assert.equal(url, `https://api.mercadopago.com/v1/orders/${id}/cancel`);
      assert.equal(opciones.body, undefined);
      claves.push(new Headers(opciones.headers).get('X-Idempotency-Key')!);
    } else {
      assert.equal(url, `https://api.mercadopago.com/v1/orders/${id}`);
    }
    return Response.json({ ...orden, status: 'canceled', status_detail: 'canceled', total_paid_amount: '0.00', transactions: undefined });
  });
  for (let intento = 0; intento < 2; intento++) {
    const cancelada = await cancelarOrdenMercadoPago(config, id, referencia);
    assert.equal(resultadoOrden(cancelada, 500, 'YAPE').estado, 'RECHAZADO');
  }
  assert.match(claves[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(claves[0], referencia);
  assert.equal(claves[0], claves[1]);
});
