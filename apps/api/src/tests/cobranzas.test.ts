import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { saldoPrestamo, calcularPago, clasificarCartera, visibleEnCartera } from '../modules/prestamos/cobranzas.js';
import { evaluarPrestamo } from '../modules/prestamos/estados.js';
import { centimosDeMonto, generarCronograma } from '../modules/prestamos/calculo.js';

const cuota = (id:string, fechaVencimiento:string, capital=500, interes=50) => ({id,fechaVencimiento,estado:'PENDIENTE' as const,capital,interes,montoCuota:capital+interes,capitalPagado:0,interesPagado:0});
const credito = {estado:'ACTIVO' as const, cuotas:[cuota('a','2026-12-01'),cuota('b','2026-12-31')]};
test('1% aplica al capital total pendiente y no al interés ni mora',()=>{
 assert.equal(saldoPrestamo(credito,'2026-12-01').mora,0);
 assert.equal(saldoPrestamo(credito,'2026-12-06').mora,5000);
});
test('pago parcial primero capital, congela y reanuda en siguiente vencimiento',()=>{
 const r=calcularPago(credito,'a',20000,'2026-12-06');
 assert.deepEqual([r.capital,r.interes,r.mora,r.capitalPendiente,r.moraPendiente,r.suspension,r.cuotaPagada],[20000,0,0,80000,5000,'2026-12-31',false]);
 const actualizado={...credito,cuotas:[{...credito.cuotas[0],capitalPagado:200},credito.cuotas[1]],moraPendiente:50,moraCalculadaHasta:'2026-12-06',moraSuspendidaHasta:r.suspension};
 assert.equal(saldoPrestamo(actualizado,'2026-12-30').mora,5000);
 assert.equal(saldoPrestamo(actualizado,'2026-12-31').mora,5800);
 assert.equal(saldoPrestamo(actualizado,'2027-01-01').mora,6600);
 assert.equal(evaluarPrestamo(actualizado,'2026-12-07').importeCuotasVencidasCentimos,35000);
});
test('pago completo de cuota: capital, interés, mora al final',()=>{
 const r=calcularPago(credito,'a',57000,'2026-12-06');
 assert.deepEqual([r.capital,r.interes,r.mora,r.moraPendiente,r.cuotaPagada],[50000,5000,2000,3000,true]);
});
test('rechaza exceso, cero, cuota ajena y fecha de corte anterior',()=>{
 assert.throws(()=>calcularPago(credito,'a',60001,'2026-12-06'));
 assert.throws(()=>calcularPago(credito,'a',0,'2026-12-06'));
 assert.throws(()=>calcularPago(credito,'x',100,'2026-12-06'));
 assert.throws(()=>saldoPrestamo({...credito,moraCalculadaHasta:'2026-12-07'},'2026-12-06'));
});
test('mora deja de crecer cuando todo el principal fue amortizado',()=>{
 const p={...credito,cuotas:credito.cuotas.map(c=>({...c,capitalPagado:500})),moraPendiente:50,moraCalculadaHasta:'2026-12-06'};
 assert.equal(saldoPrestamo(p,'2027-01-10').mora,5000);
});
test('colores: vencido precede a hoy, hoy precede a semana, pagado negro',()=>{
 const hoy='2026-12-09';
 const actual={estado:'ACTIVO' as const,cuotas:[cuota('a',hoy),cuota('b','2026-12-11')]};
 assert.equal(clasificarCartera(actual,hoy,'VIGENTE').color,'amarillo');
 assert.equal(clasificarCartera({...actual,cuotas:[actual.cuotas[1]]},hoy,'VIGENTE').color,'verde');
 assert.equal(clasificarCartera(credito,hoy,'MOROSO').color,'rojo');
 assert.equal(clasificarCartera({...actual,cuotas:[]},hoy,'LIQUIDADO').color,'negro');
 assert.equal(clasificarCartera({...actual,cuotas:[cuota('a','2027-01-01')]},hoy,'VIGENTE').enMes,false);
});
test('admite valores sobre los antiguos cupos y fechas pasadas/futuras',()=>{
 const n=centimosDeMonto('75000.00');
 assert.equal(n,7500000);
 assert.equal(generarCronograma(n,72,'2020-01-01').cuotas.length,72);
 assert.equal(generarCronograma(n,1,'2030-01-01').cuotas[0].fechaVencimiento,'2030-01-31');
});
test('mora de último vencimiento se reanuda cada 30 días',()=>{
 const p={estado:'ACTIVO' as const,cuotas:[cuota('a','2026-12-01')]};
 assert.equal(calcularPago(p,'a',1000,'2026-12-06').suspension,'2026-12-31');
});

test('cartera inicial únicamente vigente del mes y moroso; búsqueda permite ocultos',()=>{
  const p=(estadoCalculado:string,enMes:boolean,color:'rojo'|'verde'|'negro'|'neutro')=>({estadoCalculado,enMes,color});
  assert.equal(visibleEnCartera(p('VIGENTE',true,'verde'),'INICIAL',true),true);
  assert.equal(visibleEnCartera(p('VIGENTE',false,'neutro'),'INICIAL',true),false);
  assert.equal(visibleEnCartera(p('MOROSO',false,'rojo'),'INICIAL',true),true);
  assert.equal(visibleEnCartera(p('LIQUIDADO',true,'negro'),'INICIAL',true),false);
  assert.equal(visibleEnCartera(p('EXTRAJUDICIAL',true,'neutro'),'INICIAL',true),false);
  assert.equal(visibleEnCartera(p('LIQUIDADO',true,'negro'),'INICIAL',false),true);
  assert.equal(visibleEnCartera(p('EXTRAJUDICIAL',false,'neutro'),'EXTRAJUDICIAL',true),true);
});
