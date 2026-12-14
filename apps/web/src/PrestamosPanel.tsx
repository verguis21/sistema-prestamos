import { API_BASE, DEMO_EXPOSICION_LOCAL } from './api'
import { datosPrestamista, nombreComercial } from './marca'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { QRCodeSVG } from 'qrcode.react'

type Trabajador = { agencia: { nombre: string } }
type TipoDocumento = 'DNI' | 'RUC10' | 'RUC20'
type DocumentoOperacion = { tipoDocumento: TipoDocumento; numeroDocumento: string; empresaId?: string }
type Cliente = { id: string; nombres: string; apellidos: string; numeroDocumento: string; tipoDocumento: 'DNI' | 'RUC10'; documentoOperacion?: DocumentoOperacion; empresaOperacion?: { id: string; ruc: string; razonSocial: string } }
type Fila = { id?: string; saldoCuotaCentimos?: number; saldoCapitalCentimos?: number; saldoInteresCentimos?: number; numeroCuota: number; fechaVencimiento: string; capital: string; interes: string; montoCuota: string; saldoRestante: string; estado?: 'PENDIENTE' | 'PAGADA'; estadoVisible?: 'PENDIENTE' | 'VENCIDA' | 'PAGADA' }
type Cronograma = { cuotaFija: string; montoTotal: string; interesTotal: string; tasaPeriodoPorcentaje: number; avisoRedondeo: string | null; cuotas: Fila[] }
type Preview = { cronograma: Cronograma; documentoOperacion: DocumentoOperacion }
type EstadoPrestamoVisible = 'VIGENTE' | 'MOROSO' | 'EXTRAJUDICIAL' | 'LIQUIDADO'
type PrestamoLista = { color: string; proximoVencimiento: string | null; saldoCapitalCentimos: number; moraCentimos: number; estadoCalculado: EstadoPrestamoVisible; diasMora: number; cuotasVencidas: number; id: string; fechaPrestamo: string; monto: string; plazoMeses: number; cuotaFija: string; estado: string; tipoDocumentoOperacion: TipoDocumento | null; numeroDocumentoOperacion: string | null; cliente: { nombres: string; apellidos: string; numeroDocumento: string; tipoDocumento: TipoDocumento }; empresa?: { razonSocial: string; ruc: string } | null; agencia: { nombre: string } }
type Pago = { id:string; fechaPago:string; medio:string; referencia:string|null; monto:string; capital:string; interes:string; mora:string; capitalPendiente:string; moraPendiente:string; agencia:{nombre:string}; cuota:{numeroCuota:number}; trabajador:{nombres:string;apellidos:string} }
type CobroProntoPaga = { id: string; url: string | null; medio: 'TARJETA' | 'YAPE'; referencia: string | null; estado: 'PENDIENTE' | 'APLICADO' | 'RECHAZADO' | 'REVISION'; pagoId?: string }
type Detalle = { fechaCorte:string; saldoCapitalCentimos:number; moraCentimos:number; saldoTotalCentimos:number; pagos:Pago[]; estadoCalculado: EstadoPrestamoVisible; diasMora: number; cuotasVencidas: number; importeCuotasVencidasCentimos: number; id: string; tipoDocumentoOperacion: TipoDocumento | null; numeroDocumentoOperacion: string | null; monto: string; fechaPrestamo: string; plazoMeses: number; cuotaFija: string; interesTotal: string; montoTotal: string; tea: string; baseDias: number; diasPeriodo: number; cliente: Cliente; empresa?: { razonSocial: string; ruc: string } | null; agencia: { nombre: string }; cuotas: Fila[] }
type EstadoFiltro = 'INICIAL' | 'TODOS' | 'HOY' | 'SEMANA' | EstadoPrestamoVisible
type PaginaPrestamos = { fechaCorte:string; prestamos: PrestamoLista[]; total: number; pagina: number; porPagina: number; totalPaginas: number }

const BASE = API_BASE
type MedioPago = 'EFECTIVO' | 'YAPE' | 'TRANSFERENCIA' | 'TARJETA'
const opcionesPago = {
  EFECTIVO: { nombre: 'Efectivo', detalle: 'Recibido en caja', icono: 'S/' },
  YAPE: { nombre: 'Yape', detalle: 'Billetera digital', icono: 'Yape' },
  TRANSFERENCIA: { nombre: 'Transferencia', detalle: 'Operación bancaria', icono: '⇄' },
  TARJETA: { nombre: 'Tarjeta', detalle: 'Crédito o débito', icono: '' },
} satisfies Record<MedioPago, { nombre: string; detalle: string; icono: string }>

function MediosPago<T extends MedioPago>({ grupo, opciones, medio, cambiar, ocupado }: {
  grupo: string; opciones: readonly T[]; medio: T; cambiar: (medio: T) => void; ocupado: boolean
}) {
  return <fieldset className="medios-pago" disabled={ocupado}>
    <legend>Medio de pago</legend>
    <div className="medios-pago-opciones">
      {opciones.map(opcion => {
        const { nombre, detalle, icono } = opcionesPago[opcion]
        return <label key={opcion}>
          <input type="radio" name={grupo} value={opcion} checked={medio === opcion} onChange={() => cambiar(opcion)} />
          <span className="medio-pago-opcion">
            <span className={`medio-pago-icono medio-pago-${opcion.toLowerCase()}`} aria-hidden="true">{icono}</span>
            <span><strong>{nombre}</strong><small>{detalle}</small></span>
          </span>
        </label>
      })}
    </div>
  </fieldset>
}

const moneda = (v: string) => `S/ ${Number(v).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const fechaLocal = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
const FACTORES_RUC = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]
function generarRuc10(dni: string) {
  const base = `10${dni}`
  const suma = [...base].reduce((total, cifra, i) => total + Number(cifra) * FACTORES_RUC[i], 0)
  return `${base}${(11 - (suma % 11)) % 10}`
}
function documentosDisponibles(cliente: Cliente): DocumentoOperacion[] {
  const dni = cliente.tipoDocumento === 'DNI' ? cliente.numeroDocumento : cliente.numeroDocumento.slice(2, 10)
  return [
    { tipoDocumento: 'DNI', numeroDocumento: dni },
    { tipoDocumento: 'RUC10', numeroDocumento: generarRuc10(dni) },
    ...(cliente.empresaOperacion ? [{ tipoDocumento: 'RUC20' as const, numeroDocumento: cliente.empresaOperacion.ruc, empresaId: cliente.empresaOperacion.id }] : []),
  ]
}
function elegirDocumento(cliente: Cliente, consultado: string): DocumentoOperacion {
  return documentosDisponibles(cliente).find(d => d.numeroDocumento === consultado.trim())
    ?? { tipoDocumento: cliente.tipoDocumento, numeroDocumento: cliente.numeroDocumento }
}
const rotuloDocumento = (d: DocumentoOperacion) => `${d.tipoDocumento === 'RUC10' ? 'RUC 10' : d.tipoDocumento === 'RUC20' ? 'RUC 20' : 'DNI'} ${d.numeroDocumento}`
const documentoRegistrado = (prestamo: Detalle): DocumentoOperacion => prestamo.empresa
  ? { tipoDocumento: 'RUC20', numeroDocumento: prestamo.empresa.ruc }
  : {
    tipoDocumento: prestamo.tipoDocumentoOperacion ?? prestamo.cliente.tipoDocumento,
    numeroDocumento: prestamo.numeroDocumentoOperacion ?? prestamo.cliente.numeroDocumento,
  }
// El cliente conserva su documento principal, pero el resultado de búsqueda
// debe mostrar claramente el DNI/RUC que el asesor escribió para esta operación.
function rotuloHallazgo(cliente: Cliente, busqueda: string): string {
  const consultado = busqueda.trim()
  const documentos = documentosDisponibles(cliente)
  const encontrado = documentos.find(d => d.numeroDocumento === consultado)
  return encontrado ? `Encontrado con ${rotuloDocumento(encontrado)} · ficha principal: ${cliente.tipoDocumento === 'RUC10' ? 'RUC 10' : 'DNI'}`
    : `Ficha principal: ${cliente.tipoDocumento === 'RUC10' ? 'RUC 10' : 'DNI'} ${cliente.numeroDocumento}`
}
// Los estados de esta pantalla se derivan de las fechas y de pagos REGISTRADOS.
// No crea pagos ni aplica mora; es una lectura del cronograma actual.
function estadoVisible(cuota: Fila): 'Pagada' | 'Vencida' | 'Pendiente' {
  if (cuota.estadoVisible === 'PAGADA' || cuota.estado === 'PAGADA') return 'Pagada'
  if (cuota.estadoVisible === 'VENCIDA') return 'Vencida'
  if (cuota.estadoVisible === 'PENDIENTE') return 'Pendiente'
  return cuota.fechaVencimiento.slice(0, 10) < fechaLocal() ? 'Vencida' : 'Pendiente'
}

function MercadoPagoPrueba({ prestamoId, cuotaId, numeroCuota, saldo, peticion, mostrarComprobante }: {
  prestamoId: string; cuotaId: string; numeroCuota: number; saldo: number;
  peticion: <T>(url: string, opciones?: RequestInit) => Promise<T>;
  mostrarComprobante: (pagoId: string) => Promise<void>;
}) {
  type Estado = 'APROBADO' | 'PENDIENTE' | 'RECHAZADO'
  type Checkout = { url: string; comprobacion: string }
  const claveCheckout = `mercado-pago-prueba:${prestamoId}:${cuotaId}`
  const [monto, setMonto] = useState('1.00')
  const [checkout, setCheckout] = useState<Checkout | null>(() => {
    try {
      const guardado = JSON.parse(localStorage.getItem(claveCheckout) ?? 'null')
      if (typeof guardado?.comprobacion !== 'string' || typeof guardado?.url !== 'string') return null
      const url = new URL(guardado.url)
      return url.protocol === 'https:' && ['www.mercadopago.com.pe', 'www.mercadopago.com'].includes(url.host) ? guardado : null
    } catch { return null }
  })
  const [estado, setEstado] = useState<Estado | null>(null)
  const [operacion, setOperacion] = useState('')
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const maximo = Math.min(5, saldo)
  const ruta = `/api/prestamos/${prestamoId}/checkout-prueba`

  function recordarCheckout(datos: Checkout | null) {
    setCheckout(datos)
    try {
      if (datos) localStorage.setItem(claveCheckout, JSON.stringify(datos))
      else localStorage.removeItem(claveCheckout)
    } catch { /* La consulta sigue disponible en esta pantalla si el navegador bloquea el almacenamiento. */ }
  }

  async function generar(e: FormEvent) {
    e.preventDefault()
    if (ocupado || checkout) return
    setOcupado(true); setError('')
    try {
      recordarCheckout(await peticion<Checkout>(ruta, {
        method: 'POST', body: JSON.stringify({ cuotaId, monto }),
      }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo abrir Mercado Pago.')
    } finally { setOcupado(false) }
  }

  async function consultar() {
    if (!checkout || ocupado) return
    setOcupado(true); setError('')
    try {
      const respuesta = await peticion<{ estado: Estado; pagoId?: string }>(`${ruta}/estado`, {
        method: 'POST', body: JSON.stringify({ comprobacion: checkout.comprobacion }),
      })
      setEstado(respuesta.estado)
      if (respuesta.pagoId) await mostrarComprobante(respuesta.pagoId)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo consultar el pago de prueba.')
    } finally { setOcupado(false) }
  }

  async function recuperar() {
    if (ocupado || !/^\d{1,20}$/.test(operacion.trim())) return
    setOcupado(true); setError('')
    try {
      const resultado = await peticion<{ pagoId: string }>(`${ruta}/recuperar`, {
        method: 'POST', body: JSON.stringify({ cuotaId, operacion: operacion.trim() }),
      })
      await mostrarComprobante(resultado.pagoId)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo recuperar el pago de prueba.')
    } finally { setOcupado(false) }
  }

  return <form className="pago-form" aria-labelledby="mercado-pago-prueba-title" onSubmit={generar}>
    <h3 id="mercado-pago-prueba-title">Mercado Pago · prueba de la cuota {numeroCuota}</h3>
    <p className="muted">Paga con el comprador de prueba y vuelve a consultar el estado para registrar el pago.</p>
    {maximo < 1 && !checkout && <p>El saldo disponible es menor a S/ 1.</p>}
    {maximo >= 1 && !checkout && <>
      <label htmlFor="mercado-pago-importe">Importe de prueba (S/)</label>
      <input id="mercado-pago-importe" type="number" min="1" max={maximo} step="0.01"
        value={monto} onChange={e => setMonto(e.target.value)} disabled={ocupado} required />
      <div className="pago-acciones">
        <button type="submit" className="refresh-list" disabled={ocupado}>Generar checkout de prueba</button>
      </div>
    </>}
    {checkout && <div className="pago-acciones">
      <a className="submit pago-enlace" href={checkout.url} target="_blank" rel="noopener noreferrer">Abrir Mercado Pago ↗</a>
      <button type="button" className="refresh-list" disabled={ocupado} onClick={() => void consultar()}>Consultar estado</button>
      <button type="button" className="refresh-list" disabled={ocupado}
        onClick={() => { recordarCheckout(null); setEstado(null); setError('') }}>Nueva prueba</button>
    </div>}
    {estado && <p role="status">Pago de prueba {estado.toLowerCase()}.</p>}
    <details>
      <summary>Recuperar pago de prueba anterior</summary>
      <p className="muted">Abre la cuota que pagaste e ingresa el número de operación que aparece en Mercado Pago.</p>
      <div className="pago-acciones">
        <label htmlFor="mercado-pago-operacion">Número de operación</label>
        <input id="mercado-pago-operacion" value={operacion} onChange={e => setOperacion(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void recuperar() } }}
          inputMode="numeric" maxLength={20} disabled={ocupado} />
        <button type="button" className="refresh-list" disabled={ocupado || !/^\d{1,20}$/.test(operacion.trim())}
          onClick={() => void recuperar()}>Registrar en esta cuota</button>
      </div>
    </details>
    {error && <p className="form-error" role="alert">{error}</p>}
  </form>
}

type ModoMercadoPago = 'prueba' | 'produccion' | 'preferences' | null
type OrdenMercadoPago = {
  id: string
  cancelable: boolean
  estado: 'PENDIENTE' | 'APLICADO' | 'RECHAZADO' | 'REVISION'
  monto: string
  medio: 'TARJETA' | 'YAPE'
  url: string | null
  motivo?: string | null
  pagoId?: string
}

function MercadoPagoOrders({ prestamoId, cuotaId, numeroCuota, saldo, modo, inicial, peticion, mostrarComprobante }: {
  prestamoId: string; cuotaId: string; numeroCuota: number; saldo: number; modo: 'prueba' | 'produccion';
  inicial: OrdenMercadoPago | null;
  peticion: <T>(url: string, opciones?: RequestInit) => Promise<T>;
  mostrarComprobante: (pagoId: string) => Promise<void>;
}) {
  const [monto, setMonto] = useState('')
  const [medio, setMedio] = useState<'TARJETA' | 'YAPE'>('TARJETA')
  const [orden, setOrden] = useState(inicial)
  const [ocupado, setOcupado] = useState(false)
  const [error, setError] = useState('')
  const [aviso, setAviso] = useState('')
  const [mostrarEnlace, setMostrarEnlace] = useState(false)
  const consultarAlRegresar = useRef(false)
  const alta = `/api/prestamos/${prestamoId}/mercado-pago/ordenes`
  const consulta = `/api/prestamos/${prestamoId}/cuotas/${cuotaId}/mercado-pago`
  const motivos: Record<string, string> = {
    high_risk: 'Mercado Pago rechazó el intento por seguridad. Revisa el motivo en su panel antes de intentar otro cobro.',
    max_attempts_exceeded: 'Mercado Pago detuvo los reintentos. Consulta el detalle en su panel antes de volver a intentar.',
    rejected_by_issuer: 'El emisor rechazó el pago. Consulta el motivo antes de iniciar otro intento.',
    required_call_for_authorize: 'El banco requiere autorizar el pago. El titular debe verificar la operación con su banco.',
    card_disabled: 'El emisor informó que la tarjeta está deshabilitada. El titular puede revisar si admite compras por internet.',
    insufficient_amount: 'El emisor informó que el saldo o la línea de la tarjeta no alcanza para el pago.',
    invalid_installments: 'Mercado Pago rechazó el número de cuotas elegido para la tarjeta.',
    amount_limit_exceeded: 'El importe quedó fuera del límite del medio elegido.',
    saldo_no_disponible: 'La cuota cambió después de iniciar el cobro. Revisa el saldo y el pago en Mercado Pago.',
    solicitud_rechazada: 'Mercado Pago no pudo generar este enlace. Revisa los datos antes de preparar otro cobro.',
    expired: 'El enlace venció. Puedes elegir el medio y generar uno nuevo.',
    canceled: 'Mercado Pago cerró el enlace anterior.',
  }

  async function enviar(e: FormEvent) {
    e.preventDefault()
    if (ocupado) return
    setOcupado(true); setError(''); setAviso(''); setMostrarEnlace(false)
    try {
      setOrden(await peticion<OrdenMercadoPago>(alta, {
        method: 'POST', body: JSON.stringify({ cuotaId, monto: orden?.monto ?? monto, medio: orden?.medio ?? medio }),
      }))
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo abrir Mercado Pago.') }
    finally { setOcupado(false) }
  }

  async function consultar() {
    if (ocupado) return
    setOcupado(true); setError(''); setAviso('')
    try {
      const actual = await peticion<OrdenMercadoPago | null>(consulta)
      setOrden(actual)
      if (!actual) setAviso('Esta cuota todavía no tiene una orden en Mercado Pago.')
      if (actual?.pagoId) await mostrarComprobante(actual.pagoId)
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo consultar Mercado Pago.') }
    finally { setOcupado(false) }
  }

  async function cerrarEnlace() {
    if (ocupado || !orden?.cancelable) return
    setOcupado(true); setError(''); setAviso('')
    try {
      const actual = await peticion<OrdenMercadoPago>(`${consulta}/cancelar`, {
        method: 'POST', body: JSON.stringify({ ordenId: orden.id }),
      })
      setOrden(actual)
      if (actual.estado === 'RECHAZADO') {
        consultarAlRegresar.current = false
        setMostrarEnlace(false)
        setMonto(actual.monto)
        setMedio(actual.medio)
        setOrden(null)
        setAviso('Mercado Pago cerró el enlace anterior. Elige el medio para generar otro.')
      }
      if (actual.pagoId) await mostrarComprobante(actual.pagoId)
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo cerrar el enlace.') }
    finally { setOcupado(false) }
  }

  async function copiarEnlaceCliente() {
    if (orden?.estado !== 'PENDIENTE' || !orden.url) return
    try {
      await navigator.clipboard.writeText(orden.url)
      setMostrarEnlace(false)
      setAviso('Enlace copiado. Envíalo al cliente para que lo abra desde su propio celular.')
    } catch {
      setMostrarEnlace(true)
      setAviso('Selecciona y copia el enlace para enviárselo al cliente.')
    }
  }

  useEffect(() => {
    function revisarAlVolver() {
      if (!consultarAlRegresar.current || document.visibilityState !== 'visible' || ocupado) return
      consultarAlRegresar.current = false
      void consultar()
    }
    window.addEventListener('focus', revisarAlVolver)
    document.addEventListener('visibilitychange', revisarAlVolver)
    return () => {
      window.removeEventListener('focus', revisarAlVolver)
      document.removeEventListener('visibilitychange', revisarAlVolver)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consulta, ocupado])

  async function verificarImporte() {
    setOcupado(true); setError(''); setAviso('')
    try {
      type Disponibilidad = { admiteImporte: boolean; minimo: number | null; metodos?: string[] }
      const resultado = await peticion<Record<typeof medio, Disponibilidad>>(
        `/api/prestamos/mercado-pago/consultar-importe?monto=${encodeURIComponent(monto)}`,
      )
      const datos = resultado[medio]
      const nombreMedio = medio === 'YAPE' ? 'Yape' : 'Tarjeta'
      const minimo = datos.minimo == null ? '' : ` Mínimo informado: ${moneda(String(datos.minimo))}.`
      const visa = medio === 'TARJETA'
        ? [datos.metodos?.includes('visa') && 'Visa crédito', datos.metodos?.includes('debvisa') && 'Visa débito'].filter(Boolean)
        : []
      setAviso(`${nombreMedio}: ${datos.admiteImporte ? 'importe admitido por Mercado Pago.' : 'Mercado Pago no confirmó este importe.'}${minimo}${visa.length ? ` Disponible: ${visa.join(' y ')}.` : ''}`)
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo consultar el importe.') }
    finally { setOcupado(false) }
  }

  return <form className="pago-form" aria-labelledby="mercado-orden-titulo" onSubmit={enviar}>
    <h3 id="mercado-orden-titulo">Mercado Pago · cuota {numeroCuota}</h3>
    {modo === 'prueba' && <p className="muted">Pago de prueba en el entorno académico.</p>}
    {modo === 'produccion' && !orden && <p className="muted">El cliente completa el pago en Mercado Pago. La cuota se actualiza cuando se confirma la operación.</p>}
    {!orden && <>
      <label htmlFor="mercado-orden-importe">Importe (S/)</label>
      <input id="mercado-orden-importe" type="number" min="0.01" max={saldo} step="0.01"
        value={monto} onChange={e => { setMonto(e.target.value); setAviso('') }} required disabled={ocupado} />
      <MediosPago grupo="mercado-orden-medio" opciones={['TARJETA', 'YAPE']} medio={medio}
        ocupado={ocupado} cambiar={opcion => { setMedio(opcion); setAviso('') }} />
    </>}
    {orden && <p role="status">
      <strong>{orden.medio === 'YAPE' ? 'Enlace para Yape' : 'Enlace para tarjeta'}</strong> · {moneda(orden.monto)} · {{
        PENDIENTE: 'Pendiente', APLICADO: 'Pago registrado',
        RECHAZADO: orden.motivo === 'expired' ? 'Vencido' : orden.motivo === 'canceled' ? 'Cancelado' : 'Rechazado',
        REVISION: 'Pago en revisión',
      }[orden.estado]}
    </p>}
    {orden?.estado === 'PENDIENTE' && orden.cancelable &&
      <p className="muted">Si el cliente quiere usar otro medio, cierra este enlace aquí y genera uno nuevo.</p>}
    {orden?.motivo && motivos[orden.motivo] && <p>{motivos[orden.motivo]}</p>}
    {modo === 'produccion' && (orden?.medio ?? medio) === 'YAPE' && (!orden || orden.estado === 'PENDIENTE') &&
      <p className="pago-guia-yape">El cliente puede abrir el enlace desde su celular como invitado. Si Mercado Pago pide un correo, usa el del comprador. Para autorizar en Yape, usa el celular registrado en Yape y el código generado en la app. <a href="https://www.yape.com.pe/preguntas-frecuentes/compras-por-internet/como-apruebo-una-compra-por-internet-con-yape" target="_blank" rel="noopener noreferrer">Cómo aprobar la compra ↗</a></p>}
    {modo === 'produccion' && orden?.medio === 'YAPE' && orden.estado === 'PENDIENTE' && orden.url &&
      <details className="pago-qr">
        <summary>Mostrar QR para pagar con Yape</summary>
        <p>Escanea con la cámara del celular para abrir este cobro en Mercado Pago por {moneda(orden.monto)}.</p>
        <QRCodeSVG value={orden.url} size={220} marginSize={4} role="img" title="Enlace de cobro de Mercado Pago para Yape" />
      </details>}
    {aviso && <p role="status">{aviso}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="pago-acciones">
      {(!orden || (orden.estado === 'PENDIENTE' && !orden.url)) &&
        <button type="submit" className="refresh-list" disabled={ocupado}>{orden ? 'Recuperar enlace de la orden' : medio === 'YAPE' ? 'Generar enlace para Yape' : 'Generar enlace para tarjeta'}</button>}
      {!orden && <button type="button" className="refresh-list" disabled={ocupado || Number(monto) <= 0 || Number(monto) > saldo} onClick={() => void verificarImporte()}>Verificar importe</button>}
      {orden?.estado === 'PENDIENTE' && orden.url && <a className="submit pago-enlace" href={orden.url} target="_blank" rel="noopener noreferrer"
        onClick={() => { consultarAlRegresar.current = true }}>{orden.medio === 'YAPE' ? 'Continuar con Yape ↗' : 'Continuar con tarjeta ↗'}</a>}
      {orden?.estado === 'PENDIENTE' && orden.url &&
        <button type="button" className="refresh-list" disabled={ocupado} onClick={() => void copiarEnlaceCliente()}>Copiar enlace para el cliente</button>}
      <button type="button" className="refresh-list" disabled={ocupado} onClick={() => void consultar()}>
        {orden?.estado === 'APLICADO' ? 'Ver comprobante' : 'Consultar estado'}
      </button>
      {orden?.estado === 'PENDIENTE' && orden.cancelable &&
        <button type="button" className="refresh-list" disabled={ocupado} onClick={() => void cerrarEnlace()}>Cerrar enlace y cambiar medio</button>}
      {orden?.estado === 'RECHAZADO' && !['high_risk', 'max_attempts_exceeded', 'rejected_by_issuer', 'required_call_for_authorize', 'card_disabled'].includes(orden.motivo ?? '') &&
        <button type="button" className="refresh-list" disabled={ocupado} onClick={() => { setMonto(orden.monto); setMedio(orden.medio); setOrden(null); setError('') }}>Elegir medio y generar enlace nuevo</button>}
      {orden?.estado === 'APLICADO' && saldo > 0 &&
        <button type="button" className="refresh-list" disabled={ocupado} onClick={() => { setOrden(null); setError('') }}>Preparar otro pago</button>}
    </div>
    {mostrarEnlace && orden?.estado === 'PENDIENTE' && orden.url && <>
      <label htmlFor="mercado-orden-enlace">Enlace para el cliente</label>
      <input id="mercado-orden-enlace" readOnly value={orden.url} onFocus={e => e.currentTarget.select()} />
    </>}
  </form>
}


export default function PrestamosPanel({ token, trabajador, clienteInicial = null, iniciarNuevo = false }: {
  token: string; trabajador: Trabajador; clienteInicial?: Cliente | null; iniciarNuevo?: boolean
}) {
  const [textoCliente, setTextoCliente] = useState(clienteInicial ? `${clienteInicial.apellidos}, ${clienteInicial.nombres} · ${rotuloDocumento(clienteInicial.documentoOperacion ?? elegirDocumento(clienteInicial, clienteInicial.numeroDocumento))}` : '')
  const [coincidencias, setCoincidencias] = useState<Cliente[]>([])
  const [clienteSeleccionado, setClienteSeleccionado] = useState<Cliente | null>(clienteInicial)
  const [clienteId, setClienteId] = useState(clienteInicial?.id ?? '')
  const [documentoOperacion, setDocumentoOperacion] = useState<DocumentoOperacion | null>(clienteInicial ? (clienteInicial.documentoOperacion ?? elegirDocumento(clienteInicial, clienteInicial.numeroDocumento)) : null)
  const [elegibilidad, setElegibilidad] = useState<{ consulta: string; motivo: string | null; error?: string } | null>(null)
  const [revisarElegibilidad, setRevisarElegibilidad] = useState(0)
  const consultaElegibilidad = clienteId && documentoOperacion ? new URLSearchParams({
    clienteId,
    tipoDocumentoOperacion: documentoOperacion.tipoDocumento,
    numeroDocumentoOperacion: documentoOperacion.numeroDocumento,
    ...(documentoOperacion.empresaId ? { empresaId: documentoOperacion.empresaId } : {}),
  }).toString() : ''
  const resultadoElegibilidad = elegibilidad?.consulta === consultaElegibilidad ? elegibilidad : null
  const puedeSolicitar = Boolean(resultadoElegibilidad && !resultadoElegibilidad.motivo && !resultadoElegibilidad.error)
  const [buscandoCliente, setBuscandoCliente] = useState(false)
  const [errorCliente, setErrorCliente] = useState('')
  const [prestamos, setPrestamos] = useState<PrestamoLista[]>([])
  const [monto, setMonto] = useState('1000')
  const [plazoMeses, setPlazoMeses] = useState(12)
  const [hoy,setHoy] = useState(fechaLocal)
  const [fechaPrestamo, setFechaPrestamo] = useState(fechaLocal)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [detalle, setDetalle] = useState<Detalle | null>(null)
  const [modalAbierto, setModalAbierto] = useState(false)
  const [contratoAbierto, setContratoAbierto] = useState(false)
  const [error, setError] = useState('')
  const [errorLista, setErrorLista] = useState('')
  const [mensaje, setMensaje] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [cargandoLista, setCargandoLista] = useState(false)
  const [textoBusqueda, setTextoBusqueda] = useState('')
  const [filtroEstado, setFiltroEstado] = useState<EstadoFiltro>('INICIAL')
  const [busquedaAplicada, setBusquedaAplicada] = useState('')
  const [estadoAplicado, setEstadoAplicado] = useState<EstadoFiltro>('INICIAL')
  const [filtroAgencia,setFiltroAgencia] = useState<'AUTO'|'PROPIA'|'TODAS'>('AUTO')
  const [agenciaAplicada,setAgenciaAplicada] = useState<'AUTO'|'PROPIA'|'TODAS'>('AUTO')
  const [mostrarNuevo,setMostrarNuevo] = useState(iniciarNuevo || Boolean(clienteInicial))
  const [cuotaPago,setCuotaPago] = useState<Fila|null>(null)
  const [canalCobro, setCanalCobro] = useState<'manual' | 'enLinea'>('manual')
  const [montoPago,setMontoPago] = useState('')
  const [medioPago,setMedioPago] = useState<'EFECTIVO'|'YAPE'|'TRANSFERENCIA'>('EFECTIVO')
  const [referencia,setReferencia] = useState('')
  const [errorPago,setErrorPago] = useState('')
  const [montoCheckout, setMontoCheckout] = useState('')
  const [errorCheckout, setErrorCheckout] = useState('')
  const [checkout, setCheckout] = useState<CobroProntoPaga | null>(null)
  const [ambienteCheckout, setAmbienteCheckout] = useState<'sandbox' | 'produccion' | null>(null)
  const [modoMercadoPago, setModoMercadoPago] = useState<ModoMercadoPago>(null)
  const [ordenMercadoPago, setOrdenMercadoPago] = useState<OrdenMercadoPago | null>(null)
  const [medioCheckout, setMedioCheckout] = useState<'TARJETA' | 'YAPE'>('TARJETA')
  const [correoCheckout, setCorreoCheckout] = useState('')
  const [celularCheckout, setCelularCheckout] = useState('')
  const disponibleMercadoPrueba = modoMercadoPago === 'preferences' || (DEMO_EXPOSICION_LOCAL && !modoMercadoPago && !ambienteCheckout)
  const disponibleEnLinea = Boolean(modoMercadoPago || ambienteCheckout || disponibleMercadoPrueba)
  const saldoCheckout = ((cuotaPago?.saldoCuotaCentimos ?? 0) + (detalle?.moraCentimos ?? 0)) / 100
  const limiteCheckout = ambienteCheckout === 'sandbox' ? 5 : medioCheckout === 'YAPE' ? 2000 : saldoCheckout
  const maximoCheckout = Math.min(limiteCheckout, saldoCheckout)
  const [recibo,setRecibo] = useState<Pago|null>(null)
  const clavePago = useRef('')
  const [pagina, setPagina] = useState(1)
  const [total, setTotal] = useState(0)
  const [totalPaginas, setTotalPaginas] = useState(1)
  const [recargar, setRecargar] = useState(0)
  const [avisoPago, setAvisoPago] = useState('')
  const previewRef = useRef<HTMLElement | null>(null)
  const tituloNuevoRef = useRef<HTMLHeadingElement | null>(null)
  const cerrarRef = useRef<HTMLButtonElement | null>(null)
  const encabezadoPagoRef = useRef<HTMLHeadingElement | null>(null)
  const scrollAnteriorRef = useRef(0)

  useEffect(() => {
    if (cuotaPago?.id) encabezadoPagoRef.current?.focus()
  }, [cuotaPago?.id])

  async function peticion<T>(url: string, options: RequestInit = {}): Promise<T> {
    const limiteMs = options.method === 'POST' ? 30000 : 15000
    const reloj = AbortSignal.timeout(limiteMs)
    const signal = options.signal ? AbortSignal.any([options.signal, reloj]) : reloj
    let respuesta: Response
    try {
      respuesta = await fetch(`${BASE}${url}`, {
        ...options,
        signal,
        headers: { Authorization: `Bearer ${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        cache: 'no-store',
      })
    } catch (e) {
      if (reloj.aborted) throw new Error('La operación tardó demasiado. Comprueba tu conexión con el servidor.')
      throw e
    }
    let data: T & { message?: string }
    try { data = await respuesta.json() }
    catch { throw new Error('El servidor respondió con datos que no se pudieron interpretar.') }
    if (!respuesta.ok) throw new Error(data.message ?? 'No fue posible completar la operación.')
    return data
  }

  useEffect(() => {
    if (!consultaElegibilidad) { setElegibilidad(null); return }
    const abort = new AbortController()
    setElegibilidad(null)
    peticion<{ motivo: string | null }>(`/api/prestamos/elegibilidad?${consultaElegibilidad}`, { signal: abort.signal })
      .then(({ motivo }) => {
        if (!abort.signal.aborted) setElegibilidad({ consulta: consultaElegibilidad, motivo })
      })
      .catch(e => {
        if (!abort.signal.aborted) setElegibilidad({ consulta: consultaElegibilidad, motivo: null,
          error: e instanceof Error ? e.message : 'No se pudo verificar la cartera del solicitante.' })
      })
    return () => abort.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, consultaElegibilidad, revisarElegibilidad])

  useEffect(() => {
    const busqueda = textoCliente.trim()
    if (clienteSeleccionado || busqueda.length < 2) {
      setCoincidencias([])
      setBuscandoCliente(false)
      return
    }
    const abort = new AbortController()
    const timer = window.setTimeout(async () => {
      setBuscandoCliente(true)
      setErrorCliente('')
      try {
        const datos = await peticion<{ clientes: Cliente[] }>(
          `/api/clientes/buscar?q=${encodeURIComponent(busqueda)}`,
          { signal: abort.signal },
        )
        if (!abort.signal.aborted) setCoincidencias(datos.clientes)
      } catch (e) {
        if (!abort.signal.aborted) {
          setCoincidencias([])
          setErrorCliente(e instanceof Error ? e.message : 'No se pudo buscar el cliente.')
        }
      } finally {
        if (!abort.signal.aborted) setBuscandoCliente(false)
      }
    }, 350)
    return () => { window.clearTimeout(timer); abort.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, textoCliente, clienteSeleccionado])

  function escribirBusquedaCliente(texto: string) {
    setTextoCliente(texto)
    setClienteId('')
    setClienteSeleccionado(null)
    setDocumentoOperacion(null)
    setCoincidencias([])
    setErrorCliente('')
    invalidar()
  }

  function seleccionarCliente(cliente: Cliente) {
    setClienteId(cliente.id)
    setClienteSeleccionado(cliente)
    const seleccionado = elegirDocumento(cliente, textoCliente)
    setDocumentoOperacion(seleccionado)
    setTextoCliente(`${cliente.apellidos}, ${cliente.nombres} · ${rotuloDocumento(seleccionado)}`)
    setCoincidencias([])
    setErrorCliente('')
    invalidar()
  }

  useEffect(() => {
    if (mostrarNuevo) return
    let cancelado = false
    async function cargarPrestamos() {
      setCargandoLista(true); setErrorLista('')
      try {
        const params = new URLSearchParams({ pagina: String(pagina), buscar: busquedaAplicada, estado: estadoAplicado, agencia: agenciaAplicada })
        const resultado = await peticion<PaginaPrestamos>(`/api/prestamos?${params.toString()}`)
        if (cancelado) return
        setHoy(resultado.fechaCorte)
        setPrestamos(resultado.prestamos)
        setTotal(resultado.total)
        setTotalPaginas(resultado.totalPaginas)
      } catch (e) {
        if (!cancelado) setErrorLista(e instanceof Error ? e.message : 'No se pudo cargar la lista.')
      } finally {
        if (!cancelado) setCargandoLista(false)
      }
    }
    void cargarPrestamos()
    return () => { cancelado = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, pagina, busquedaAplicada, estadoAplicado, agenciaAplicada, recargar, mostrarNuevo])

  useEffect(() => {
    if (mostrarNuevo) tituloNuevoRef.current?.focus()
  }, [mostrarNuevo])

  useEffect(() => {
    if (preview) previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [preview])

  // El cronograma ocupa una vista dentro del módulo, no una ventana modal.
  // Se desplaza la página principal y se conserva la posición al volver.
  useEffect(() => {
    if (!modalAbierto) return
    window.scrollTo(0, 0)
    cerrarRef.current?.focus({ preventScroll: true })
    function cerrarConEscape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      if (contratoAbierto) setContratoAbierto(false)
      else setModalAbierto(false)
    }
    window.addEventListener('keydown', cerrarConEscape)
    return () => window.removeEventListener('keydown', cerrarConEscape)
  }, [modalAbierto, contratoAbierto])

  function mostrarCronograma(prestamo: Detalle, abrirContrato = false) {
    scrollAnteriorRef.current = window.scrollY
    setDetalle(prestamo)
    setContratoAbierto(abrirContrato)
    setCuotaPago(null); setRecibo(null); setErrorPago('')
    setModalAbierto(true)
  }

  function volverAPrestamos() {
    setModalAbierto(false); setCuotaPago(null); setRecibo(null)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => window.scrollTo(0, scrollAnteriorRef.current))
    })
  }

  function invalidar() { setPreview(null); setError(''); setMensaje('') }
  const formulario = { clienteId, monto: monto.trim(), plazoMeses, fechaPrestamo, tipoDocumentoOperacion: documentoOperacion?.tipoDocumento, numeroDocumentoOperacion: documentoOperacion?.numeroDocumento, ...(documentoOperacion?.empresaId ? { empresaId: documentoOperacion.empresaId } : {}) }

  async function simular(e: FormEvent) {
    e.preventDefault()
    if (!puedeSolicitar || ocupado) return
    setOcupado(true); setError(''); setMensaje(''); setPreview(null)
    try {
      const resultado = await peticion<Preview>('/api/prestamos/simular', { method: 'POST', body: JSON.stringify(formulario) })
      setPreview(resultado)
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo calcular el cronograma.') }
    finally { setOcupado(false) }
  }

  async function confirmar() {
    if (!preview || ocupado || !window.confirm('¿Confirmas el registro del préstamo y de todas sus cuotas?')) return
    setOcupado(true); setError(''); setMensaje('')
    let guardado: { id: string; prestamo?: Detalle }
    try {
      guardado = await peticion<{ id: string; prestamo?: Detalle }>('/api/prestamos', { method: 'POST', body: JSON.stringify(formulario) })
    } catch (e) {
      // Si la red falla al guardar, el servidor podría haber recibido el POST.
      // Nunca hacer un reintento automático que podría duplicar el préstamo.
      const texto = e instanceof Error ? e.message : 'No fue posible confirmar el registro.'
      setError(texto.includes('tardó demasiado') || e instanceof TypeError
        ? 'No se pudo confirmar si el préstamo quedó guardado. Actualiza el listado y revisa los préstamos de este cliente ANTES de intentar registrarlo otra vez.'
        : texto)
      setRecargar(n => n + 1)
      setOcupado(false)
      return
    }

    // El POST sí confirmó el registro: limpiar el formulario INMEDIATAMENTE.
    // No supeditar el éxito del guardado a que una segunda consulta abra el cronograma.
    setClienteId('')
    setClienteSeleccionado(null)
    setDocumentoOperacion(null)
    setTextoCliente('')
    setCoincidencias([])
    setErrorCliente('')
    setMonto('')
    setPlazoMeses(12)
    setFechaPrestamo(hoy)
    setPreview(null)
    setMostrarNuevo(false)
    setMensaje('Préstamo guardado correctamente. El formulario quedó listo para una nueva atención.')
    setPagina(1); setBusquedaAplicada(''); setEstadoAplicado('INICIAL')
    setTextoBusqueda(''); setFiltroEstado('INICIAL'); setFiltroAgencia('AUTO'); setAgenciaAplicada('AUTO'); setRecargar(n => n + 1)

    try {
      const prestamo = guardado.prestamo ?? (await peticion<{ prestamo: Detalle }>(`/api/prestamos/${guardado.id}`)).prestamo
      mostrarCronograma(prestamo, true)
    } catch {
      // El préstamo YA está guardado: no mostrar un error falso de guardado.
      setMensaje('Préstamo guardado. No se pudo abrir el cronograma automáticamente; búscalo en el listado con «Ver cronograma».')
    } finally {
      setOcupado(false)
    }
  }

  async function verDetalle(id: string) {
    setErrorLista(''); setAvisoPago(''); setOcupado(true)
    try {
      const resultado = await peticion<{ prestamo: Detalle }>(`/api/prestamos/${id}`)
      mostrarCronograma(resultado.prestamo)
    } catch (e) { setErrorLista(e instanceof Error ? e.message : 'No se pudo abrir el cronograma.') }
    finally { setOcupado(false) }
  }

  function buscarPrestamos(e: FormEvent) {
    e.preventDefault()
    setPagina(1)
    setBusquedaAplicada(textoBusqueda.trim())
    setEstadoAplicado(filtroEstado)
    setAgenciaAplicada(filtroAgencia)
    setRecargar(n => n + 1)
  }

  async function abrirPago(c: Fila) {
    if (!detalle || !c.id) return
    const saldo = c.saldoCuotaCentimos || detalle?.moraCentimos || 0
    setCuotaPago(c); setMontoPago((saldo / 100).toFixed(2)); setMedioPago('EFECTIVO')
    setCanalCobro('manual')
    setReferencia(''); setErrorPago(''); clavePago.current = crypto.randomUUID()
    setMontoCheckout((c.saldoCuotaCentimos ?? 0) + (detalle?.moraCentimos ?? 0) >= 100 ? '1.00' : '')
    setErrorCheckout(''); setCheckout(null)
    setMedioCheckout('TARJETA'); setCorreoCheckout(''); setCelularCheckout('')
    setAmbienteCheckout(null)
    setModoMercadoPago(null)
    setOrdenMercadoPago(null)
    setOcupado(true)
    try {
      const { modo } = await peticion<{ modo: ModoMercadoPago }>('/api/prestamos/mercado-pago/configuracion')
      if (modo === 'prueba' || modo === 'produccion') {
        const orden = await peticion<OrdenMercadoPago | null>(`/api/prestamos/${detalle.id}/cuotas/${c.id}/mercado-pago`)
        setOrdenMercadoPago(orden)
        if (orden?.estado === 'PENDIENTE' || orden?.estado === 'REVISION') setCanalCobro('enLinea')
      }
      setModoMercadoPago(modo)
      if (modo) return
      const { ambiente } = await peticion<{ ambiente: typeof ambienteCheckout }>('/api/prestamos/prontopaga/configuracion')
      setAmbienteCheckout(ambiente)
      if (ambiente) await consultarCheckout(detalle.id, c.id)
    } catch (e) {
      setErrorCheckout(e instanceof Error ? e.message : 'No se pudo consultar la pasarela de pago.')
    } finally { setOcupado(false) }
  }

  async function prepararCheckout(e: FormEvent) {
    e.preventDefault()
    if (!detalle || !cuotaPago?.id || ocupado) return
    setOcupado(true); setErrorCheckout('')
    try {
      const datos = await peticion<CobroProntoPaga>(`/api/prestamos/${detalle.id}/prontopaga`, {
        method: 'POST', body: JSON.stringify({ cuotaId: cuotaPago.id, monto: montoCheckout, medio: medioCheckout,
          correo: correoCheckout.trim(), celular: celularCheckout.trim() }),
      })
      setCheckout(datos)
    } catch (e) {
      setErrorCheckout(e instanceof Error ? e.message : 'No se pudo abrir ProntoPaga.')
      await consultarCheckout(detalle.id, cuotaPago.id).catch(() => undefined)
    } finally { setOcupado(false) }
  }

  async function consultarCheckout(prestamoId: string, cuotaId: string, abrirRecibo = false) {
    const { cobro } = await peticion<{ cobro: CobroProntoPaga | null }>(
      `/api/prestamos/${prestamoId}/cuotas/${cuotaId}/prontopaga`,
    )
    setCheckout(cobro)
    if (!cobro?.pagoId) return
    const { prestamo } = await peticion<{ prestamo: Detalle }>(`/api/prestamos/${prestamoId}`)
    setDetalle(prestamo)
    setCuotaPago(prestamo.cuotas.find(c => c.id === cuotaId) ?? null)
    setRecargar(n => n + 1)
    if (abrirRecibo) setRecibo(prestamo.pagos.find(p => p.id === cobro.pagoId) ?? null)
  }

  async function verificarCheckout() {
    if (!detalle || !cuotaPago?.id || ocupado) return
    setOcupado(true); setErrorCheckout('')
    try {
      await consultarCheckout(detalle.id, cuotaPago.id, true)
    } catch (e) {
      setErrorCheckout(e instanceof Error ? e.message : 'No se pudo consultar ProntoPaga.')
    } finally { setOcupado(false) }
  }

  async function mostrarComprobanteMercadoPago(pagoId: string) {
    if (!detalle) return
    const { prestamo } = await peticion<{ prestamo: Detalle }>(`/api/prestamos/${detalle.id}`)
    setDetalle(prestamo)
    setCuotaPago(null)
    setRecibo(prestamo.pagos.find(pago => pago.id === pagoId) ?? null)
    setRecargar(n => n + 1)
  }
  async function registrarPago(e: FormEvent) {
    e.preventDefault()
    if (!detalle || !cuotaPago?.id || ocupado) return
    setOcupado(true); setErrorPago('')
    try {
      const {pago} = await peticion<{pago:{id:string}}>(`/api/prestamos/${detalle.id}/pagos`, {
        method:'POST', body:JSON.stringify({cuotaId:cuotaPago.id,claveOperacion:clavePago.current,monto:montoPago,medio:medioPago,referencia})
      })
      setCuotaPago(null)
      setRecargar(n => n + 1)
      try {
        const nuevo = await peticion<{prestamo:Detalle}>(`/api/prestamos/${detalle.id}`)
        setDetalle(nuevo.prestamo)
        setRecibo(nuevo.prestamo.pagos.find(p => p.id === pago.id) ?? null)
      } catch {
        volverAPrestamos()
        setAvisoPago('Pago registrado. Vuelve a abrir el cronograma para consultar el comprobante en el historial.')
      }
    } catch(e) {
      setErrorPago((e instanceof Error?e.message:'No se pudo confirmar el pago.')+' Si se perdió la conexión, reintenta sin cambiar los datos para evitar duplicados.')
    } finally { setOcupado(false) }
  }

  const inicio = total ? (pagina - 1) * 10 + 1 : 0
  const fin = Math.min(pagina * 10, total)

  if (modalAbierto && detalle && contratoAbierto) {
    const persona = `${detalle.cliente.nombres} ${detalle.cliente.apellidos}`
    const documento = rotuloDocumento(documentoRegistrado(detalle))
    const documentoPersonal = rotuloDocumento({ tipoDocumento: detalle.cliente.tipoDocumento, numeroDocumento: detalle.cliente.numeroDocumento })
    const prestatario = detalle.empresa?.razonSocial ?? persona
    const documentoPrestatario = detalle.empresa ? `RUC ${detalle.empresa.ruc}` : documento
    const fechaContrato = detalle.fechaPrestamo.slice(0, 10)
    const tea = Number(detalle.tea).toLocaleString('es-PE', { style: 'percent', maximumFractionDigits: 4 })
    return <div className="clientes-view prestamos-view prestamos-detail-view">
      <article className="schedule-page contrato-page" aria-labelledby="contrato-title">
        <div className="schedule-page-toolbar no-print">
          <button type="button" className="schedule-back" ref={cerrarRef} onClick={() => setContratoAbierto(false)}>← Volver al cronograma</button>
          <button type="button" className="schedule-print" onClick={() => window.print()}>Imprimir contrato / guardar PDF</button>
        </div>
        <header className="schedule-page-heading">
          <div>
            <span className="eyebrow">{nombreComercial} · Modelo académico</span>
            <h1 id="contrato-title">Contrato de mutuo dinerario</h1>
            <p>N.º {detalle.id}</p>
          </div>
        </header>
        <section aria-labelledby="contrato-partes">
          <h2 id="contrato-partes">Primera. Identificación de las partes</h2>
          <dl className="recibo-datos">
            <dt>Prestamista</dt><dd>{datosPrestamista.razonSocial || nombreComercial}</dd>
            <dt>RUC del prestamista</dt><dd>{datosPrestamista.ruc}</dd>
            <dt>Encargado del prestamista</dt><dd>{datosPrestamista.encargado} · DNI {datosPrestamista.dniEncargado}</dd>
            <dt>Domicilio del prestamista</dt><dd>{datosPrestamista.domicilio || '____________________'}</dd>
            <dt>Prestatario</dt><dd>{prestatario} · {documentoPrestatario}</dd>
            <dt>{detalle.empresa ? 'Solicitante y representante registrado' : 'Solicitante'}</dt><dd>{persona} · {documentoPersonal}</dd>
            <dt>Domicilio del prestatario</dt><dd>____________________</dd>
          </dl>
        </section>
        <section aria-labelledby="contrato-condiciones">
          <h2 id="contrato-condiciones">Segunda. Capital y condiciones del préstamo</h2>
          <p>El prestamista se obliga a entregar a {prestatario} el capital indicado en este documento. El prestatario se obliga a devolverlo en soles y a pagar los intereses pactados conforme al cronograma adjunto.</p>
          <dl className="recibo-datos">
          <dt>Sucursal de origen</dt><dd>{detalle.agencia.nombre}</dd>
          <dt>Fecha del préstamo</dt><dd>{fechaContrato}</dd>
          <dt>Capital en soles</dt><dd>{moneda(detalle.monto)}</dd>
          <dt>Interés compensatorio</dt><dd>TEA fija del {tea}</dd>
          <dt>Intereses programados</dt><dd>{moneda(detalle.interesTotal)}</dd>
          <dt>Plazo</dt><dd>{detalle.plazoMeses} cuotas con vencimientos cada {detalle.diasPeriodo} días</dd>
          <dt>Total programado</dt><dd>{moneda(detalle.montoTotal)}</dd>
          </dl>
        </section>
        <section>
          <h2>Tercera. Pago de las cuotas</h2>
          <p>Las partes adjuntan el cronograma como anexo. Cada pago queda identificado con su cuota, fecha, importe y medio de pago. Un pago parcial se aplica al capital, luego al interés y finalmente a la mora según las reglas del sistema.</p>
          <h2>Cuarta. Mora para la demostración</h2>
          <p>La mora académica es del 1 % diario sobre el capital pendiente desde el día siguiente al vencimiento. Si se amortiza capital durante el atraso, se conserva la mora acumulada y se suspende el devengo hasta el siguiente vencimiento. Si no quedan vencimientos programados, se aplica el siguiente ciclo de 30 días.</p>
          <h2>Quinta. Conformidad y firmas</h2>
          <p>Las partes dejan constancia de las condiciones descritas y del cronograma adjunto. Lugar de firma ____________________. Fecha {fechaContrato}.</p>
        </section>
        <div className="contrato-firmas">
          <p>Firma del prestamista<br />{datosPrestamista.razonSocial || nombreComercial}<br />{datosPrestamista.encargado}<br />DNI {datosPrestamista.dniEncargado}</p>
          <p>{detalle.empresa ? 'Firma del representante' : 'Firma del prestatario'}<br />{persona}</p>
        </div>
        <section aria-labelledby="contrato-cuotas">
          <h2 id="contrato-cuotas">Anexo de cuotas pactadas</h2>
          <div className="schedule-scroll schedule-page-table" role="region" aria-label="Cuotas pactadas" tabIndex={0}>
            <table className="schedule-table">
              <thead><tr><th>N.º</th><th>Vencimiento</th><th>Capital</th><th>Interés</th><th>Cuota</th></tr></thead>
              <tbody>{detalle.cuotas.map(cuota => <tr key={cuota.numeroCuota}>
                <td>{cuota.numeroCuota}</td><td>{cuota.fechaVencimiento.slice(0, 10)}</td>
                <td>{moneda(cuota.capital)}</td><td>{moneda(cuota.interes)}</td><td>{moneda(cuota.montoCuota)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
      </article>
    </div>
  }

  // Detalle del cronograma como pantalla completa. No bloqueamos body ni
  // creamos una segunda barra de desplazamiento para decenas de cuotas.
  if (modalAbierto && detalle && recibo) {
    const doc = documentoRegistrado(detalle)
    const factura = doc.tipoDocumento !== 'DNI'
    const nombre = detalle.empresa?.razonSocial ?? `${detalle.cliente.nombres} ${detalle.cliente.apellidos}`
    const conceptos = [
      { etiqueta: 'Capital amortizado', monto: recibo.capital },
      { etiqueta: 'Interés pagado', monto: recibo.interes },
      { etiqueta: 'Mora pagada', monto: recibo.mora },
    ]
    return <div className="clientes-view prestamos-view prestamos-detail-view"><article className={`schedule-page recibo-page ${factura ? 'recibo-factura' : 'recibo-boleta'}`}>
      <div className="schedule-page-toolbar no-print">
        <button className="schedule-back" onClick={()=>setRecibo(null)}>← Volver al cronograma</button>
        <button className="schedule-print" onClick={()=>window.print()}>Imprimir / guardar PDF</button>
      </div>
      <header className="schedule-page-heading">
        <div><span className="eyebrow">{nombreComercial} · Constancia interna</span>
          <h1>{factura ? 'Factura · formato académico' : 'Boleta · formato académico'}</h1>
          <p>Referencia de pago {recibo.id}</p>
        </div>
      </header>
      <p className="recibo-nota">Constancia de la cuota pagada, sin validez tributaria.</p>
      {factura ? <section className="recibo-receptor" aria-label="Datos del receptor">
        <dl className="recibo-datos">
          <dt>Emisor</dt><dd>{datosPrestamista.razonSocial || nombreComercial}</dd>
          {datosPrestamista.ruc && <><dt>RUC del emisor</dt><dd>{datosPrestamista.ruc}</dd></>}
          {datosPrestamista.domicilio && <><dt>Domicilio del emisor</dt><dd>{datosPrestamista.domicilio}</dd></>}
          <dt>{detalle.empresa ? 'Razón social' : 'Titular del RUC'}</dt><dd>{nombre}</dd>
          <dt>RUC del receptor</dt><dd>{doc.numeroDocumento}</dd>
          {detalle.empresa && <><dt>Representante registrado</dt><dd>{detalle.cliente.nombres} {detalle.cliente.apellidos}</dd></>}
        </dl>
      </section> : <dl className="recibo-datos recibo-receptor">
        <dt>Cliente</dt><dd>{nombre}</dd>
        <dt>DNI</dt><dd>{doc.numeroDocumento}</dd>
      </dl>}
      <dl className="recibo-datos">
        <dt>Préstamo / cuota</dt><dd>{detalle.id} / {recibo.cuota.numeroCuota}</dd>
        <dt>Sucursal de origen</dt><dd>{detalle.agencia.nombre}</dd>
        <dt>Sucursal receptora</dt><dd>{recibo.agencia.nombre}</dd>
        <dt>Asesor</dt><dd>{recibo.trabajador.nombres} {recibo.trabajador.apellidos}</dd>
        <dt>Fecha</dt><dd>{recibo.fechaPago.slice(0,10)}</dd>
        <dt>Medio</dt><dd>{recibo.medio} {recibo.referencia ?? ''}</dd>
        <dt>Capital restante</dt><dd>{moneda(recibo.capitalPendiente)}</dd>
        <dt>Mora restante</dt><dd>{moneda(recibo.moraPendiente)}</dd>
      </dl>
      {factura ? <table className="schedule-table recibo-conceptos" aria-label="Detalle de la cuota pagada">
        <thead><tr><th scope="col">Concepto</th><th scope="col">Importe</th></tr></thead>
        <tbody>{conceptos.map(c => <tr key={c.etiqueta}><th scope="row">{c.etiqueta}</th><td>{moneda(c.monto)}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">Total recibido</th><td><strong>{moneda(recibo.monto)}</strong></td></tr></tfoot>
      </table> : <dl className="recibo-datos recibo-conceptos">
        {conceptos.map(c => <div key={c.etiqueta}><dt>{c.etiqueta}</dt><dd>{moneda(c.monto)}</dd></div>)}
        <div className="recibo-total"><dt>Total recibido</dt><dd><strong>{moneda(recibo.monto)}</strong></dd></div>
      </dl>}
    </article></div>
  }
  if (modalAbierto && detalle) {
    return <div className="clientes-view prestamos-view prestamos-detail-view">
      <article className="schedule-page" aria-label="Cronograma registrado">
        <div className="schedule-page-toolbar no-print">
          <button type="button" className="schedule-back" ref={cerrarRef} onClick={volverAPrestamos}>
            <span aria-hidden="true">←</span> Volver a préstamos
          </button>
          <div className="pago-acciones">
            <button type="button" className="schedule-back" onClick={() => window.print()}>Imprimir cronograma</button>
            <button type="button" className="schedule-print" onClick={() => setContratoAbierto(true)}>Ver contrato</button>
          </div>
        </div>
        <header className="schedule-page-heading">
          <div>
            <span className="eyebrow">PRÉSTAMO REGISTRADO · {detalle.agencia.nombre}</span>
            <h1 id="schedule-title">Cronograma de pagos</h1>
            <p className="schedule-page-person">
              {detalle.empresa ? `${detalle.empresa.razonSocial} · Representante: ` : ''}
              {detalle.cliente.apellidos}, {detalle.cliente.nombres}
            </p>
            <p className="muted schedule-page-documento">
              {rotuloDocumento(documentoRegistrado(detalle))}
            </p>
          </div>
          <div className="schedule-page-status">
            <span className={`cuota-estado estado-${detalle.estadoCalculado.toLowerCase()}`}>
              {({MOROSO:'Moroso',VIGENTE:'Vigente',EXTRAJUDICIAL:'Judicial',LIQUIDADO:'Pagado'} as const)[detalle.estadoCalculado]}
            </span>
            <span>{detalle.cuotasVencidas} cuotas vencidas · Corte {detalle.fechaCorte}</span>
          </div>
        </header>
        <div className="schedule-summary schedule-page-summary">
          <div><small>Capital</small><strong>{moneda(detalle.monto)}</strong></div>
          <div><small>Plazo</small><strong>{detalle.plazoMeses} cuotas</strong></div>
          <div><small>Intereses programados</small><strong>{moneda(detalle.interesTotal)}</strong></div>
          <div><small>Capital pendiente</small><strong>{moneda(String(detalle.saldoCapitalCentimos/100))}</strong></div>
          <div><small>Mora académica pendiente</small><strong>{moneda(String(detalle.moraCentimos/100))}</strong></div>
          <div><small>Deuda total pendiente</small><strong>{moneda(String(detalle.saldoTotalCentimos/100))}</strong></div>
        </div>
        <section className="schedule-page-content" aria-labelledby="schedule-rows-title">
          <div className="schedule-page-table-heading">
            <div>
              <h2 id="schedule-rows-title">Detalle de cuotas</h2>
              <p className="muted">{detalle.cuotas.length} cuotas · vencimientos cada 30 días</p>
            </div>
            <span className="schedule-page-hint no-print">Desliza hacia abajo para ver las demás cuotas</span>
          </div>
          <div className="schedule-scroll schedule-page-table" role="region" aria-label="Tabla de cuotas" tabIndex={0}>
            <table className="schedule-table">
              <thead><tr><th>N.º</th><th>Vencimiento</th><th>Capital</th><th>Interés</th><th>Cuota</th><th>Saldo cuota</th><th>Estado</th><th className="no-print">Acción</th></tr></thead>
              <tbody>{detalle.cuotas.map(f => <tr key={f.numeroCuota}>
                <td>{f.numeroCuota}</td><td>{f.fechaVencimiento.slice(0, 10)}</td>
                <td>{moneda(f.capital)}</td><td>{moneda(f.interes)}</td>
                <td><strong>{moneda(f.montoCuota)}</strong></td><td>{moneda(String((f.saldoCuotaCentimos??0)/100))}</td>
                <td><span className={`cuota-estado estado-${estadoVisible(f).toLowerCase()} ${f.estado==='PAGADA'?'cartera-negro':''}`}>{estadoVisible(f)}</span></td>
                <td className="no-print">{((f.saldoCuotaCentimos??0)>0||detalle.moraCentimos>0)&&<button type="button" className="refresh-list" onClick={()=>abrirPago(f)} disabled={ocupado}>Pagar</button>}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </section>
        <p className="schedule-note schedule-page-note">Sistema francés. La mora académica del 1 % diario sobre el capital pendiente se suspende tras amortizar hasta el siguiente vencimiento.</p>
        {cuotaPago && <section className="client-card panel-cobro no-print" aria-labelledby="titulo-cobro">
          <header className="panel-cobro-encabezado">
            <div>
              <h2 id="titulo-cobro" tabIndex={-1} ref={encabezadoPagoRef}>Pagar cuota {cuotaPago.numeroCuota}</h2>
              <p className="muted">Vence el {cuotaPago.fechaVencimiento.slice(0, 10)}</p>
            </div>
            <dl className="panel-cobro-saldos">
              <div><dt>Saldo de cuota</dt><dd>{moneda(String((cuotaPago.saldoCuotaCentimos ?? 0) / 100))}</dd></div>
              <div><dt>Mora del préstamo</dt><dd>{moneda(String(detalle.moraCentimos / 100))}</dd></div>
            </dl>
          </header>
          {disponibleEnLinea && <div className="panel-cobro-canales" role="group" aria-label="Canal de pago">
            <button className="refresh-list" type="button" aria-pressed={canalCobro === 'manual'} onClick={() => setCanalCobro('manual')}>Registro manual</button>
            <button className="refresh-list" type="button" aria-pressed={canalCobro === 'enLinea'} onClick={() => setCanalCobro('enLinea')}>Pago en línea</button>
          </div>}
          <div hidden={canalCobro !== 'manual'}>
          <form className="pago-form" aria-label="Registro manual de pago" onSubmit={registrarPago}>
          <label htmlFor="pago-monto">Importe (S/)</label>
          <input id="pago-monto" type="number" min="0.01" step="0.01" max={((cuotaPago.saldoCuotaCentimos??0)+detalle.moraCentimos)/100} value={montoPago} onChange={e=>{setMontoPago(e.target.value);clavePago.current=crypto.randomUUID()}} required disabled={ocupado}/>
          <MediosPago grupo="pago-medio" opciones={['EFECTIVO', 'YAPE', 'TRANSFERENCIA']} medio={medioPago}
            ocupado={ocupado} cambiar={opcion => { setMedioPago(opcion); clavePago.current = crypto.randomUUID() }} />
          {medioPago!=='EFECTIVO'&&<><label htmlFor="pago-ref">Número de operación</label><input id="pago-ref" value={referencia} maxLength={100} onChange={e=>{setReferencia(e.target.value);clavePago.current=crypto.randomUUID()}} required disabled={ocupado}/></>}
          {medioPago === 'TRANSFERENCIA' && <p className="muted">Confirma el abono en la cuenta receptora antes de registrar el número de operación bancaria.</p>}
          <p className="muted">Se aplica primero al capital de la cuota, luego al interés y finalmente a la mora. Sucursal receptora: {trabajador.agencia.nombre}.</p>
          {errorPago&&<p className="form-error" role="alert">{errorPago}</p>}
          <div className="pago-acciones"><button className="submit" disabled={ocupado} type="submit">Registrar pago recibido</button></div>
          </form>
          </div>
          <div hidden={canalCobro !== 'enLinea'}>
        {cuotaPago?.id && (modoMercadoPago === 'prueba' || modoMercadoPago === 'produccion') &&
          <MercadoPagoOrders key={cuotaPago.id} prestamoId={detalle.id} cuotaId={cuotaPago.id}
            numeroCuota={cuotaPago.numeroCuota} saldo={saldoCheckout} modo={modoMercadoPago} inicial={ordenMercadoPago} peticion={peticion}
            mostrarComprobante={mostrarComprobanteMercadoPago} />}
        {cuotaPago?.id && disponibleMercadoPrueba &&
          <MercadoPagoPrueba key={cuotaPago.id} prestamoId={detalle.id} cuotaId={cuotaPago.id}
            numeroCuota={cuotaPago.numeroCuota} saldo={saldoCheckout} peticion={peticion}
            mostrarComprobante={mostrarComprobanteMercadoPago} />}
        {cuotaPago && ambienteCheckout && <form className="pago-form" aria-labelledby="prontopaga-title" onSubmit={prepararCheckout}>
          <h2 id="prontopaga-title">ProntoPaga · cuota {cuotaPago.numeroCuota}</h2>
          {ambienteCheckout === 'sandbox' && <p className="muted">Modo de prueba. Usa datos ficticios. El pago se registrará en la cartera de exposición.</p>}
          {ambienteCheckout && !checkout && maximoCheckout < 1 && <p>El saldo disponible es menor al mínimo de S/ 1 de ProntoPaga.</p>}
          {ambienteCheckout && !checkout && maximoCheckout >= 1 && <>
            <label htmlFor="checkout-monto">Importe (S/)</label>
            <input id="checkout-monto" type="number" min="1" max={maximoCheckout} step="0.01"
              value={montoCheckout} onChange={e => setMontoCheckout(e.target.value)} disabled={ocupado} required />
            <MediosPago grupo="checkout-medio" opciones={['TARJETA', 'YAPE']} medio={medioCheckout}
              ocupado={ocupado} cambiar={setMedioCheckout} />
            <label htmlFor="checkout-correo">Correo del cliente</label>
            <input id="checkout-correo" type="email" value={correoCheckout} onChange={e => setCorreoCheckout(e.target.value)} disabled={ocupado} required />
            <label htmlFor="checkout-celular">Celular del cliente</label>
            <input id="checkout-celular" inputMode="tel" pattern="9[0-9]{8}" value={celularCheckout} onChange={e => setCelularCheckout(e.target.value)} disabled={ocupado} required />
            <div className="pago-acciones"><button type="submit" className="refresh-list" disabled={ocupado}>{medioCheckout === 'YAPE' ? 'Solicitar pago por Yape' : 'Generar enlace de pago'}</button></div>
          </>}
          {errorCheckout && <p className="form-error" role="alert">{errorCheckout}</p>}
          {checkout && <>
            <p role="status">{{
              PENDIENTE: 'Pendiente de confirmación de ProntoPaga.',
              APLICADO: 'Pago aplicado a la cuota.',
              RECHAZADO: 'El pago fue rechazado, cancelado o venció.',
              REVISION: 'ProntoPaga confirmó el cobro. Revisa el saldo y la operación en el portal antes de volver a cobrar.',
            }[checkout.estado]}</p>
            {checkout.estado === 'PENDIENTE' && checkout.medio === 'YAPE' && checkout.referencia && !checkout.url &&
              <p>El cliente debe abrir Yape y aprobar la solicitud en «Aprobar compras».</p>}
            {checkout.estado === 'REVISION' && <p>Referencia de ProntoPaga {checkout.referencia}</p>}
            <div className="pago-acciones">
              {checkout.url && <a href={checkout.url} target="_blank" rel="noopener noreferrer">Abrir ProntoPaga (nueva pestaña)</a>}
              {checkout.estado === 'PENDIENTE' && <button type="button" className="refresh-list" disabled={ocupado} onClick={() => void verificarCheckout()}>Consultar estado</button>}
              {checkout.pagoId && <button type="button" className="refresh-list" disabled={ocupado} onClick={() => void verificarCheckout()}>Ver comprobante</button>}
              {maximoCheckout >= 1 && (checkout.estado === 'RECHAZADO' || checkout.estado === 'APLICADO') &&
                <button type="button" className="refresh-list" disabled={ocupado} onClick={() => { setCheckout(null); setErrorCheckout('') }}>Nuevo cobro</button>}
            </div>
          </>}
        </form>}
          </div>
        {cuotaPago && !modoMercadoPago && !ambienteCheckout && errorCheckout && <p className="form-error" role="alert">{errorCheckout}</p>}
          <div className="panel-cobro-pie"><button className="refresh-list" disabled={ocupado} type="button" onClick={() => setCuotaPago(null)}>Cerrar cobro</button></div>
        </section>}
        <section className="client-card no-print"><h2>Historial de pagos</h2>
          {detalle.pagos.length===0?<p className="muted">No hay comprobantes registrados.</p>:detalle.pagos.map(p=><div key={p.id} className="client-row"><div><strong>{moneda(p.monto)} · {p.medio}</strong><small>{p.fechaPago.slice(0,10)} · Cuota {p.cuota.numeroCuota} · {p.agencia.nombre}</small></div><button className="refresh-list" onClick={()=>setRecibo(p)}>Ver comprobante</button></div>)}
        </section>
        <div className="schedule-page-bottom no-print">
          <button type="button" className="schedule-back" onClick={volverAPrestamos}>← Volver a préstamos</button>
        </div>
      </article>
    </div>
  }

  return <div className={`clientes-view prestamos-view ${mostrarNuevo ? 'prestamo-nuevo-view' : 'prestamos-cartera-view'}`}>
    {!mostrarNuevo ? <>
      <header className="prestamos-cabecera">
        <div><span className="eyebrow">{trabajador.agencia.nombre}</span><h1>Préstamos</h1></div>
        <button type="button" className="submit" onClick={() => setMostrarNuevo(true)}>Nuevo préstamo <span aria-hidden="true">＋</span></button>
      </header>
      {mensaje && <div className="success-notice" role="status">{mensaje}</div>}
      <section className="client-card loan-list-card">
        <div className="client-card-header"><div><h2>Préstamos registrados</h2><p className="muted">Cartera del mes y morosos de tu sucursal · corte {hoy}. Busca clientes de otras agencias.</p></div><button type="button" className="refresh-list" onClick={() => setRecargar(n => n + 1)} disabled={cargandoLista}>Actualizar</button></div>
        <form className="loan-search-form" onSubmit={buscarPrestamos}>
          <label htmlFor="buscarPrestamo">Buscar préstamo</label>
          <input id="buscarPrestamo" type="search" maxLength={100} placeholder="Nombre, apellido o DNI/RUC" value={textoBusqueda} onChange={e => setTextoBusqueda(e.target.value)} />
          <label htmlFor="estadoPrestamo">Estado</label>
          <select id="estadoPrestamo" value={filtroEstado} onChange={e => setFiltroEstado(e.target.value as EstadoFiltro)}>
            <option value="INICIAL">Cartera del mes + morosos</option><option value="TODOS">Todos</option><option value="VIGENTE">Vigentes</option><option value="HOY">Vencen hoy</option><option value="SEMANA">Vencen esta semana</option><option value="MOROSO">Morosos</option><option value="EXTRAJUDICIAL">Judiciales</option><option value="LIQUIDADO">Pagados</option>
          </select>
          <label htmlFor="filtroAgencia">Sucursal</label><select id="filtroAgencia" value={filtroAgencia} onChange={e=>setFiltroAgencia(e.target.value as typeof filtroAgencia)}><option value="AUTO">Automática (búsqueda global)</option><option value="PROPIA">Mi sucursal</option><option value="TODAS">Todas las sucursales</option></select>
          <button type="submit" className="refresh-list" disabled={cargandoLista}>Buscar</button>
          <button type="button" className="refresh-list" onClick={()=>{setTextoBusqueda('');setFiltroEstado('INICIAL');setFiltroAgencia('AUTO');setBusquedaAplicada('');setEstadoAplicado('INICIAL');setAgenciaAplicada('AUTO');setPagina(1);setRecargar(n=>n+1)}}>Restablecer</button>
        </form>
        {avisoPago && <div className="success-notice" role="status">{avisoPago}</div>}
        {errorLista && <div className="form-error notice" role="alert">{errorLista}</div>}
        {cargandoLista ? <p className="muted">Cargando préstamos...</p> : prestamos.length ?
          <div className="client-list cartera-lista">{prestamos.map(p => <div key={p.id} className={`client-row loan-row cartera-${p.color}`}>
            <div className="cartera-cliente"><strong>{p.empresa?.razonSocial ?? `${p.cliente.apellidos}, ${p.cliente.nombres}`}</strong><small>{p.tipoDocumentoOperacion ?? p.cliente.tipoDocumento} {p.numeroDocumentoOperacion ?? p.cliente.numeroDocumento} · {p.agencia.nombre}</small></div>
            <div className="cartera-estado"><span className={`cuota-estado estado-${p.estadoCalculado.toLowerCase()}`}>{({VIGENTE:p.color==='amarillo'?'Vence hoy':p.color==='verde'?'Vence esta semana':'Al día',MOROSO:'Moroso',EXTRAJUDICIAL:'Judicial',LIQUIDADO:'Pagado'} as const)[p.estadoCalculado]}</span>{p.proximoVencimiento && <small>{p.proximoVencimiento}</small>}</div>
            <div className="cartera-saldo"><small>Capital pendiente</small><strong>{moneda(String(p.saldoCapitalCentimos/100))}</strong>{p.moraCentimos > 0 && <small>Mora {moneda(String(p.moraCentimos/100))}</small>}</div>
            <button type="button" className="refresh-list" disabled={ocupado} onClick={() => void verDetalle(p.id)}>Ver cronograma / pagos</button>
          </div>)}</div> : <p className="empty-list">No se encontraron préstamos con esos filtros.</p>}
        <div className="loan-pagination" aria-label="Paginación de préstamos">
          <span>Mostrando {inicio}–{fin} de {total} préstamos</span>
          <div>
            <button className="refresh-list" disabled={cargandoLista || pagina === 1} type="button" onClick={() => setPagina(p => p - 1)}>Anterior</button>
            <span aria-live="polite">Página {pagina} de {totalPaginas}</span>
            <button className="refresh-list" disabled={cargandoLista || pagina >= totalPaginas} type="button" onClick={() => setPagina(p => p + 1)}>Siguiente</button>
          </div>
        </div>
      </section>
    </> : <>
      <header className="prestamos-cabecera">
        <div><button type="button" className="schedule-back" disabled={ocupado} onClick={() => setMostrarNuevo(false)}>← Volver a préstamos</button>
          <h1 ref={tituloNuevoRef} tabIndex={-1}>Nuevo préstamo</h1>
        </div>
      </header>
      <section className="client-card prestamo-solicitud" aria-label="Solicitud de préstamo">
        <form className="document-form" onSubmit={simular}>
          <div className="loan-client-search">
            {!clienteSeleccionado && <>
            <label htmlFor="loanClienteBusqueda">Cliente registrado</label>
            <input
              id="loanClienteBusqueda"
              type="search"
              value={textoCliente}
              onChange={e => escribirBusquedaCliente(e.target.value)}
              placeholder="DNI, RUC 10 o RUC 20"
              autoComplete="off"
              maxLength={80}
              aria-describedby="loanClienteAyuda"
            />
            <p id="loanClienteAyuda" className="loan-client-hint">Documento completo: búsqueda global. Nombre: clientes de tu agencia.</p>
            </>}
            {buscandoCliente && !clienteSeleccionado && <p className="loan-client-feedback" role="status">Buscando en la base de datos...</p>}
            {errorCliente && <p className="form-error notice" role="alert">{errorCliente}</p>}
            {!clienteSeleccionado && textoCliente.trim().length >= 2 && !buscandoCliente && !errorCliente && coincidencias.length === 0 &&
              <p className="loan-client-feedback" role="status">Sin coincidencias. Si es nuevo, regístralo primero en Clientes.</p>}
            {!clienteSeleccionado && coincidencias.length > 0 && <div className="loan-client-results" aria-label="Clientes encontrados">
              {coincidencias.map(c => <button className="loan-client-option" type="button" key={c.id} onClick={() => seleccionarCliente(c)}>
                <strong>{c.empresaOperacion?.razonSocial ?? `${c.apellidos}, ${c.nombres}`}</strong>
                <small>{rotuloHallazgo(c, textoCliente)}</small>
              </button>)}
            </div>}
            {clienteSeleccionado && <div className="loan-client-selected" role="status">
              <span><strong>{documentoOperacion?.tipoDocumento === 'RUC20' ? clienteSeleccionado.empresaOperacion?.razonSocial : 'Cliente seleccionado'}</strong><small>{clienteSeleccionado.apellidos}, {clienteSeleccionado.nombres}</small></span>
              <button type="button" className="refresh-list" onClick={() => escribirBusquedaCliente('')}>Cambiar</button>
            </div>}
            {clienteSeleccionado && documentoOperacion && <>
              <label htmlFor="loanDocumentoOperacion">Documento utilizado para este préstamo</label>
              <select id="loanDocumentoOperacion" value={`${documentoOperacion.tipoDocumento}|${documentoOperacion.numeroDocumento}`}
                onChange={e => {
                  const doc = documentosDisponibles(clienteSeleccionado).find(d => `${d.tipoDocumento}|${d.numeroDocumento}` === e.target.value)
                  if (doc) { setDocumentoOperacion(doc); invalidar() }
                }}>
                {documentosDisponibles(clienteSeleccionado).map(d => <option key={d.tipoDocumento} value={`${d.tipoDocumento}|${d.numeroDocumento}`}>{rotuloDocumento(d)}</option>)}
              </select>
              {clienteSeleccionado.empresaOperacion && <p className="empresa-context">Empresa: <strong>{clienteSeleccionado.empresaOperacion.razonSocial}</strong> · RUC {clienteSeleccionado.empresaOperacion.ruc}</p>}
              {!resultadoElegibilidad && <p className="loan-client-feedback" role="status">Verificando el estado de la cartera...</p>}
              {resultadoElegibilidad?.motivo && <p className="form-error notice" role="alert">{resultadoElegibilidad.motivo} No puede registrar un nuevo préstamo.</p>}
              {resultadoElegibilidad?.error && <div className="form-error notice" role="alert">
                {resultadoElegibilidad.error} <button className="refresh-list" type="button" onClick={() => { setElegibilidad(null); setRevisarElegibilidad(n => n + 1) }}>Volver a verificar</button>
              </div>}
            </>}
          </div>
          <div className="prestamo-condiciones">
          <div><label htmlFor="loanMonto">Capital solicitado (S/)</label>
          <input id="loanMonto" type="number" min="0.01" step="0.01" value={monto} onChange={e => { setMonto(e.target.value); invalidar() }} disabled={!puedeSolicitar} required />
          </div><div><label htmlFor="loanPlazo">Plazo (meses)</label>
          <input id="loanPlazo" type="number" min="1" step="1" value={plazoMeses} onChange={e => { setPlazoMeses(Number(e.target.value)); invalidar() }} disabled={!puedeSolicitar} required />
          </div><div><label htmlFor="loanFecha">Fecha de préstamo</label>
          <input id="loanFecha" type="date" value={fechaPrestamo} onChange={e => { setFechaPrestamo(e.target.value); invalidar() }} disabled={!puedeSolicitar} required />
          </div></div>
          <button className="submit" type="submit" disabled={ocupado || !puedeSolicitar}>{ocupado ? 'Procesando...' : 'Calcular cronograma'} <span aria-hidden="true">→</span></button>
        </form>
        {preview && <div className="person-result">
          <span className="status-pill">Vista previa — no registrada</span>
          <div className="loan-metrics">
            <div><small>Capital solicitado</small><strong>{moneda(monto)}</strong></div>
            <div><small>Cuota periódica base</small><strong>{moneda(preview.cronograma.cuotaFija)}</strong></div>
            <div><small>Total a pagar</small><strong>{moneda(preview.cronograma.montoTotal)}</strong></div>
          </div>
          <p className="muted">Préstamo solicitado con {rotuloDocumento(preview.documentoOperacion)}. Intereses totales: {moneda(preview.cronograma.interesTotal)}.</p>
          {preview.cronograma.avisoRedondeo && <p className="identity-warning">{preview.cronograma.avisoRedondeo}</p>}
          <button type="button" className="submit" onClick={() => void confirmar()} disabled={ocupado}>Confirmar y guardar préstamo ✓</button>
        </div>}
        {error && <div className="form-error notice" role="alert">{error}</div>}
        {mensaje && <div className="success-notice" role="status">{mensaje}</div>}
      </section>

    {preview && <section ref={previewRef} className="client-card schedule-section" aria-label="Vista previa del cronograma">
      <div className="client-card-header"><div><h2>Vista previa del cronograma</h2><p className="muted">No se almacenará hasta confirmar el préstamo.</p></div></div>
      <div className="schedule-scroll"><table className="schedule-table"><thead><tr><th>N.º</th><th>Vencimiento</th><th>Capital</th><th>Interés</th><th>Cuota</th><th>Saldo</th><th>Estado</th></tr></thead><tbody>{preview.cronograma.cuotas.map(f => <tr key={f.numeroCuota}><td>{f.numeroCuota}</td><td>{f.fechaVencimiento.slice(0, 10)}</td><td>{moneda(f.capital)}</td><td>{moneda(f.interes)}</td><td><strong>{moneda(f.montoCuota)}</strong></td><td>{moneda(f.saldoRestante)}</td><td><span className={`cuota-estado estado-${estadoVisible(f).toLowerCase()}`}>{estadoVisible(f)}</span></td></tr>)}</tbody></table></div>
    </section>}
    </>}
  </div>
}
