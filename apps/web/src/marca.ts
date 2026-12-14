export const nombreComercial = 'Préstamos Castillo'

export const datosPrestamista = {
  razonSocial: import.meta.env.VITE_PRESTAMISTA_RAZON_SOCIAL?.trim() || '',
  ruc: import.meta.env.VITE_PRESTAMISTA_RUC?.trim() || '10190981245',
  encargado: 'CASTILLO ROBLES, EDWARD FERNANDO',
  dniEncargado: '19098124',
  domicilio: import.meta.env.VITE_PRESTAMISTA_DOMICILIO?.trim() || '',
}
