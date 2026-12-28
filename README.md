# API - Diego Lechona

API REST para la aplicación de gestión de calidad e inocuidad. Usa Node.js, Express, Sequelize y PostgreSQL en Neon.

## Asistencia biométrica web

La cámara se abre en el navegador (HTTPS o localhost). Una marcación envía una captura JPEG y el enrolamiento envía tres. Render procesa las capturas en memoria con YuNet/SFace y compara con las plantillas allí. El tráfico de cada operación incluye las imágenes, por lo que se debe considerar conectividad, CPU y latencia al probar el servicio. Desactive la captura de cuerpos en cualquier proxy externo o sistema de observabilidad. La aplicación guarda solo vectores cifrados con AES-256-GCM. Las fotos, pantallas y capturas reproducidas siguen siendo un riesgo: no existe detección de vida fiable. Las plantillas de la versión web anterior requieren reenrolamiento.

Configure el backend en Render como Web Service con runtime Docker y el `Dockerfile` del repositorio. Mantenga los modelos de `models/` en el contexto de compilación. El contenedor instala OpenCV y usa una sola inferencia simultánea por instancia. Valide memoria, arranque y latencia en staging antes de elegir el tamaño de instancia. Configure `DATABASE_URL`, `JWT_SECRET` y:

- `BIOMETRIC_ENCRYPTION_KEY`: exactamente 32 bytes aleatorios codificados en Base64. No reutilice `JWT_SECRET`.
- `BIOMETRIC_KEY_VERSION`: identificador no secreto, por ejemplo `v1`.
- `CORS_ORIGIN`: lista separada por comas con el dominio HTTPS exacto de Vercel y, solo si se necesita, orígenes locales. No use `*` en producción.

Conceda `Nómina > Marcar` a los lectores y `Nómina > Administrar biometría` únicamente al personal que enrola, reemplaza o retira plantillas. El enrolamiento exige aviso/autorización y verificación presencial documentada. Deben definirse con asesoría competente las bases legales, retención, atención de derechos e incidentes aplicables en Colombia; el software no garantiza cumplimiento normativo.

### Migración y recuperación en Neon

Use primero una rama de staging con el mismo esquema y un rol equivalente al de la API. En Windows CMD, desde el repositorio backend y con `DATABASE_URL` cargada en un entorno seguro:

```cmd
psql "%DATABASE_URL%" -X -v ON_ERROR_STOP=1 -f migrations/010_payroll_biometrics_up.sql
```

Antes de repetir en producción, genere un respaldo con la URL directa de Neon y `pg_dump --format=custom --file=nomina-pre-010.dump` usando una conexión suministrada por variables de entorno de PostgreSQL. Guarde el respaldo cifrado y la clave biométrica por separado. Verifique el archivo con `pg_restore --list nomina-pre-010.dump` y ensaye una restauración en una base aislada con `pg_restore --exit-on-error --no-owner --no-privileges --dbname="%RESTORE_DATABASE_URL%" nomina-pre-010.dump`. Compruebe conteos de empleados y marcaciones y verifique lectura y escritura con el rol de la aplicación. Use `\d+ public.payroll_biometric_templates`, `\d+ public.payroll_biometric_audit` y `\d+ public.attendance_marks` para revisar índices y restricciones.

La reversión elimina plantillas, auditoría y columnas biométricas de marcación. Si necesita revertir el código, conserve la migración aplicada mientras decide cómo recuperar los datos. Ejecute el SQL de reversión solo tras verificar el respaldo. La migración no cambia triggers ni permisos.

## Control de salidas

El módulo usa las tablas `dispatch_products`, `dispatch_presentations`, `dispatches` y `dispatch_items`. Antes de desplegar una versión que incluya el módulo:

1. Genera un backup verificable de Neon.
2. Ejecuta `migrations/001_control_salidas_up.sql` una sola vez mediante el SQL Editor de Neon o `psql` dentro de una ventana de mantenimiento.
3. Comprueba que la transacción finalizó y luego despliega backend y frontend.
4. Crea el catálogo comercial desde la interfaz con una cuenta `super`.

El script `001_control_salidas_down.sql` es una reversión destructiva y solo debe utilizarse después de exportar las cuatro tablas. El arranque conserva `sequelize.sync()` por compatibilidad con la instalación existente; la migración explícita debe ejecutarse primero en producción para aplicar restricciones e índices de forma controlada.

Permisos: todos los usuarios autenticados pueden registrar y consultar salidas. Solo `super` recibe costos, indicadores, administración de productos y la operación de anulación. Los precios y costos se recalculan en el servidor y cada alta usa una clave de idempotencia.

## Requisitos

- Node.js 20 o superior
- Una base de datos PostgreSQL accesible (por ejemplo, Neon)

## Configuración local

1. Instala las dependencias:

   ```powershell
   npm install
   ```

2. Copia `.env.example` como `.env` y configura `DATABASE_URL`. Define también un `JWT_SECRET` aleatorio de al menos 32 bytes y `CORS_ORIGIN` con el origen del frontend.
3. Si la base está vacía y aún no existen las cuentas iniciales, aprovisiónalas una sola vez:

   ```powershell
   npm run create-users
   ```

   El comando muestra las contraseñas generadas solo al crear las cuentas. Guárdalas de forma segura.
4. Inicia el servidor en desarrollo:

   ```powershell
   npm run dev
   ```

La API escucha en `https://backdiegolechona-1.onrender.com` por defecto. Para producción usa `npm start`; la plataforma debe proporcionar `DATABASE_URL`, `JWT_SECRET` y `CORS_ORIGIN`. El pool PostgreSQL usa por defecto un máximo de cinco conexiones por instancia; `DB_POOL_MAX`, `DB_POOL_MIN`, `DB_POOL_ACQUIRE_MS` y `DB_POOL_IDLE_MS` permiten ajustarlo dentro de límites validados. Considera todas las instancias del backend al fijar el total de conexiones permitido por el proveedor. No publiques el archivo `.env`.

Para medir una publicación sin exponer sentencias SQL ni parámetros, activa opcionalmente `LOG_HTTP_TIMING=true` y/o `LOG_DB_TIMING=true` en la plataforma. Los logs HTTP omiten la query string; las respuestas incluyen `Server-Timing` para solicitudes normales. Estas métricas describen solo el tiempo observado por la API/Sequelize, no el tiempo total percibido por el navegador.

Ejecuta las pruebas unitarias de reglas/validadores con `npm test` desde `server/`; no requieren conexión a la base de datos.

## Consultas paginadas

Los listados de recursos siguen siendo compatibles con clientes antiguos. Para paginar un recurso, envía `page` y `limit`; el límite máximo por respuesta es 100. Por ejemplo:

```text
GET /api/modules/agua/records?month=2026-10&format=ID_FORMATO&page=1&limit=10
```

La respuesta paginada contiene `items`, `total`, `page`, `pageSize` y `pages`. La interfaz usa esta ruta para consultar solo la página visible de registros. Los registros nuevos deben pertenecer al mes de trabajo seleccionado.

Los campos `Cumple / No cumple` pueden configurarse con una hora opcional. Al diligenciar el formato, la hora se captura como `HH:mm` y se guarda por nombre de punto en `records.times` (JSONB), separada de `records.vals`; los registros anteriores se sirven con el objeto vacío por defecto y no requieren cambios. El arranque del servidor agrega esta columna de forma idempotente.

## Autenticación

`GET /api/health` y `POST /api/auth/login` son públicos. Los demás endpoints requieren un JWT en el encabezado `Authorization: Bearer <token>`. Los tokens vencen en 8 horas.

Roles disponibles:

- `super`: administra todas las cuentas y puede asignar cualquier rol.
- `user_admin`: crea y desactiva usuarios normales.
- `user`: accede a los módulos de calidad.

## Endpoints principales

Todos usan el prefijo `/api`:

- `GET /health`: verifica la conexión a PostgreSQL.
- `POST /auth/login`, `GET /auth/me`: autenticación y cuenta actual.
- `GET`, `POST /auth/users`; `PATCH /auth/users/:id/status`: gestión de cuentas según el rol.
- `GET /bootstrap`: metadatos, maestros y formatos para iniciar la interfaz.
- `GET /modules`, `/modules/:moduleId?month=AAAA-MM`: programas y sus recursos; al abrir un programa, la interfaz solicita solo los registros del mes seleccionado.
- `/modules/:moduleId/{documents,formats,records,schedules,actions}`: operaciones de recursos de cada programa. Los listados de documentos no incluyen los adjuntos; `GET /modules/:moduleId/documents/:id` obtiene un archivo individual.
- `GET`, `POST`, `DELETE /masters/:category`: datos maestros.
- `GET /reports`, `/trace`, `/backup`: informes, trazabilidad y descarga opcional de copia JSON. No hay endpoints para subir o restaurar backups.

Al arrancar, Sequelize sincroniza los modelos y carga los formatos iniciales si faltan.
