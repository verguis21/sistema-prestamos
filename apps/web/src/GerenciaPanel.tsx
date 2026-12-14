import { API_BASE } from './api'
import { useEffect, useState } from 'react'

type Estado = { VIGENTE: number; MOROSO: number; EXTRAJUDICIAL: number; LIQUIDADO: number }
type ClienteEstado = { VIGENTE: number; MOROSO: number; EXTRAJUDICIAL: number; SIN_DEUDA: number; SIN_PRESTAMOS: number }
type Sucursal = { id: string; nombre: string; clientes: number; clientesPorEstado: ClienteEstado; capitalOtorgado: string; capitalPendiente: string; pagosRecibidos: string }
type Resumen = {
  fechaCorte: string
  clientesUnicos: number
  prestamosRegistrados: number
  capitalOtorgadoHistorico: string
  capitalPendienteProgramado: string
  interesesPendientesProgramados: string
  importeCuotasVencidas: string
  capitalEnCuotasVencidas: string
  capitalPrestamosMorosos: string
  capitalPrestamosExtrajudiciales: string
  cuotasVencidas: number
  prestamosPorEstado: Estado
  clientesPorEstado: ClienteEstado
  pagosRecibidos: string
  capitalRecuperado:string
  interesesCobrados:string
  moraCobrada:string
  moraPorCobrar:string
  pagosPorAgencia:{agencia:string;monto:string}[]
  sucursales?: Sucursal[]
  beneficioNeto: null
  reglaExtrajudicial: string
  nota: string
}
const API = API_BASE
const dinero = (v: string) => new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN' }).format(Number(v))
const entero = (v: number) => new Intl.NumberFormat('es-PE').format(v)

type MetricaProps = { etiqueta: string; cifra: string; aclaracion: string; tono?: 'normal' | 'alerta' | 'critico'; principal?: boolean }
function Metrica({ etiqueta, cifra, aclaracion, tono = 'normal', principal = false }: MetricaProps) {
  return <article className={`gerencia-stat tone-${tono}${principal ? ' metric-primary' : ''}`}>
    <span>{etiqueta}</span><strong>{cifra}</strong><small>{aclaracion}</small>
  </article>
}

export default function GerenciaPanel({ token }: { token: string }) {
  const [resumen, setResumen] = useState<Resumen | null>(null)
  const [cargando, setCargando] = useState(false)
  const [error, setError] = useState('')
  const [agenciaId, setAgenciaId] = useState('')
  const [opciones, setOpciones] = useState<Sucursal[]>([])
  const [recargar, setRecargar] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 25000)
    let vigente = true
    async function cargar() {
      setCargando(true); setError('')
      try {
        const response = await fetch(`${API}/api/gerencia/resumen${agenciaId ? '?agenciaId=' + encodeURIComponent(agenciaId) : ''}`, {
          headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal,
        })
        const json = await response.json()
        if (!response.ok) throw new Error(json.message ?? 'No se pudo consultar la cartera.')
        if (agenciaId && (json.alcance !== 'AGENCIA' || json.sucursales?.length !== 1 || json.sucursales[0].id !== agenciaId)) {
          throw new Error('No se pudo confirmar el filtro de sucursal. Actualiza las cifras e inténtalo de nuevo.')
        }
        if (vigente) {
          setResumen(json as Resumen)
          if (!agenciaId) setOpciones(json.sucursales ?? [])
        }
      } catch (e) {
        if (!vigente) return
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Error de conexión.')
        else setError('La consulta tardó demasiado. Vuelve a actualizar las cifras.')
      } finally {
        clearTimeout(timeout)
        if (vigente) setCargando(false)
      }
    }
    void cargar()
    return () => {
      vigente = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [token, recargar, agenciaId])

  return <section className="gerencia-view">
    <div className="gerencia-heading">
      <div>
        <span className="eyebrow">GERENCIA GENERAL</span>
        <h1>Estado de la cartera</h1>
        <p className="muted page-lead">Capital otorgado, deuda pendiente y cartera en riesgo.</p>
      </div>
      <label>Sucursal
        <select value={agenciaId} onChange={event => {
          setResumen(null)
          setAgenciaId(event.target.value)
        }}>
          <option value="">Todas las sucursales</option>
          {opciones.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
        </select>
      </label>
      <button type="button" className="refresh-list" disabled={cargando} onClick={() => setRecargar(v => v + 1)}>{cargando ? 'Consultando…' : '↻ Actualizar cifras'}</button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!resumen && cargando && <div className="gerencia-loading" role="status">Obteniendo información consolidada…</div>}
    {resumen && <>
      <p className="gerencia-cutoff">Corte: {resumen.fechaCorte} · Datos internos registrados</p>
      <div className="gerencia-grid financial-grid">
        <Metrica principal etiqueta="Capital total colocado" cifra={dinero(resumen.capitalOtorgadoHistorico)} aclaracion="Suma histórica de préstamos otorgados" />
        <Metrica principal etiqueta="Capital pendiente de recuperar" cifra={dinero(resumen.capitalPendienteProgramado)} aclaracion="Capital de cuotas aún no pagadas" />
        <Metrica principal tono="alerta" etiqueta="Cuotas vencidas por cobrar" cifra={dinero(resumen.importeCuotasVencidas)} aclaracion={`${entero(resumen.cuotasVencidas)} cuotas vencidas · capital e intereses`} />
        <Metrica principal tono="critico" etiqueta="Capital en judicial" cifra={dinero(resumen.capitalPrestamosExtrajudiciales)} aclaracion="Capital pendiente vinculado a cartera judicial" />
        <Metrica etiqueta="Capital con atraso" cifra={dinero(resumen.capitalPrestamosMorosos)} aclaracion="Capital pendiente de créditos con cuotas vencidas" tono="alerta" />
        <Metrica etiqueta="Clientes únicos" cifra={entero(resumen.clientesUnicos)} aclaracion={agenciaId ? 'Clientes vinculados a esta sucursal' : 'Clientes registrados en toda la financiera'} />
        <Metrica etiqueta="Clientes morosos" cifra={entero(resumen.clientesPorEstado.MOROSO)} aclaracion="Con cuotas vencidas sin pagar" tono="alerta" />
        <Metrica etiqueta="Clientes judiciales" cifra={entero(resumen.clientesPorEstado.EXTRAJUDICIAL)} aclaracion="Judicial a los 360 días" tono="critico" />
      </div>
      {resumen.sucursales && <section className="gerencia-pending gerencia-sucursales" aria-labelledby="gerencia-sucursales">
        <h2 id="gerencia-sucursales">Cartera por sucursal</h2>
        <p className="muted">Cada préstamo se cuenta en la sucursal que lo otorgó y cada cobro en la que recibió el pago. Un mismo cliente puede figurar en varias sucursales.</p>
        <div className="gerencia-tabla-scroll" tabIndex={0} role="region" aria-labelledby="gerencia-sucursales">
          <table className="gerencia-tabla" aria-labelledby="gerencia-sucursales">
            <thead><tr><th scope="col">Sucursal</th><th scope="col">Clientes</th><th scope="col">Vigentes</th><th scope="col">Morosos</th><th scope="col">Judiciales</th><th scope="col">Capital desembolsado</th><th scope="col">Capital pendiente</th><th scope="col">Cobros recibidos</th></tr></thead>
            <tbody>{resumen.sucursales.map(sucursal => <tr key={sucursal.id}>
              <th scope="row">{sucursal.nombre}</th>
              <td>{entero(sucursal.clientes)}</td><td>{entero(sucursal.clientesPorEstado.VIGENTE)}</td>
              <td>{entero(sucursal.clientesPorEstado.MOROSO)}</td><td>{entero(sucursal.clientesPorEstado.EXTRAJUDICIAL)}</td>
              <td>{dinero(sucursal.capitalOtorgado)}</td><td>{dinero(sucursal.capitalPendiente)}</td><td>{dinero(sucursal.pagosRecibidos)}</td>
            </tr>)}</tbody>
            {!agenciaId && <tfoot><tr><th scope="row">Total general</th><td>{entero(resumen.clientesUnicos)}</td><td>{entero(resumen.clientesPorEstado.VIGENTE)}</td>
              <td>{entero(resumen.clientesPorEstado.MOROSO)}</td><td>{entero(resumen.clientesPorEstado.EXTRAJUDICIAL)}</td>
              <td>{dinero(resumen.capitalOtorgadoHistorico)}</td><td>{dinero(resumen.capitalPendienteProgramado)}</td><td>{dinero(resumen.pagosRecibidos)}</td></tr></tfoot>}
          </table>
        </div>
      </section>}
      <div className="gerencia-bottom-grid">
        <section className="gerencia-pending">
          <h2>Situación de la cartera</h2>
          <p className="muted">Préstamos clasificados según el vencimiento de sus cuotas.</p>
          <div className="portfolio-rows">
            <div><span className="portfolio-label"><span className="state-dot ok"/>Al día</span><strong>{entero(resumen.prestamosPorEstado.VIGENTE)}</strong></div>
            <div><span className="portfolio-label"><span className="state-dot warning"/>Con cuotas vencidas</span><strong>{entero(resumen.prestamosPorEstado.MOROSO)}</strong></div>
            <div><span className="portfolio-label"><span className="state-dot danger"/>Judiciales</span><strong>{entero(resumen.prestamosPorEstado.EXTRAJUDICIAL)}</strong></div>
            <div><span className="portfolio-label"><span className="state-dot neutral"/>Liquidados</span><strong>{entero(resumen.prestamosPorEstado.LIQUIDADO)}</strong></div>
          </div>
        </section>
        <section className="gerencia-pending">
          <h2>Proyección y cobranza</h2>
          <div className="finance-detail"><span>Intereses pendientes programados</span><strong>{dinero(resumen.interesesPendientesProgramados)}</strong></div>
          <div className="finance-detail"><span>Capital en cuotas vencidas</span><strong>{dinero(resumen.capitalEnCuotasVencidas)}</strong></div>
          <div className="finance-detail"><span>Total recibido</span><strong>{dinero(resumen.pagosRecibidos)}</strong></div>
          <div className="finance-detail"><span>Capital recuperado</span><strong>{dinero(resumen.capitalRecuperado)}</strong></div>
          <div className="finance-detail"><span>Intereses cobrados</span><strong>{dinero(resumen.interesesCobrados)}</strong></div>
          <div className="finance-detail"><span>Mora cobrada</span><strong>{dinero(resumen.moraCobrada)}</strong></div>
          <div className="finance-detail"><span>Mora pendiente</span><strong>{dinero(resumen.moraPorCobrar)}</strong></div>
          {!resumen.sucursales && <><h3>Cobros por sucursal receptora</h3>
            {resumen.pagosPorAgencia.map(a => <div key={a.agencia} className="finance-detail"><span>{a.agencia}</span><strong>{dinero(a.monto)}</strong></div>)}
          </>}
          <p className="muted metric-footnote">Los intereses programados no representan ganancias cobradas. La utilidad neta requiere también registrar los gastos.</p>
        </section>
      </div>
      <p className="gerencia-disclaimer">{resumen.nota}</p>
    </>}
  </section>
}
