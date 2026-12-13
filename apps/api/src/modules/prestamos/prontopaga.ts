import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { centimos } from './estados.js';

export const mediosProntoPaga = z.enum(['TARJETA', 'YAPE']);
export type MedioProntoPaga = z.infer<typeof mediosProntoPaga>;
export const idProntoPaga = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const detalleProveedor = z.object({
  uid: idProntoPaga,
  order: z.string(),
  status: z.string(),
  amount: z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,14}(\.\d{1,2})?$/)),
  country: z.literal('PE'),
  currency: z.literal('PEN'),
});

export function configuracionProntoPaga(env = process.env) {
  const ambiente = env.PRONTO_PAGA_AMBIENTE;
  if (ambiente !== 'sandbox' && ambiente !== 'produccion') return null;
  if (ambiente === 'sandbox' && (env.ENABLE_DEMO_SEED !== 'true' || env.DEMO_DATABASE_CONFIRMATION !== 'BASE_AISLADA')) return null;
  if (ambiente === 'produccion' && (env.ENABLE_DEMO_SEED === 'true' || env.DEMO_DATABASE_CONFIRMATION === 'BASE_AISLADA')) return null;
  const token = env.PRONTO_PAGA_BEARER_TOKEN?.trim();
  const secreto = env.PRONTO_PAGA_SECRET_KEY?.trim();
  const api = z.url().safeParse(env.PRONTO_PAGA_API_PUBLICA);
  const web = z.url().safeParse(env.PRONTO_PAGA_WEB_PUBLICA);
  if (!token || !secreto || !api.success || !web.success) return null;
  const apiUrl = new URL(api.data);
  const webUrl = new URL(web.data);
  if ([apiUrl, webUrl].some(url => url.protocol !== 'https:' || url.username || url.password)) return null;
  return {
    ambiente, token, secreto,
    proveedor: ambiente === 'sandbox' ? 'https://sandbox.prontopaga.com' : 'https://prontopaga.com',
    confirmacion: new URL('/api/webhooks/prontopaga', apiUrl).href,
    retorno: webUrl.origin,
  } as const;
}

export type ConfigProntoPaga = NonNullable<ReturnType<typeof configuracionProntoPaga>>;

export function firmaProntoPaga(campos: Record<string, string>, secreto: string) {
  const contenido = Object.keys(campos).sort().map(campo => campo + campos[campo]).join('');
  return createHmac('sha256', secreto).update(contenido).digest('hex');
}

export class ErrorProntoPaga extends Error {
  constructor(public readonly status: number) { super('ProntoPaga no aceptó la solicitud.'); }
}

async function consultar(config: ConfigProntoPaga, ruta: string, campos?: Record<string, string>): Promise<unknown> {
  const respuesta = await fetch(`${config.proveedor}/api${ruta}`, {
    method: campos ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: campos && JSON.stringify({ ...campos, sign: firmaProntoPaga(campos, config.secreto) }),
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
  });
  if (!respuesta.ok) throw new ErrorProntoPaga(respuesta.status);
  return respuesta.json();
}

export async function abrirProntoPaga(config: ConfigProntoPaga, datos: {
  orden: string; monto: number; medio: MedioProntoPaga; nombre: string; correo: string; celular: string; dni: string;
}) {
  const campos = {
    country: 'PE', currency: 'PEN', amount: (datos.monto / 100).toFixed(2), order: datos.orden,
    paymentMethod: datos.medio === 'TARJETA' ? 'pe_card_payment' : 'yape_oneshot_payment',
    clientName: datos.nombre, clientEmail: datos.correo, clientPhone: datos.celular,
    clientDocument: datos.dni, clientDocumentType: 'DNI',
    urlConfirmation: config.confirmacion, urlFinal: config.retorno, urlRejected: config.retorno,
    ...(datos.medio === 'YAPE' ? { origin: 'web' } : {}),
  };
  const { uid, urlPay } = z.object({ uid: idProntoPaga, urlPay: z.url().optional() }).parse(await consultar(config, '/payment/new', campos));
  if (!urlPay && datos.medio === 'YAPE') return { uid, url: null };
  if (!urlPay) throw new Error('ProntoPaga no devolvió el enlace de tarjeta.');
  const url = new URL(urlPay);
  if (url.origin !== config.proveedor || url.username || url.password) throw new Error('El checkout no pertenece al entorno configurado.');
  return { uid, url: url.href };
}

export async function verificarProntoPaga(config: ConfigProntoPaga, cobro: { id: string; uid: string | null; monto: number }) {
  const ruta = cobro.uid ? `/payment/data/${encodeURIComponent(cobro.uid)}` : `/payment/order/${encodeURIComponent(cobro.id)}`;
  const detalle = detalleProveedor.parse(await consultar(config, ruta));
  if (detalle.order !== cobro.id || (cobro.uid && detalle.uid !== cobro.uid) || centimos(detalle.amount) !== cobro.monto) {
    throw new Error('Los datos del pago no coinciden con la orden.');
  }
  const estado = detalle.status === 'success' ? 'APROBADO'
    : ['rejected', 'canceled', 'expired'].includes(detalle.status) ? 'RECHAZADO' : 'PENDIENTE';
  return { estado, uid: detalle.uid };
}
