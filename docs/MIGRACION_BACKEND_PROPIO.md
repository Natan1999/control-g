# Control G · Migración a backend propio

## Estado observado (2 de diciembre de 2026)

Origen identificado en Dokploy: proyecto **Producción / production**, servicio **supabase Control G**, nombre de Compose `produccin-supabase-yqio0g`. El servicio `supabase inngenios.co` es distinto y queda fuera del alcance. No se ha detenido, reconfigurado ni eliminado ningún contenedor ni volumen.

Inventario leído mediante consultas de solo lectura en PostgreSQL, sin mostrar datos personales ni secretos:

| Elemento | Origen |
|---|---:|
| PostgreSQL | 17.6 |
| PostGIS | 3.3.7 |
| Tamaño lógico de la base | 27 MB |
| Tablas públicas | 35 |
| Entidades | 4 |
| Cuentas de autenticación | 18 |
| Perfiles | 18 |
| Formularios | 14 |
| Respuestas | 627 |
| Factores MFA | 1 |
| Fotografías (`field-photos`) | 2 / 2.325.206 bytes declarados |
| Firmas (`signatures`) | 2 / 11.456 bytes declarados |
| Secretos en Vault | 0 |

Estos son recuentos de referencia, no un respaldo ni una comprobación de restauración. Volver a calcular al iniciar la ventana de corte. El servidor de origen contiene 13 contenedores (DB, Auth, REST, Storage, funciones, gateway y servicios auxiliares). El montaje de datos de DB observado es `/etc/dokploy/compose/produccin-supabase-yqio0g/files/volumes/db/data`; existe también el volumen nombrado `produccin-supabase-yqio0g_db-config`. Antes de borrar se deben inventariar los montajes de **todos** los contenedores del servicio, incluidos Storage y configuración. No ejecutar limpiezas globales de Docker.

Dokploy confirma que este servicio no tiene backups programados ni proveedor de respaldo habilitado. Se resolvió la transferencia inicial por Dokploy sin SSH: el 2 de diciembre se creó un nuevo Compose **Control G - Backend propio** (`produccin-control-g-backend-propio-0t076r`). El volcado lógico PostgreSQL completo de 1,2 MB y el archivo de Storage de 2,3 MB se copiaron a un volumen independiente `control-g-native-migration-archive-20261202`, ruta interna `/archive/rehearsal-20261202T2207Z.37D4jw`. El trabajo terminó con código 0, `source.dump: OK`, `storage.tar: OK` y `ARCHIVE_VERIFIED`. La copia se efectuó con montajes de origen de solo lectura y sin red. No se han expuesto datos, archivos o claves fuera del servidor. Esta copia es inicial: sigue pendiente restauración funcional, conciliación final bajo ventana controlada, recuperación de capturas offline y validación de clientes antes de retirar el origen.

## Arquitectura destino

### Restauración de ensayo ya realizada en Dokploy

En el nuevo Compose se inició PostgreSQL **17.12** con PostGIS 3.7, sin publicar puertos, y se desvincularon los montajes del servicio antiguo. Los secretos del propietario se generaron dentro de un volumen nuevo, no en Git ni en el chat. La base `control_g_rehearsal_20261202` recibió una restauración transaccional de los esquemas `public`, `auth` y `storage`, usando roles técnicos NOLOGIN y extensiones pgcrypto, citext, PostGIS y uuid-ossp en los esquemas correspondientes. `pg_restore` finalizó con `RESTORE_TRANSACTION_OK`.

Se verificaron 35 tablas públicas, 18 cuentas, 18 perfiles, 4 entidades, 14 formularios, 627 respuestas, 4 objetos de almacenamiento y 1 factor TOTP. Se conciliaron 40 tablas relevantes: las 38 tablas distintas de familias y respuestas produjeron un manifiesto SHA-256 idéntico; los 82 campos no generados de las dos tablas restantes coincidieron en una comparación por columna y las geometrías EWKB ordenadas coincidieron exactamente. La representación JSON de la fila completa de esas dos tablas varía entre el PostgreSQL original y el nuevo, por lo que se verificaron los valores y las geometrías independientemente. Se conservaron los 68 conjuntos de datos incluidos en los tres esquemas; los esquemas internos auxiliares de Supabase permanecen únicamente en el volcado completo de recuperación. Esta prueba no acredita todavía equivalencia operacional de la API ni una captura final posterior a la ventana de corte.

El despliegue del commit `ec14637d` añadió el volumen privado `control-g-native-storage-20261202`. El restaurador, sin red y con el archivo de migración montado en solo lectura, verificó ambas sumas, rechazó entradas de archivo inseguras, extrajo el contenido y ejecutó una comparación directa con el tar. Dokploy confirmó `STORAGE_RESTORED_VERIFIED regular_files=4` y código de salida 0. PostgreSQL y Node siguen saludables, los trabajos de archivo, identidad y almacenamiento terminaron en 0. El nuevo almacenamiento todavía no se ofrece por una API de archivos; el volumen no está expuesto al servicio público.

El nuevo código incluye la migración `002_restored_identity.sql` alternativa a 001 para el destino restaurado, que conserva los UUID y las claves foráneas de `auth.users` como tablas de PostgreSQL sin ejecutar Supabase Auth. Añade sesiones opacas, TOTP cifrado con AES-GCM, protección de repetición de códigos y una consulta explícita de formularios asignados, derivada de la sesión autenticada. El Compose `backend/docker/dokploy-native-stage.yml` se desplegó con éxito a partir de la rama `codex/control-g-native-backend` (commit `7631c32d`). El trabajo de inicialización salió con código 0 y confirmó 18 cuentas activas, un factor TOTP cifrado, independencia del origen, rol runtime sin acceso directo a `auth.users`, y gate de producción cerrado. PostgreSQL y la API están saludables. La comprobación HTTP desde el contenedor Node devolvió `live: 200 (ok)` y `ready: 503 (migration_pending)`, los resultados esperados de la API privada de ensayo. Las nueve pruebas del backend pasaron. No se ha cambiado el tráfico productivo.

Un solo repositorio y un Compose propio de Control G en Dokploy: frontend React construido desde el repositorio, proxy HTTPS, API Node.js/TypeScript, PostgreSQL 17 con PostGIS, almacenamiento privado persistente, trabajos programados y copias de seguridad probadas. El backend propio debe ser la única autoridad de autenticación y datos. El frontend y el cliente nativo no reciben credenciales de PostgreSQL ni secretos de proveedores. La base y el almacenamiento no se publican directamente a internet.

### Implementación inicial en este repositorio

`backend/` contiene un servicio Fastify/TypeScript separado, un Dockerfile, un Compose privado de ensayo y migración SQL inicial. Sus endpoints de autenticación usan sesiones opacas revocables, hash de token, cookies HttpOnly/Secure/SameSite, comprobación de origen, validación de entradas y limitación de solicitudes. El rol de ejecución no es administrador de PostgreSQL. En producción el servidor responde 503 a las rutas funcionales mientras no estén satisfechas todas las condiciones de migración. El factor MFA existente no se desactiva: las cuentas protegidas todavía no entran por contraseña sola.

No es aún el reemplazo funcional. La lectura de formularios asignados y la verificación de TOTP están implementadas pero requieren validación integral con los clientes; la escritura, el resto de recursos de negocio, servicio autenticado de archivos, recuperación, alta de usuarios y autenticación nativa siguen pendientes. No publicar este Compose como sitio productivo. `npm --prefix backend test` comprueba el contrato inicial con datos sintéticos; no constituye una prueba de equivalencia de la aplicación completa.

## Migración por etapas

### Avance 2 de diciembre: captura y frontend propio

El commit `51e5e9fd` incorpora el frontend de ensayo en el mismo Compose de Dokploy, con un proxy interno Nginx al API Node y sin publicar puertos. El despliegue procesó `003_capture_outbox.sql` en PostgreSQL de ensayo. El trabajo terminó con código 0 e informó `CAPTURE_TRANSACTION_VERIFIED`: una captura sintética con foto y coordenadas, repetida con el mismo identificador, generó exactamente una respuesta y una evidencia con bytes verificados; la coordinación de la entidad leyó la respuesta, otra entidad no, y las filas de prueba se revirtieron. Los contenedores PostgreSQL, API y frontend están saludables. Desde la red privada, el proxy devolvió `/login` HTTP 200, `/api/v1/health/live` HTTP 200 y `/api/v1/health/ready` HTTP 503 esperado. No se ha publicado ningún dominio ni habilitado el tráfico de producción.

El frontend y el código compartido de Capacitor pueden compilarse explícitamente con `VITE_CONTROL_G_BACKEND=native`. Para Android se requiere `VITE_CONTROL_G_NATIVE_API_URL` HTTPS (sin alterar el origen WebView/IndexedDB instalado). La sesión usa cookies, el paquete offline solo contiene datos autorizados y los registros se marcan como sincronizados únicamente tras un recibo válido; no existe retorno automático a Supabase en esta modalidad. La prueba `tests/native-outbox.test.mjs` ejecuta el esquema IndexedDB real con un transporte sintético: pierde el acuse, recibe un acuse equivocado, reinicia y reintenta sin duplicar ni transmitir datos de otra cuenta. La compilación de assets Capacitor pasó; esto no equivale a un APK instalado y ensayado contra el servidor.

El despliegue `08474f3e` añadió la aprobación/rechazo/revisión por coordinación con auditoría y apertura autenticada de evidencias nuevas. El ensayo incluyó lectura de los bytes, aprobación, recuento del dashboard y denegaciones de lectura/revisión entre entidades. El despliegue `3a023d7d` importó también las cuatro evidencias históricas desde el volumen verificado, mantuvo sus rutas y comprobó los dos manifiestos originales, propietarios y tamaños. El trabajo de Dokploy registró `LEGACY_EVIDENCE_IMPORTED` con cuatro archivos y `CAPTURE_TRANSACTION_VERIFIED` (código 0); el frontend, API y PostgreSQL siguen saludables en la red privada.

### Prueba real del APK aislado

Se construyó con Java 21, Gradle 8.14.3 y SDK 36 un APK de ensayo con identificador `com.drandigital.controlg.nativeqa` (14 MB, versión `2.20.1-nativeqa`, SHA-256 `95b93574e193ee4e35cf350f05a9bbdc364cb9bc22f7767c0638e2a880ccb279`). El build unitario y `assembleDebug` finalizaron correctamente. Este paquete no sustituye al de producción. `scripts/build-native-qa.sh` usa el servidor de prueba `backend/scripts/native-qa-server.ts` en loopback con datos exclusivamente ficticios; el release no admite el modo de transporte local HTTP. Se verificó en un emulador temporal Android 36: inicio directamente en login, sesión por la API Node, instrumento asignado descargado, desconexión real de Wi-Fi y datos, entrada de texto, captura con cámara virtual, GPS ficticio, guardado con dos pendientes (respuesta y foto), cierre y reapertura offline con los dos pendientes conservados, reconexión y sincronización automática. El servidor confirmó `QA_CAPTURE_RECEIVED` con `total:1`, `media:1`, `coordinates:true`; el APK mostró `Sincronizado`. Pruebas visuales en `entregables/native-backend-qa/`. El emulador y servidor temporal se cerraron, se liberó el AVD de prueba y se restauraron los assets de construcción Android normales. El flujo de aplicación real fue contra el servidor local de ensayo, no contra la URL de producción; la transacción y permisos del PostgreSQL real se validaron por separado.

Nathan confirmó el 2 de diciembre que no hay APK instalados por el momento. Esto permite planificar el corte sin esperar colas de una flota activa; aún hay que conciliar los registros nuevos en el origen y habilitar todos los contratos de la web y las integraciones. El backend pasó once pruebas automatizadas; la suite previa del frontend pasó 189 pruebas, más la nueva prueba de outbox. El árbol productivo del frontend presenta ocho avisos del registro npm (cero críticos), por lo que se requiere revisión y actualización con regresión antes de publicación. El gate permanece cerrado. Pendientes: los contratos de administración, actividades heredadas, demás escrituras, GIS, IA, CMS/SEO, recuperación y enrolamiento MFA, pruebas integrales contra el dominio TLS del backend propio y conciliación del último cambio. La eliminación sigue condicionada a esas verificaciones y a disponer de una copia recuperable.

1. **Respaldo y ensayo de restauración.** Crear un destino independiente con nombres nuevos y secretos nuevos. Obtener `pg_dump` consistente de las tablas de negocio y esquema, exportar los registros de autenticación necesarios y copiar los bytes de Storage por un canal privado. Guardar copias cifradas fuera del servicio original, verificar SHA-256 y restaurar en destino desechable. No enviar hashes ni archivos personales al repositorio. Eliminar credenciales antiguas conocidas fuera del entorno seguro después del corte.
2. **Adaptación del modelo SQL.** Conservar IDs, claves foráneas, fechas, versiones e índices espaciales. Revisar todas las funciones SQL y 67 políticas declaradas en migraciones, especialmente las que dependen de `auth.uid()`, `auth.jwt()`, roles, `storage.foldername()` y funciones SECURITY DEFINER. Sustituirlas por identidad validada por el servidor, políticas de PostgreSQL y autorizaciones explícitas. Migrar las tablas reales, incluidas las no representadas por las migraciones originales. No aplicar a ciegas semillas sobre datos importados. Verificar extensiones, triggers, grants y constraints.
3. **Identidad.** Importar hashes bcrypt y UUID sin cambiar contraseñas en claro. `npm --prefix backend run import:accounts -- --confirm=IMPORT_INTO_EMPTY_CONTROL_G_TARGET` permite importar cuentas a una base nueva con el esquema inicial: exige `SOURCE_DATABASE_URL` y `TARGET_DATABASE_URL` privados, destino vacío y nombre de DB Control G. Todavía solo conserva la exigencia de MFA, no el secreto ni el desafío; éstos requieren migración segura o enrolamiento verificado. Revocar sesiones y enlaces de recuperación antiguos al corte. Implementar TOTP, protección de intentos distribuida, renovación y revocación, recuperación por email y gestión de roles. Probar las 18 cuentas sin exponer contraseñas.
4. **API de negocio y archivos.** Crear recursos versionados para entidades, usuarios, familias, asignaciones, formularios, flujo editorial, respuestas, sincronización idempotente, evidencias privadas, jurisdicciones, GIS, analítica, blog, auditoría, retención, ArcGIS y cuota de IA. Reutilizar reglas y contratos actuales, no exponer consultas SQL arbitrarias ni claves administrativas. Mantener autorización por entidad y rol en cada lectura/escritura. Migrar también los cuatro archivos con sus rutas lógicas e integridad comprobada; nunca confiar en los recuentos del bucket como prueba de bytes.
5. **Frontend y APK.** Reemplazar las dependencias de Supabase en `src/lib/auth.ts`, `src/lib/backend.ts`, `src/lib/supabase.ts`, módulos GIS, MFA, recuperación, blog y rutas `/api`. Adaptar jobs y APIs IA. Conservar IndexedDB, IDs de cola, permisos y caché asociados al propietario; preservar los registros offline que aún no han llegado al servidor. Publicar y verificar nueva versión Android, incluyendo una ruta de continuidad para APK antiguas o una actualización controlada del parque instalado. No retirar el endpoint antiguo si sigue siendo necesario para recuperar una cola pendiente.
6. **Ensayos y corte.** Verificar recuentos exactos y contenido de cada tabla bajo snapshot; `npm --prefix backend run compare:public` compara tablas públicas mediante huellas de filas sin imprimir sus valores. Una discrepancia de versión PostGIS debe investigarse; no marcarla aprobada automáticamente. Verificar por separado identidad, MFA, archivos, integraciones y casos de permisos (admin, coordinación, apoyo, campo, aislamiento entre organizaciones). Ensayar carga, captura offline con foto/firma/GPS, reinicio del dispositivo y sincronización posterior sin duplicados. Definir una ventana de escritura controlada y captura de deltas para que no falten registros recientes. Validar DNS, TLS, `/api/v1/health/ready`, entrada web y APK, sin devolver secretos ni datos reales en registros.
7. **Retirada.** Solo después de confirmar todos los puntos y comprobar una copia recuperable independiente, cambiar el tráfico al nuevo Compose. Identificar por etiqueta/proyecto los contenedores, redes, volúmenes nombrados y bind mounts exclusivamente de `produccin-supabase-yqio0g`. Retirar el servicio completo y sus archivos exclusivos mediante Dokploy y administración autorizada. Verificar que no queden sus contenedores, volúmenes, rutas de datos ni secretos configurados; comprobar que Supabase de inngenios.co y las demás aplicaciones siguen funcionando. La copia de recuperación del nuevo backend no pertenece a la instancia vieja y debe conservarse bajo política de retención acordada.

## Comandos de preparación

```sh
npm --prefix backend ci
npm --prefix backend test
# Ejecutar con conexiones privadas autorizadas, sin pegar credenciales en Git:
npm --prefix backend run inventory
# Después de importar los datos públicos en un destino aislado:
npm --prefix backend run compare:public
```

El entorno de ensayo `backend/compose.staging.yml` requiere una imagen PostgreSQL 17/PostGIS revisada y fijada por digest, contraseña independiente del propietario, contraseña runtime, URL runtime y origen HTTPS. No publica puertos. El script de inicialización de roles se ejecuta únicamente en el nuevo volumen vacío. No se ha ejecutado aún el Compose ni la importación de producción.

## Criterio final

No confundir una API que inicia con una migración terminada. El criterio es que web y Android funcionen con el backend propio, incluidas todas las cuentas, evidencias, módulos y registros pendientes, con datos conciliados y seguridad probada. Hasta entonces conservar el origen y no ejecutar `Fresh Volumes`, eliminación de Compose ni limpieza global.
