import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { centimos } from './estados.js';

const audience = 'mercado-pago-checkout-academico';
const paymentScope = z.object({
  referencia: z.string().uuid(),
  prestamoId: z.string().uuid(),
  cuotaId: z.string().uuid().optional(),
  trabajadorId: z.string().uuid(),
  monto: z.number().int().min(100).max(500),
});
const providerId = z.union([z.string(), z.number()]).transform(String);
const preferenceResponse = z.object({ init_point: z.url(), collector_id: providerId });
const pagoProveedor = z.object({
  id: providerId.optional(),
  external_reference: z.string().nullable().optional(),
  currency_id: z.string(),
  collector_id: providerId,
  transaction_amount: z.union([z.string(),z.number()]),
  live_mode: z.boolean(),
  payment_type_id: z.string().optional(),
  payment_method_id: z.string().optional(),
  statement_descriptor: z.string().nullish(),
  payer: z.object({ email: z.string().nullish() }).nullish(),
  status: z.string(),
});
const searchResponse = z.object({ results: z.array(pagoProveedor) });
const pagoRecuperable = pagoProveedor.extend({
  description: z.literal('Cuota de préstamo académica'),
  additional_info: z.object({ items: z.array(z.object({ id: z.string() })) }),
});
type PagoProveedor = z.infer<typeof pagoProveedor>;

function esPagoDePrueba(pago: PagoProveedor) {
  // Checkout Pro también procesa compras ficticias con usuarios de prueba en su entorno productivo.
  return !pago.live_mode || (
    pago.statement_descriptor?.trim().toLowerCase() === 'mercadopago*fake' &&
    /@testuser\.com$/i.test(pago.payer?.email ?? '')
  );
}

function medioDePago(pago: PagoProveedor): 'YAPE' | 'TARJETA' | undefined {
  return pago.payment_method_id === 'yape' ? 'YAPE'
    : /^(credit|debit|prepaid)_card$/.test(pago.payment_type_id ?? '') ? 'TARJETA' : undefined;
}

export function esEntornoCheckoutAcademico(env = process.env) {
  return env.NODE_ENV !== 'production'
    && env.ENABLE_DEMO_SEED === 'true'
    && env.DEMO_DATABASE_CONFIRMATION === 'BASE_AISLADA';
}

export function configuracionCheckout(env = process.env) {
  const token = env.MERCADO_PAGO_TEST_ACCESS_TOKEN?.trim();
  const vendedor = env.MERCADO_PAGO_TEST_SELLER_ID?.trim();
  const comprador = env.MERCADO_PAGO_TEST_BUYER_EMAIL?.trim();
  const secretoLocal = env.JWT_SECRET;
  if (!esEntornoCheckoutAcademico(env) || !token || !vendedor || !/^\d+$/.test(vendedor)
    || !comprador || !/^[^@\s]+@testuser\.com$/i.test(comprador) || !secretoLocal) return null;
  return { token, vendedor, comprador, claveLocal: new TextEncoder().encode(secretoLocal) };
}

type Configuracion = NonNullable<ReturnType<typeof configuracionCheckout>>;

async function consultarProveedor(config: Configuracion, path: string, body?: object): Promise<unknown> {
  const respuesta = await fetch(`https://api.mercadopago.com${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });
  if (!respuesta.ok) throw new Error('Mercado Pago no aceptó la solicitud.');
  return respuesta.json();
}

export async function crearCheckoutPrueba(config: Configuracion, datos: Omit<z.infer<typeof paymentScope>, 'referencia' | 'cuotaId'> & { cuotaId: string }) {
  const referencia = randomUUID();
  const payload = paymentScope.parse({ ...datos, referencia });
  const preferencia = preferenceResponse.parse(await consultarProveedor(config, '/checkout/preferences', {
    external_reference: referencia,
    payer: { email: config.comprador },
    items: [{ id: referencia, title: 'Cuota de préstamo académica', quantity: 1,
      currency_id: 'PEN', unit_price: payload.monto / 100 }],
  }));
  const url = new URL(preferencia.init_point);
  if (preferencia.collector_id !== config.vendedor || url.protocol !== 'https:' ||
    !['www.mercadopago.com.pe','www.mercadopago.com'].includes(url.hostname)) {
    throw new Error('La preferencia no coincide con la cuenta de prueba.');
  }
  const comprobacion = await new SignJWT(payload).setProtectedHeader({ alg: 'HS256' })
    .setAudience(audience).setExpirationTime('1h').sign(config.claveLocal);
  return { url: url.href, comprobacion };
}

export async function leerCheckoutPrueba(config: Configuracion, comprobacion: string) {
  const { payload } = await jwtVerify(comprobacion, config.claveLocal, { audience, algorithms: ['HS256'] });
  return paymentScope.parse(payload);
}

export async function recuperarPagoPrueba(config: Configuracion, operacion: string) {
  const resultado = pagoRecuperable.safeParse(await consultarProveedor(config, `/v1/payments/${encodeURIComponent(operacion)}`));
  if (!resultado.success) return null;
  const pago = resultado.data;
  const referencia = z.uuid().safeParse(pago.external_reference);
  const monto = centimos(pago.transaction_amount);
  const medio = medioDePago(pago);
  if (!referencia.success || !medio || !esPagoDePrueba(pago) || pago.status !== 'approved' ||
    pago.id !== operacion || pago.collector_id !== config.vendedor || pago.currency_id !== 'PEN' ||
    !Number.isSafeInteger(monto) || monto < 100 || monto > 500 ||
    !pago.additional_info.items.some(item => item.id === referencia.data)) return null;
  return { referencia: referencia.data, monto, medio };
}

export async function estadoCheckoutPrueba(config: Configuracion, intento: z.infer<typeof paymentScope>) {
  const params = new URLSearchParams({ external_reference: intento.referencia, sort: 'date_created', criteria: 'desc' });
  const { results } = searchResponse.parse(await consultarProveedor(config, `/v1/payments/search?${params}`));
  const coincidentes = results.filter(p => esPagoDePrueba(p) && p.external_reference === intento.referencia &&
    p.collector_id === config.vendedor && p.currency_id === 'PEN' && centimos(p.transaction_amount) === intento.monto);
  const aprobado = coincidentes.find(p => p.status === 'approved');
  if (aprobado) {
    return { estado: 'APROBADO', operacion: aprobado.id, medio: medioDePago(aprobado) } as const;
  }
  if (coincidentes.some(p => ['pending','in_process','authorized'].includes(p.status))) return { estado: 'PENDIENTE' } as const;
  const rechazado = coincidentes.some(p => ['rejected','cancelled','refunded','charged_back'].includes(p.status));
  return { estado: rechazado ? 'RECHAZADO' : 'PENDIENTE' } as const;
}
