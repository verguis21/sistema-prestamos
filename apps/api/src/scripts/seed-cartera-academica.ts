/** Ejecutar SOLO en una base de datos aislada de exposición. No borra ni reemplaza datos. */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { hash } from 'bcryptjs';
import { prisma } from '../lib/prisma.js';
import { fechaPeru } from '../modules/prestamos/estados.js';
import { sumarDias } from '../modules/prestamos/cobranzas.js';
import { convertirFecha, generarCronograma } from '../modules/prestamos/calculo.js';

function uid(key:string) {
  const h=createHash('sha256').update('cartera-academica-v1:'+key).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
async function main() {
  if(process.env.ENABLE_DEMO_SEED!=='true'||process.env.DEMO_DATABASE_CONFIRMATION!=='BASE_AISLADA')
    throw new Error('Usa solo una base de exposición independiente y configura ENABLE_DEMO_SEED=true y DEMO_DATABASE_CONFIRMATION=BASE_AISLADA.');
  const password=process.env.DEMO_CARTERA_PASSWORD;
  if(!password||password.length<12) throw new Error('Configura DEMO_CARTERA_PASSWORD con mínimo 12 caracteres.');
  // No permite mezclar los escenarios con clientes reales.
  const ajenos=await prisma.cliente.count({where:{OR:[{proveedorIdentidad:null},{proveedorIdentidad:{not:'DEMO_ACADEMICO'}}]}});
  if(ajenos) throw new Error('Esta base ya contiene clientes no académicos. Usa una base aislada vacía.');
  const hoy=fechaPeru();
  const semanaFin=sumarDias(hoy,6-((new Date(hoy+'T00:00:00Z').getUTCDay()+6)%7));
  const ciudades=['Trujillo','Chiclayo','Chimbote','Piura','Tumbes'];
  const passwordHash=await hash(password,12);
  const usuarios=await Promise.all(ciudades.map(async ciudad=>{
    const agencia=await prisma.agencia.upsert({where:{nombre:ciudad},update:{},create:{nombre:ciudad,ciudad}});
    const correo='cartera.'+ciudad.toLowerCase()+'@example.com';
    const trabajador=await prisma.trabajador.upsert({where:{correo},update:{},create:{nombres:'Asesor Demo',apellidos:ciudad,correo,passwordHash,agenciaId:agencia.id}});
    if(trabajador.agenciaId!==agencia.id||trabajador.rol!=='ASESOR') throw new Error('Cuenta demo existente incompatible.');
    return {agencia,trabajador};
  }));
  await prisma.trabajador.upsert({where:{correo:'cartera.gerente@example.com'},update:{},create:{nombres:'Gerente',apellidos:'Demo',correo:'cartera.gerente@example.com',passwordHash,rol:'GERENTE',agenciaId:usuarios[0].agencia.id}});
  const casos: { nombre: string; fecha: string; sucursal: number; plazo: number; pagado?: boolean; capitalCentimos?: number }[] = [
    {nombre:'Vence Hoy',fecha:hoy,sucursal:0,plazo:3,capitalCentimos:7_500_000},
    {nombre:'Vence Semana',fecha:semanaFin===hoy?sumarDias(hoy,1):semanaFin,sucursal:0,plazo:3},
    {nombre:'Moroso',fecha:sumarDias(hoy,-8),sucursal:0,plazo:3},
    {nombre:'Judicial',fecha:sumarDias(hoy,-360),sucursal:0,plazo:1},
    {nombre:'Pagado',fecha:sumarDias(hoy,-1),sucursal:0,plazo:1,pagado:true},
    {nombre:'Futuro',fecha:sumarDias(hoy,40),sucursal:0,plazo:3},
    ...ciudades.slice(1).map((c,i)=>({nombre:'Otra '+c,fecha:hoy,sucursal:i+1,plazo:3})),
    {nombre:'Vigente',fecha:sumarDias(hoy,12),sucursal:0,plazo:3},
    {nombre:'Moroso Mes Anterior',fecha:sumarDias(hoy,-40),sucursal:0,plazo:3},
    {nombre:'Cuota pequeña de hoy',fecha:hoy,sucursal:0,plazo:3,capitalCentimos:600},
    {nombre:'Cuota pequeña vencida',fecha:sumarDias(hoy,-12),sucursal:0,plazo:3,capitalCentimos:600},
    {nombre:'Préstamo de un sol',fecha:hoy,sucursal:0,plazo:1,capitalCentimos:100},
    {nombre:'Vencido de cuatro soles',fecha:sumarDias(hoy,-12),sucursal:0,plazo:2,capitalCentimos:400}
  ];
  for (const [i,caso] of casos.entries()) {
    const {agencia,trabajador}=usuarios[caso.sucursal];
    const id=uid('prestamo'+i);
    const existente=await prisma.prestamo.findUnique({where:{id}});
    if(existente) continue;
    const clienteId=uid('cliente'+i);
    const doc=String(90_000_001+i);
    const anterior=await prisma.cliente.findUnique({where:{numeroDocumento:doc}});
    if(anterior && anterior.id!==clienteId) throw new Error('Documento demo en conflicto.');
    const fechaPrestamo=sumarDias(caso.fecha,-30);
    const capitalCentimos = caso.capitalCentimos ?? 100_000;
    const cronograma=generarCronograma(capitalCentimos,caso.plazo,fechaPrestamo);
    await prisma.$transaction(async tx=>{
      const cliente=await tx.cliente.upsert({where:{id:clienteId},update:{},create:{id:clienteId,tipoDocumento:'DNI',numeroDocumento:doc,nombres:'DEMO',apellidos:caso.nombre,proveedorIdentidad:'DEMO_ACADEMICO'}});
      await tx.clienteAgencia.upsert({where:{clienteId_agenciaId:{clienteId:cliente.id,agenciaId:agencia.id}},update:{},create:{clienteId:cliente.id,agenciaId:agencia.id,trabajadorId:trabajador.id}});
      await tx.prestamo.create({data:{
        id,clienteId:cliente.id,agenciaId:agencia.id,trabajadorId:trabajador.id,monto:(capitalCentimos/100).toFixed(2),plazoMeses:caso.plazo,
        fechaPrestamo:convertirFecha(fechaPrestamo),tipoDocumentoOperacion:'DNI',numeroDocumentoOperacion:doc,
        cuotaFija:cronograma.cuotaFija,interesTotal:cronograma.interesTotal,montoTotal:cronograma.montoTotal,estado:caso.pagado?'CANCELADO':'ACTIVO',
        cuotas:{create:cronograma.cuotas.map(c=>({...c,id:uid('cuota'+i+'-'+c.numeroCuota),fechaVencimiento:convertirFecha(c.fechaVencimiento),
          estado:caso.pagado?'PAGADA':'PENDIENTE',capitalPagado:caso.pagado?c.capital:'0',interesPagado:caso.pagado?c.interes:'0'}))}
      }});
      if(caso.pagado) {
        const c=cronograma.cuotas[0];
        await tx.pago.create({data:{id:uid('pago'+i),claveOperacion:uid('operacion'+i),prestamoId:id,cuotaId:uid('cuota'+i+'-1'),agenciaId:agencia.id,trabajadorId:trabajador.id,fechaPago:convertirFecha(caso.fecha),
          medio:'EFECTIVO',monto:c.montoCuota,capital:c.capital,interes:c.interes,mora:'0',capitalPendiente:'0',moraPendiente:'0'}});
      }
    });
  }
  console.log('Cartera demo creada o conservada. Fecha de corte: '+hoy);
  console.log('Usuarios: cartera.trujillo@example.com, cartera.chiclayo@example.com, cartera.chimbote@example.com, cartera.piura@example.com, cartera.tumbes@example.com, cartera.gerente@example.com.');
  console.log('Contraseña: la que configuraste en DEMO_CARTERA_PASSWORD. No se imprime.');
}
main().catch(e=>{console.error(e instanceof Error?e.message:e);process.exitCode=1;}).finally(()=>prisma.$disconnect());
