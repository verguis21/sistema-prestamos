export const nombreComercial = 'Préstamos Castillo'

export const datosPrestamista = {
  razonSocial: import.meta.env.VITE_PRESTAMISTA_RAZON_SOCIAL?.trim() || '',
  ruc: import.meta.env.VITE_PRESTAMISTA_RUC?.trim() || '',
  domicilio: import.meta.env.VITE_PRESTAMISTA_DOMICILIO?.trim() || '',
}
