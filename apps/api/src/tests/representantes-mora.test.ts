import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { normalizarRepresentantesRuc } from '../modules/clientes/representantes.js';

test('extrae representantes sin inventar datos ni permitir documento ajeno al DNI', () => {
  const registros = normalizarRepresentantesRuc({ success:true, data: [
    { tipo_documento: 'DNI', numero_documento: '12345678', nombres: 'PERSONA DE PRUEBA', cargo: 'GERENTE', fecha_desde: '2026-01-01' },
    { tipo_documento: 'RUC', numero_documento: '20123456789', nombres: 'OTRO' },
    { tipo_documento: 'DNI', numero_documento: '12345678', nombres: 'DUPLICADO' },
    { tipo_documento: 'DNI', numero_documento: '12', nombres: 'ERROR' },
  ] });
  assert.deepEqual(registros, [{ dni: '12345678', nombreCompleto: 'PERSONA DE PRUEBA', cargo: 'GERENTE', fechaDesde: '2026-01-01' }]);
});
test('no supone representantes si la API devuelve formato distinto', () => {
  assert.deepEqual(normalizarRepresentantesRuc({ data: { razon_social: 'EJEMPLO' }}), []);
});
