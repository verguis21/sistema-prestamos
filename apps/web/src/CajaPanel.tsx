import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { API_BASE } from './api'

type Caja = {
  id: string; abiertaEn: string; cerradaEn: string | null; montoApertura: string; desembolsos: string
  efectivoRecibido: string; yapeRecibido: string; transferenciasRecibidas: string
  efectivoEsperado: string; efectivoContado: string | null; diferencia: string | null
}
type EstadoCaja = { abierta: Caja | null; ultimaCerrada: Caja | null }
const moneda = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' })
const fecha = new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Lima' })

export default function CajaPanel({ token, agencia }: { token: string; agencia: string }) {
  const [estado, setEstado] = useState<EstadoCaja | null>(null)
  const [importe, setImporte] = useState('')
  const [error, setError] = useState('')
  const [ocupado, setOcupado] = useState(true)

  const pedir = useCallback(async (ruta = '', cuerpo?: object) => {
    const respuesta = await fetch(`${API_BASE}/api/cajas${ruta}`, {
      method: cuerpo ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(cuerpo && { 'Content-Type': 'application/json' }) },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      cache: 'no-store',
    })
    const datos = await respuesta.json()
    if (!respuesta.ok) throw new Error(datos.message ?? 'No se pudo consultar tu caja.')
    return datos
  }, [token])

  async function actualizar() {
    setOcupado(true)
    setError('')
    try { setEstado(await pedir()) }
    catch (e) { setError(e instanceof Error ? e.message : 'No se pudo consultar tu caja.') }
    finally { setOcupado(false) }
  }

  useEffect(() => {
    let vigente = true
    void pedir().then(datos => { if (vigente) setEstado(datos) }).catch((e: unknown) => {
      if (vigente) setError(e instanceof Error ? e.message : 'No se pudo consultar tu caja.')
    }).finally(() => { if (vigente) setOcupado(false) })
    return () => { vigente = false }
  }, [pedir])

  async function guardar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault()
    if (!estado) return
    setOcupado(true)
    setError('')
    try {
      if (estado.abierta) await pedir(`/${estado.abierta.id}/cerrar`, { efectivoContado: importe })
      else await pedir('/abrir', { montoApertura: importe })
      setImporte('')
      setEstado(await pedir())
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar. Actualiza el estado de caja.') }
    finally { setOcupado(false) }
  }

  const caja = estado?.abierta ?? estado?.ultimaCerrada
  const cifras = caja && [
    ['Efectivo inicial', caja.montoApertura], ['Desembolsos de préstamos', caja.desembolsos],
    ['Cobros en efectivo', caja.efectivoRecibido], ['Cobros Yape registrados en caja', caja.yapeRecibido],
    ['Transferencias registradas', caja.transferenciasRecibidas], ['Efectivo esperado', caja.efectivoEsperado],
    ['Efectivo contado', caja.efectivoContado], ['Diferencia', caja.diferencia],
  ]

  return <section className="gerencia-view">
    <header className="gerencia-heading">
      <div><span className="eyebrow">{agencia}</span><h1>Mi caja</h1>
        <p className="muted">Abre tu caja para desembolsar préstamos y registrar cobros presenciales.</p></div>
      <button type="button" className="refresh-list" onClick={() => void actualizar()} disabled={ocupado}>Actualizar caja</button>
    </header>
    {error && <p role="alert" className="form-error">{error}</p>}
    {estado && <div className="gerencia-bottom-grid">
      <section className="gerencia-pending">
        <h2>{estado.abierta ? 'Caja abierta' : 'Caja cerrada'}</h2>
        <form className="pago-form" onSubmit={guardar}>
          <label htmlFor="caja-importe">{estado.abierta ? 'Efectivo contado (S/)' : 'Efectivo inicial (S/)'}</label>
          <input id="caja-importe" type="number" min="0" max="9999999999.99" step="0.01" required value={importe}
            onChange={evento => setImporte(evento.target.value)} disabled={ocupado} />
          <button type="submit" className="submit" disabled={ocupado}>{estado.abierta ? 'Cerrar caja' : 'Abrir caja'}</button>
        </form>
      </section>
      {caja && cifras && <section className="gerencia-pending">
        <h2>{caja.cerradaEn ? 'Último cierre' : 'Movimientos de la caja'}</h2>
        <p className="muted">Apertura {fecha.format(new Date(caja.abiertaEn))}{caja.cerradaEn && ` · cierre ${fecha.format(new Date(caja.cerradaEn))}`}</p>
        {cifras.map(([etiqueta, cifra]) => cifra !== null && <div key={etiqueta} className="finance-detail">
          <span>{etiqueta}</span><strong>{moneda.format(Number(cifra))}</strong>
        </div>)}
      </section>}
    </div>}
  </section>
}
