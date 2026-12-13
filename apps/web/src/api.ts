// VITE_API_URL es preferente. En producción no intentar localhost.
export const API_BASE = (import.meta.env.VITE_API_URL ||
  (import.meta.env.PROD ? 'https://sistema-prestamos-api-kr18.onrender.com' : 'http://localhost:3000')).replace(/\/$/, '')

export const DEMO_EXPOSICION_LOCAL = import.meta.env.DEV
  && (API_BASE === 'http://localhost:3040'
    || (import.meta.env.VITE_EXPOSICION_LOCAL === 'true' && /^http:\/\/localhost:\d+$/.test(API_BASE)))
