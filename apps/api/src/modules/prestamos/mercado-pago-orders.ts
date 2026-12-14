import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { centimos } from './estados.js';

export const medioMercadoPago = z.enum(['TARJETA', 'YAPE']);
export type MedioMercadoPago = z.infer<typeof medioMercadoPago>;
const idOrden = z.string().regex(/^ORD[A-Z0-9]{8,80}$/i);
const importe = z.string().regex(/^\d{1,14}(\.\d{1,2})?$/);

export function configMercadoPagoOrders(env = process.env) {
  const modo = env.MERCADO_PAGO_MODO;
  if (modo !== 'prueba' && modo !== 'produccion') return null;
  const aislada = env.ENABLE_DEMO_SEED === 'true' && env.DEMO_DATABASE_CONFIRMATION === 'BASE_AISLADA';
  if ((modo === 'prueba' && !aislada) ||
      (modo === 'produccion' && (env.ENABLE_DEMO_SEED === 'true' || env.DEMO_DATABASE_CONFIRMATION === 'BASE_AISLADA'))) return null;
  const token = env.MERCADO_PAGO_ACCESS_TOKEN?.trim();
  const vendedor = env.MERCADO_PAGO_SELLER_ID?.trim();
  const aplicacion = env.MERCADO_PAGO_APP_ID?.trim();
  const secreto = env.MERCADO_PAGO_WEBHOOK_SECRET?.trim();
  const web = z.url().safeParse(env.WEB_ORIGIN);
  if (!token || !vendedor || !/^\d+$/.test(vendedor) || !aplicacion || !/^\d+$/.test(aplicacion) || !secreto || !web.success) return null;
  const origenWeb = new URL(web.data);
  const retornoUrl = z.url().safeParse(env.MERCADO_PAGO_RETURN_URL?.trim() || origenWeb.origin);
  if (!retornoUrl.success) return null;
  const retorno = new URL(retornoUrl.data);
  if (retorno.protocol !== 'https:' || retorno.origin !== origenWeb.origin || retorno.username || retorno.password) return null;
  return { modo, token, vendedor, aplicacion, secreto, retorno: retorno.href };
}
type Config = NonNullable<ReturnType<typeof configMercadoPagoOrders>>;

export class ErrorMercadoPagoOrders extends Error {
  constructor(readonly http: number) { super('Mercado Pago no pudo completar la solicitud.'); }
}

async function consultar(config: Config, path: string, alta?: { clave: string; cuerpo?: unknown }) {
  const respuesta = await fetch(`https://api.mercadopago.com${path}`, {
    method: alta ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json',
      ...(alta ? { 'X-Idempotency-Key': alta.clave } : {}) },
    body: alta ? JSON.stringify(alta.cuerpo) : undefined,
    signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  if (!respuesta.ok) throw new ErrorMercadoPagoOrders(respuesta.status);
  return respuesta.json();
}

const tipoTarjeta = /^(credit|debit|prepaid)_card$/;
const metodo = z.object({ id: z.string(), payment_type_id: z.string(), status: z.string(),
  min_allowed_amount: z.number().nonnegative().nullable().optional(),
  max_allowed_amount: z.number().nonnegative().nullable().optional(),
});

async function mediosActivos(config: Config) {
  const metodos = z.array(metodo).parse(await consultar(config, '/v1/payment_methods'));
  return metodos.filter(m => m.status === 'active');
}

function evaluarMedio(activos: z.infer<typeof metodo>[], monto: number, medio: MedioMercadoPago) {
  const elegidos = activos.filter(m => medio === 'YAPE' ? m.id === 'yape' : m.id !== 'yape' && tipoTarjeta.test(m.payment_type_id));
  const permitidos = elegidos.filter(m => m.min_allowed_amount != null && monto >= centimos(m.min_allowed_amount) &&
    (!m.max_allowed_amount || monto <= centimos(m.max_allowed_amount)));
  const minimos = elegidos.flatMap(m => m.min_allowed_amount == null ? [] : [m.min_allowed_amount]);
  return { permitidos, minimo: minimos.length ? Math.min(...minimos) : null };
}

export async function consultarImporteMercadoPago(config: Config, monto: number) {
  const activos = await mediosActivos(config);
  function disponibilidad(medio: MedioMercadoPago) {
    const { permitidos, minimo } = evaluarMedio(activos, monto, medio);
    return { admiteImporte: permitidos.length > 0, minimo, metodos: [...new Set(permitidos.map(m => m.id))] };
  }
  return { TARJETA: disponibilidad('TARJETA'), YAPE: disponibilidad('YAPE') };
}

export async function prepararOrdenMercadoPago(config: Config, id: string, monto: number, medio: MedioMercadoPago) {
  const activos = await mediosActivos(config);
  const { permitidos, minimo } = evaluarMedio(activos, monto, medio);
  if (!permitidos.length) {
    return { ok: false, mensaje: minimo != null && monto < centimos(minimo)
      ? `El mínimo informado por Mercado Pago para este medio es S/ ${minimo.toFixed(2)}.`
      : 'Mercado Pago no confirmó un medio habilitado para este importe.' } as const;
  }
  const tiposPermitidos = new Set(permitidos.map(m => m.payment_type_id));
  const tiposExcluidos = [...new Set(activos.map(m => m.payment_type_id))].filter(tipo => !tiposPermitidos.has(tipo));
  const idsPermitidos = new Set(permitidos.map(m => m.id));
  const idsExcluidos = [...new Set(activos.filter(m => tiposPermitidos.has(m.payment_type_id) &&
    !idsPermitidos.has(m.id)).map(m => m.id))];
  const total = (monto / 100).toFixed(2);
  const titulo = config.modo === 'prueba' ? 'Cuota de préstamo académica' : 'Pago de cuota de préstamo';
  const tipoCheckout = (tipo: string) => tipo === 'digital_wallet' ? 'wallet' : tipo;
  return { ok: true, cuerpo: {
    type: 'online', processing_mode: 'manual', capture_mode: 'automatic_async',
    external_reference: id, total_amount: total, expiration_time: 'PT30M',
    items: [{ title: titulo, unit_price: total, quantity: 1 }],
    config: {
      online: { success_url: config.retorno, pending_url: config.retorno, failure_url: config.retorno,
        auto_return: 'all', retries: { allowed: false } },
      payment_method: {
        not_allowed_types: tiposExcluidos.map(tipoCheckout),
        not_allowed_ids: idsExcluidos },
    },
  } } as const;
}

const ordenApi = z.object({
  id: idOrden, external_reference: z.uuid(), status: z.string(), status_detail: z.string().optional(),
  user_id: z.union([z.string(),z.number()]).transform(String),
  integration_data: z.object({ application_id: z.union([z.string(),z.number()]).transform(String) }),
  currency: z.literal('PEN'), total_amount: importe, total_paid_amount: importe.optional(),
  checkout_url: z.url().optional(),
  transactions: z.object({ payments: z.array(z.object({
    id: z.string(), status: z.string(), status_detail: z.string(), paid_amount: importe.optional(),
    payment_method: z.object({ id: z.string().optional(), type: z.string().optional() }).optional(),
  })).optional() }).optional(),
});

function interpretarOrden(config: Config, entrada: unknown) {
  const orden = ordenApi.parse(entrada);
  if (orden.user_id !== config.vendedor || orden.integration_data.application_id !== config.aplicacion ||
    (/^ORDTST/i.test(orden.id) !== (config.modo === 'prueba'))) throw new Error('La orden no pertenece al entorno configurado.');
  return orden;
}

export async function crearOrdenMercadoPago(config: Config, clave: string, cuerpo: unknown) {
  const orden = interpretarOrden(config, await consultar(config, '/v1/orders', { clave, cuerpo }));
  if (orden.external_reference !== clave || !orden.checkout_url) throw new Error('Mercado Pago devolvió otra orden.');
  const url = new URL(orden.checkout_url);
  if (url.origin !== 'https://www.mercadopago.com.pe' || url.username || url.password) throw new Error('Checkout inválido.');
  return { proveedorId: orden.id, url: url.href };
}

export async function leerOrdenMercadoPago(config: Config, proveedorId: string) {
  const id = idOrden.parse(proveedorId);
  const orden = interpretarOrden(config, await consultar(config, `/v1/orders/${id}`));
  if (orden.id !== id) throw new Error('Mercado Pago devolvió otra orden.');
  return orden;
}

export async function cancelarOrdenMercadoPago(config: Config, proveedorId: string, referencia: string) {
  const id = idOrden.parse(proveedorId);
  const hash = createHash('sha256').update(`cancel:${referencia}`).digest('hex');
  const clave = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  await consultar(config, `/v1/orders/${id}/cancel`, { clave });
  return leerOrdenMercadoPago(config, id);
}

export function resultadoOrden(orden: z.infer<typeof ordenApi>, monto: number, medio: MedioMercadoPago) {
  if (centimos(orden.total_amount) !== monto) throw new Error('No coincide el importe de la orden.');
  const motivo = orden.status_detail;
  if (orden.status === 'processed' && motivo === 'accredited') {
    const pagos = orden.transactions?.payments?.filter(p => p.status === 'processed' && p.status_detail === 'accredited') ?? [];
    const pago = pagos[0];
    const medioConfirmado = pago?.payment_method?.id === 'yape' ? 'YAPE'
      : tipoTarjeta.test(pago?.payment_method?.type ?? '') ? 'TARJETA' : undefined;
    if (pagos.length !== 1 || !pago?.paid_amount || centimos(pago.paid_amount) !== monto ||
      !orden.total_paid_amount || centimos(orden.total_paid_amount) !== monto || medioConfirmado !== medio) {
      return { estado: 'REVISION', motivo } as const;
    }
    return { estado: 'ACREDITADO', motivo, pagoId: pago.id } as const;
  }
  if (['refunded', 'charged_back'].includes(orden.status) || motivo === 'partially_refunded') return { estado: 'REVISION', motivo } as const;
  if (orden.status === 'failed') {
    const transaccion = orden.transactions?.payments?.find(p => p.status === 'failed');
    return { estado: 'RECHAZADO', motivo: transaccion?.status_detail ?? motivo } as const;
  }
  if (['canceled', 'expired'].includes(orden.status)) return { estado: 'RECHAZADO', motivo } as const;
  return { estado: 'PENDIENTE', motivo } as const;
}

export function firmaWebhookMercadoPago(config: Config, id: string, requestId: string, firma: string) {
  if (!idOrden.safeParse(id).success || !requestId) return false;
  const ts = /(?:^|,)\s*ts=(\d+)\s*(?:,|$)/.exec(firma)?.[1];
  const hash = /(?:^|,)\s*v1=([a-f\d]{64})\s*(?:,|$)/i.exec(firma)?.[1];
  if (!ts || !hash) return false;
  const esperado = createHmac('sha256', config.secreto).update(`id:${id.toLowerCase()};request-id:${requestId};ts:${ts};`).digest();
  return timingSafeEqual(esperado, Buffer.from(hash, 'hex'));
}
