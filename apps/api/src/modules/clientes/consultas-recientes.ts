const vigenciaMs = 120_000;
const maximoEntradas = 128;

export function consultasRecientes<T>() {
  const resultados = new Map<string, { vence: number; valor: T }>();
  const pendientes = new Map<string, Promise<T>>();

  return async (clave: string, consultar: () => Promise<T>): Promise<T> => {
    const guardado = resultados.get(clave);
    if (guardado && guardado.vence > Date.now()) return guardado.valor;
    const pendiente = pendientes.get(clave);
    if (pendiente) return pendiente;

    const solicitud = consultar().then(valor => {
      resultados.delete(clave);
      resultados.set(clave, { vence: Date.now() + vigenciaMs, valor });
      if (resultados.size > maximoEntradas) {
        const primera = resultados.keys().next().value;
        if (primera !== undefined) resultados.delete(primera);
      }
      return valor;
    }).finally(() => pendientes.delete(clave));
    pendientes.set(clave, solicitud);
    return solicitud;
  };
}
