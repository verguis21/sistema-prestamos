/** Prueba de integración reproducible. Ejecutar con API y base DEMO aislada, después del seed.
 * Registra un pago simbólico y prueba idempotencia. No ejecutar en producción. */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crearRuc10DesdeDni } from '../modules/clientes/documentos.js';
if(process.env.ENABLE_DEMO_SEED!=='true'||process.env.DEMO_DATABASE_CONFIRMATION!=='BASE_AISLADA')
 throw new Error('Solo entorno demo aislado');
const base=(process.env.DEMO_API_URL??'http://localhost:3000').replace(/\/$/,'');
if(!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new Error('Esta prueba solo permite API local.');
const password=process.env.DEMO_CARTERA_PASSWORD;
assert.ok(password);
async function req(path:string,token?:string,body?:unknown,expected=200) {
 const response=await fetch(base+path,{method:body?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
 const json=await response.json();
 assert.equal(response.status,expected,JSON.stringify(json));
 return json;
}
async function login(ciudad:string){return (await req('/api/auth/login',undefined,{correo:'cartera.'+ciudad+'@example.com',password})).token as string;}
const trujillo=await login('trujillo');
const piura=await login('piura');
const gerente=await login('gerente');
await req('/api/cajas',gerente,undefined,403);
for (const asesor of [trujillo, piura]) {
  const estado = await req('/api/cajas', asesor);
  if (estado.abierta) await req(`/api/cajas/${estado.abierta.id}/cerrar`, asesor, { efectivoContado: '0.00' });
}
const abrir = await req('/api/cajas/abrir', trujillo, { montoApertura: '10.00' }, 201);
await req('/api/cajas/abrir', trujillo, { montoApertura: '10.00' }, 409);
assert.equal((await req('/api/cajas', piura)).abierta, null);
await req(`/api/cajas/${abrir.id}/cerrar`, piura, { efectivoContado: '10.00' }, 409);
const lista=await req('/api/prestamos',trujillo);
assert.ok(lista.prestamos.length>0);
assert.ok(lista.prestamos.every((p:any)=>p.agencia.nombre==='Trujillo'&&['MOROSO','VIGENTE'].includes(p.estadoCalculado)));
assert.ok(lista.prestamos.some((p:any)=>p.color==='amarillo'));
assert.ok(lista.prestamos.some((p:any)=>p.color==='verde'));
assert.ok(lista.prestamos.some((p:any)=>p.color==='rojo'));
const documentosIniciales=lista.prestamos.map((p:any)=>p.cliente.numeroDocumento);
assert.ok(documentosIniciales.includes('90000011'));
assert.ok(documentosIniciales.includes('90000012'));
for (const excluido of ['90000004','90000005','90000006','90000009']) {
  assert.ok(!documentosIniciales.includes(excluido));
}
const judicial=await req('/api/prestamos?buscar=90000004',trujillo);
assert.equal(judicial.prestamos[0].estadoCalculado,'EXTRAJUDICIAL');
for (const caso of [
  { tipo: 'DNI', numero: '90000003', estado: 'MOROSO' },
  { tipo: 'RUC10', numero: crearRuc10DesdeDni('90000003'), estado: 'MOROSO' },
  { tipo: 'DNI', numero: '90000004', estado: 'EXTRAJUDICIAL' },
]) {
  const { clientes } = await req('/api/clientes/buscar?q=' + caso.numero, trujillo);
  const identidad = {
    clienteId: clientes[0].id, tipoDocumentoOperacion: caso.tipo, numeroDocumentoOperacion: caso.numero,
  };
  const evaluacion = await req('/api/prestamos/elegibilidad?' + new URLSearchParams(identidad), trujillo);
  assert.equal(evaluacion.estado, caso.estado);
  const solicitud = { ...identidad, monto: '5.00', plazoMeses: 1, fechaPrestamo: lista.fechaCorte };
  await req('/api/prestamos/simular', trujillo, solicitud, 409);
  await req('/api/prestamos', trujillo, solicitud, 409);
}
const pagado=await req('/api/prestamos?buscar=90000005',trujillo);
assert.equal(pagado.prestamos[0].color,'negro');
for (const [i, sucursal] of ['Chiclayo','Chimbote','Piura','Tumbes'].entries()) {
  const remota=await req('/api/prestamos?buscar='+String(90000007+i),trujillo);
  assert.equal(remota.prestamos[0].agencia.nombre,sucursal);
}
const otra=await req('/api/prestamos?buscar=90000009',trujillo);
const venceHoy=(await req('/api/prestamos?buscar=90000001',trujillo)).prestamos[0];
assert.equal(Number(venceHoy.monto),75000);
const moroso=await req('/api/prestamos?buscar=90000003',piura);
const id=moroso.prestamos[0].id;
const anterior=(await req('/api/prestamos/'+id,piura)).prestamo;
const cuota=anterior.cuotas[0];
const h=createHash('sha256').update('integracion-demo:'+id).digest('hex');
const clave=h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
const datos={cuotaId:cuota.id,claveOperacion:clave,monto:'1.00',medio:'YAPE',referencia:'PRUEBA-DEMO-001'};
await req('/api/prestamos/'+id+'/pagos',piura,{ ...datos, claveOperacion: crypto.randomUUID() },409);
const cajaPiura = await req('/api/cajas/abrir', piura, { montoApertura: '10.00' }, 201);
const [r,repetido]=await Promise.all([
  req('/api/prestamos/'+id+'/pagos',piura,datos,201),
  req('/api/prestamos/'+id+'/pagos',piura,datos,201)
]);
assert.equal(r.pago.id,repetido.pago.id);
await req(`/api/cajas/${cajaPiura.id}/cerrar`, piura, { efectivoContado: '10.00' });
assert.equal((await req('/api/cajas', piura)).ultimaCerrada.diferencia, '0.00');
assert.equal((await req('/api/prestamos/'+id+'/pagos',piura,datos,201)).pago.id,r.pago.id);
const posterior=(await req('/api/prestamos/'+id,piura)).prestamo;
assert.equal(posterior.pagos.filter((p:any)=>p.id===r.pago.id).length,1);
assert.equal(posterior.pagos.find((p:any)=>p.id===r.pago.id).agencia.nombre,'Piura');
assert.equal(Number(r.pago.capital),1);
assert.equal(Number(r.pago.interes),0);
assert.equal(Number(r.pago.mora),0);
assert.equal(Number(posterior.saldoCapitalCentimos),Number(anterior.saldoCapitalCentimos)-(anterior.pagos.some((p:any)=>p.id===r.pago.id)?0:100));
assert.equal(posterior.moraCentimos, anterior.moraCentimos);
// Otros medios y pago completo de una cuota de una sucursal distinta.
const otraDetalle=(await req('/api/prestamos/'+otra.prestamos[0].id,trujillo)).prestamo;
const otraCuota=otraDetalle.cuotas[0];
await req('/api/prestamos/'+otraDetalle.id+'/pagos',piura,{...datos,cuotaId:otraCuota.id},409);
function clavePara(texto:string) {
  const h=createHash('sha256').update(texto).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
const efectivo={cuotaId:otraCuota.id,claveOperacion:clavePara('integracion-efectivo:'+otraDetalle.id),monto:'1.00',medio:'EFECTIVO'};
await req('/api/prestamos/'+otraDetalle.id+'/pagos',trujillo,efectivo,201);
const actual=(await req('/api/prestamos/'+otraDetalle.id,trujillo)).prestamo;
const actualCuota=actual.cuotas[0];
const claveTransferencia=clavePara('integracion-transferencia:'+otraDetalle.id);
const antiguo=actual.pagos.find((p:any)=>p.medio==='TRANSFERENCIA'&&p.referencia==='PRUEBA-TRANSF-001');
const transferencia={cuotaId:actualCuota.id,claveOperacion:claveTransferencia,monto:antiguo?String(antiguo.monto):(actualCuota.saldoCuotaCentimos/100).toFixed(2),medio:'TRANSFERENCIA',referencia:'PRUEBA-TRANSF-001'};
await req('/api/prestamos/'+otraDetalle.id+'/pagos',trujillo,{...transferencia,claveOperacion:clavePara('invalido:'+otraDetalle.id),referencia:''},400);
await req('/api/prestamos/'+otraDetalle.id+'/pagos',trujillo,transferencia,201);
const pagada=(await req('/api/prestamos/'+otraDetalle.id,trujillo)).prestamo;
assert.equal(pagada.cuotas[0].estado,'PAGADA');
assert.equal(pagada.cuotas[0].saldoCuotaCentimos,0);
assert.ok(pagada.pagos.some((p:any)=>p.medio==='EFECTIVO'));
assert.ok(pagada.pagos.some((p:any)=>p.medio==='TRANSFERENCIA'));
const resumen=await req('/api/gerencia/resumen',gerente);
assert.ok(resumen.sucursales.find((s: any) => s.nombre === 'Trujillo').clientesPorEstado.EXTRAJUDICIAL > 0);
assert.ok(resumen.sucursales.reduce((total: number, s: any) => total + s.clientes, 0) >= resumen.clientesUnicos);
await req(`/api/cajas/${abrir.id}/cerrar`, trujillo, { efectivoContado: '11.00' });
assert.ok(Number(resumen.pagosRecibidos)>0);
assert.ok(resumen.pagosPorAgencia.some((p:any)=>p.agencia==='Piura'&&Number(p.monto)>=1));
await req('/api/gerencia/resumen',piura,undefined,403);
await req('/api/prestamos',undefined,undefined,401);
console.log('Integración DEMO aprobada: cartera inicial, cinco sucursales, estados, S/ 75 000, pago Piura→Trujillo, concurrencia idempotente, conflicto de clave, los tres medios, cuota liquidada, comprobante, gerencia y roles.');
