# Actualización 20 — cartera, cobranzas y comprobantes
**Base:** ZIP del proyecto existente posterior a actualización 19.4.
**Alcance:** académico; se conserva React, Express, Prisma 7, PostgreSQL, JWT, agencias, DNI/RUC, representantes y cronogramas.

## Reglas confirmadas
1. Cartera inicial del asesor: sucursal propia, préstamos con cuotas pendientes del mes actual y todos los morosos, excluyendo judiciales y pagados. Búsqueda por nombre, documentos y razón social; selector de agencia automático/local/todas y estados.
2. Rojo: mora; amarillo: vence hoy; verde: vence de lunes a domingo de la semana actual; neutro: resto, incluido judicial; negro: cuota pagada y préstamo liquidado. Un préstamo que aún tiene atraso conserva rojo. Los pagados se muestran desde filtros/búsqueda.
3. La mora académica simple es del 1 % diario sobre **todo el capital pendiente** desde el día siguiente al vencimiento. Una amortización durante un atraso conserva la mora acumulada y suspende el devengo. El cálculo se reanuda el día del siguiente vencimiento si aún hay cuotas vencidas. Si queda atraso después del último vencimiento programado, se usa el siguiente ciclo de 30 días. El devengo se detiene cuando desaparece el atraso o se amortiza todo el principal. Los intereses y la mora acumulada quedan fuera de la base de cálculo.
4. Judicial al cumplirse 360 días desde la primera cuota vencida que continúa impaga. Se mantiene el identificador interno EXTRAJUDICIAL por compatibilidad. Si solo queda mora del préstamo por pagar, se conserva como moroso o judicial con referencia al último vencimiento.
5. Seleccionar cuota; el pago se aplica al capital pendiente de esa cuota, luego a su interés y finalmente a la mora del préstamo. Se permiten anticipos y abonos parciales, sin exceder el saldo de la cuota más mora. El importe no se redistribuye automáticamente a otras cuotas. Se registran sucursal receptora, asesor, fecha, medio y referencia de Yape/transferencia.
6. Comprobante interno con identificador único de pago, deudor, cuota, sucursal origen/receptora, desglose y saldos al momento de pagar; se reimprime desde historial. No representa un documento tributario ni una pasarela de pago.
7. Sin cupo comercial de S/ 10 000 ni de S/ 50 000 por agencia, ni máximo comercial de 60 meses, fechas anteriores o futuras para crear préstamos. Se conservan controles técnicos (capacidad de Decimal, 1200 cuotas para evitar operaciones desproporcionadas, al menos 1 céntimo de capital por cuota, fechas reales, roles, integridad e idempotencia).

## Instalación — PowerShell (Windows)
1. Respalda tu carpeta actual y conserva localmente los .env. Extrae este ZIP a una nueva carpeta o integra sus cambios en una rama del repositorio. **No sobrescribas ni borres tus credenciales.** No incluye node_modules, .env, backups con datos, ni historial .git.
2. Usa **una base independiente de exposición** en PostgreSQL o Supabase. No uses para el seed una base con datos reales. Si vas a usar la base anterior, respáldala y aplica exclusivamente la migración aditiva; no ejecutes seed académico allí.
3. Abre terminal en `sistema-prestamos/apps/api`. Usa Node 22 o 24 compatible con tus versiones instaladas.
   ```powershell
   npm ci
   Copy-Item .env.example .env  # solo si no existe .env
   ```
   Configura DATABASE_URL, JWT_SECRET (32 bytes mínimo) y WEB_ORIGIN. En la demo agrega:
   ```dotenv
   ENABLE_DEMO_SEED=true
   DEMO_DATABASE_CONFIRMATION=BASE_AISLADA
   DEMO_CARTERA_PASSWORD=tu_clave_de_demo_de_12_o_mas_caracteres
   DEMO_FECHA_CORTE=2026-12-09
   ```
   La fecha fija permite reproducir todos los casos (miércoles). Puedes cambiarla manteniendo el orden temporal de tus pagos; reinicia API para tomar el cambio. Si no configuras fecha se usa Perú. No activar fecha artificial ni seed en producción.
   ```powershell
   npx prisma validate
   npx prisma migrate status
   npx prisma migrate deploy
   npx prisma generate
   npm test
   npm run seed:cartera
   npm run dev
   ```
   El seed es idempotente: conserva los préstamos ficticios ya creados y no borra datos. Si quieres reiniciar la exposición construye otra base aislada en lugar de borrar la anterior.
4. Abre segunda terminal en `sistema-prestamos/apps/web`.
   ```powershell
   npm ci
   Copy-Item .env.example .env  # solo si no existe .env
   npm run build
   npm run dev
   ```
   Abre la dirección que Vite muestre. Verifica http://localhost:3000/api/health y que la web apunte a dicho backend local.
5. Cuentas demo: `cartera.trujillo@example.com`, `cartera.chiclayo@example.com`, `cartera.chimbote@example.com`, `cartera.piura@example.com`, `cartera.tumbes@example.com`, `cartera.gerente@example.com`. Contraseña la elegida en DEMO_CARTERA_PASSWORD, no se escribe en código.
6. En tercera terminal, con API local y seed activos: `npm run test:integracion-demo`. Registra S/1 por Yape desde Piura en un moroso de Trujillo y repite la misma solicitud para comprobar que no duplica; después prueba efectivo y transferencia en un crédito de Piura y liquida su primera cuota. NO ejecutarlo en producción.

## Casos de prueba para la exposición (fecha 09/12/2026)
| CP | Acción | Resultado esperado |
|---|---|---|
| CP01 | Ingresar como Trujillo | Solo vigentes del mes y morosos de Trujillo |
| CP02 | Buscar 90000001 | Vence hoy (amarillo); préstamo S/75 000 |
| CP03 | Buscar 90000002 | Vence esta semana (verde) |
| CP04 | Buscar 90000003 | Moroso (rojo); 1% diario de capital total pendiente |
| CP05 | Buscar 90000004 | Judicial a los 360 días |
| CP06 | Buscar 90000005 | Pagado en negro, historial con comprobante |
| CP07 | Buscar 90000006 | Préstamo futuro, no en lista inicial |
| CP08 | Buscar 90000009 como Trujillo | Préstamo de Piura visible por búsqueda |
| CP09 | Pagar parcialmente cuota vencida en CP04 | Capital disminuye, interés y mora se conservan si el importe no supera capital de cuota, mora se suspende |
| CP10 | Avanzar fecha de corte antes del siguiente vencimiento, reiniciar | Mora congelada |
| CP11 | Avanzar fecha al siguiente vencimiento | Si hay atraso, mora reanudada sobre capital reducido |
| CP12 | Pagar saldo cuota + mora | Distribución capital → interés → mora; cuota pagada negra |
| CP13 | Desde Piura, buscar 90000003 y abonar | Receptor Piura, origen Trujillo, ambos visibles en comprobante |
| CP14 | Pagar en efectivo, Yape, transferencia | Todos registrados, referencia requerida para digitales |
| CP15 | Intentar exceso o monto cero | Rechazado sin mutar saldos |
| CP16 | Imprimir comprobante / guardar PDF | Información persistida, visible desde historial |
| CP17 | Simular > S/ 10 000 y > 60 meses | Permitido dentro de capacidades técnicas |
| CP18 | Gerente | Total recibido y desglose por sucursal receptora, saldos parciales reales |
| CP19 | Asesor intenta ruta gerencial | 403; autenticación intacta |
| CP20 | Buscar 90000011 y 90000012 | Vigente neutro de diciembre y moroso de un mes anterior, ambos visibles al inicio |

## Historias de usuario y criterios de aceptación

| Rol y objetivo | Criterio de aceptación |
|---|---|
| Como asesor quiero abrir la cartera priorizada de mi sucursal | Al ingresar aparecen los vigentes del mes y los morosos de cualquier mes. Los filtros incluyen pagados, judiciales y otras sucursales. |
| Como asesor quiero distinguir los vencimientos a simple vista | La fila muestra el estado con texto y color. La mora prevalece sobre el vencimiento de hoy y hoy prevalece sobre la semana. |
| Como asesor quiero recibir pagos desde mi sucursal | La cuota se actualiza en una transacción. Un reintento con los mismos datos recupera el mismo pago y el comprobante presenta ambas sucursales. |
| Como gerente quiero conciliar los cobros | El total recibido y el desglose por sucursal receptora provienen del historial. Capital pendiente, intereses y mora se presentan por separado. |
| Como expositor quiero demostrar cambios de estado y de mora | Una base independiente y una fecha de corte permiten repetir los casos con datos ficticios en los cinco puntos de atención. |

## Arquitectura y modelo de datos

- **Web.** React, TypeScript y Vite. Los paneles de asesor y gerente consumen Express con JWT. El cronograma, los saldos y el comprobante se cargan de la API.
- **API.** Node y Express validan usuario, rol e importe. Prisma registra capital, interés y mora en la misma transacción que actualiza cuota y préstamo. La clave única impide duplicar el pago y el bloqueo por préstamo serializa modificaciones concurrentes.
- **Persistencia.** PostgreSQL o Supabase. `Agencia` agrupa trabajadores y préstamos de origen. `ClienteAgencia` vincula clientes con sucursales. `Empresa` referencia a su representante. `Prestamo` agrupa `Cuota` y `Pago`. Cada pago identifica además su cuota, la sucursal receptora y el trabajador que lo registró.

## Reanudar la demostración configurada en este equipo

Desde `apps/api`, inicia el contenedor PostgreSQL existente y la API. El archivo local ignorado por Git conserva las variables de la demo y la contraseña en `DEMO_CARTERA_PASSWORD`.

```powershell
docker start prestamos-act20-0a81206f
node --env-file=.env.academico.local dist/src/server.js
```

Desde `apps/web`, inicia Vite en otra terminal y abre [la demostración local](http://localhost:5174/).

```powershell
$env:VITE_API_URL='http://localhost:3040'
npm run dev -- --host localhost --port 5174 --strictPort
```

## Archivos y migración
- `apps/api/prisma/schema.prisma` + `migrations/20261209000000_cobranzas_academicas/migration.sql`: nuevas columnas y tabla Pago. Se conservan migraciones previas; cuotas históricas PAGADA se reconocen con capital/interés liquidados, no se fabrican comprobantes históricos.
- `apps/api/src/modules/prestamos/calculo.ts`, `estados.ts`, `cobranzas.ts`, `prestamos.routes.ts`: motor, filtros y transacciones con bloqueo de fila e idempotencia.
- `apps/api/src/modules/clientes/clientes.routes.ts`, `gerencia/gerencia.routes.ts`: balances y estados derivados.
- `apps/api/src/scripts/seed-cartera-academica.ts`, `verificar-cartera-demo.ts`: demostración y pruebas HTTP.
- `apps/api/src/tests/cobranzas.test.ts`, `cronograma.test.ts`, `representantes-mora.test.ts`: casos actualizados.
- Retirados `limite-agencia.ts`, `mora-referencial.ts`, `limite-agencia.test.mjs`. Si integras por copia sobre carpeta antigua, elimina esos tres archivos obsoletos.
- Web: `api.ts`, `App.tsx`, `PrestamosPanel.tsx`, `EmpresaPanel.tsx`, `GerenciaPanel.tsx`, `App.css`.
- Las notas anteriores en docs son históricas y sus límites ya no son requisitos. Este documento prevalece.

## Git / despliegue
Después de probar localmente, integra en rama `actualizacion-20-cobranzas`, revisa `git status`, `git diff`, y asegura que ningún .env o backup SQL figure en los cambios.
```powershell
git switch -c actualizacion-20-cobranzas
git add apps docs .gitignore
git status
git commit -m "feat: cartera mensual, mora academica y registro de pagos"
git push -u origin actualizacion-20-cobranzas
```
### Configuración para el despliegue académico

1. Vincula la rama `actualizacion-20-cobranzas` a servicios de demostración. Crea o selecciona una base PostgreSQL independiente. Configura sus credenciales privadas en el servicio de demo.
2. En Render, usa `apps/api` como raíz, `npm ci --include=dev && npx prisma generate && npm run build` para construir y `npm start` para iniciar. Configura `DATABASE_URL`, `JWT_SECRET` y `WEB_ORIGIN` con el origen exacto de la web académica. Aplica `npx prisma migrate deploy` únicamente sobre la base de demo antes de habilitar el servicio.
3. En Vercel, usa `apps/web` como raíz, `npm run build` como compilación y `dist` como salida. Configura `VITE_API_URL` con la URL del backend de demo antes de construir.
4. Carga las cuentas y escenarios con `npm run seed:cartera` y las variables académicas de la sección de instalación. Verifica `/api/health`, CORS, acceso con ambos roles y el registro de un pago ficticio antes de compartir la URL.

## Problemas comunes
- Error de conexión: revisa URL, puerto, CORS y .env; NO reinicies la base.
- Prisma P2022 (columna no existe): aplica la migración nueva y genera el cliente.
- Pruebas no ejecutan en otro SO: instala dependencias del sistema operativo con npm ci, no copies node_modules de Windows a Linux.
- Un pago tuvo respuesta incierta: reintenta con misma clave/datos o revisa historial. No registres un pago nuevo sin comprobar.
- Para ajustar fechas de una demo con pagos ya realizados, no retrocedas antes de su última fecha de pago; usa una base aislada nueva para repetir el punto de partida.

## Verificación de la integración

- **Prisma y PostgreSQL 17.** Validación del esquema y generación de Prisma Client 7.10.1. Se aplicaron seis migraciones en la base local académica, con estado al día y sin diferencias entre la base migrada y el esquema Prisma.
- **Migración con datos históricos.** En otra base aislada se cargó un préstamo ficticio con una cuota pagada y otra pendiente antes de la migración. Al aplicarla, la cuota pagada conservó capital e interés liquidados, la pendiente conservó su saldo y la tabla de pagos quedó vacía.
- **API.** `npm test` compiló la API y ejecutó 36 pruebas, todas aprobadas. Incluye cálculo de cronogramas, mora, suspensión, reanudación, los 360 días, documentos y permisos.
- **Web.** `npm run build` y `npm run lint` finalizaron correctamente.
- **Integración HTTP.** Dos ejecuciones consecutivas de `npm run test:integracion-demo` con los casos ampliados aprobaron cartera, cinco sucursales, pago intersucursal, concurrencia idempotente, conflicto de clave, los tres medios, liquidación de la cuota, historial y roles.
- **Navegador.** Chrome verificó inicio de sesión, cartera y filtros, clientes, cronograma, pago intersucursal por Yape, comprobante en historial, impresión en PDF, diseño móvil de 390 px y resumen gerencial. Se simuló un capital de S/ 75 000 a 72 cuotas con fechas anterior y futura.
- **Recuperación de una operación.** Se registró y liquidó un préstamo de S/ 0,01 desde Chrome. Tras una pérdida simulada de conexión en la consulta posterior al cobro, la web confirmó el registro y permitió recuperar el único comprobante desde el historial.
- **Corte académico.** El caso 90000003 conservó S/ 80,00 de mora al 30 de diciembre. El 31 se agregó un día de mora sobre el capital que quedó tras los pagos. La API habitual de la demo quedó en el corte del 9 de diciembre.
- **Despliegue.** La portada pública y `/api/health` respondieron HTTP 200. El CORS autorizó el origen de Vercel y la web pública apunta al backend de Render. El diagnóstico público de PostgreSQL respondió HTTP 503. La publicación académica requiere servicios y base de datos de demostración identificados y acceso a sus paneles. [API de Render](https://sistema-prestamos-api-kr18.onrender.com/api/health), [diagnóstico de PostgreSQL](https://sistema-prestamos-api-kr18.onrender.com/api/health/db) y [web de Vercel](https://sistema-prestamos-xi.vercel.app/).
