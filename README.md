# SECRETARY

Plataforma personal modular compuesta por Telegram Bot, Telegram Mini App (Workspace) y portales públicos multi-tenant.

## Arquitectura

- Cloudflare Workers: API Serverless y webhook de Telegram.
- D1: usuarios, workspaces, proyectos, conversaciones, memoria, tareas, portales y operaciones.
- Durable Objects: sesiones temporales con expiración.
- R2: archivos y multimedia.
- Telegram Bot API: interacción mediante webhook.

## Estructura inicial

- `src/index.ts`: Worker, webhook, rutas públicas y Durable Object de sesiones.
- `migrations/0001_initial.sql`: esquema inicial de datos.
- `webapp/index.html`: primera interfaz del Workspace.
- `wrangler.toml`: bindings Cloudflare.

## Configuración requerida

1. Crear una base D1 llamada `secretary-db`.
2. Crear un bucket R2 llamado `secretary-files`.
3. Sustituir el placeholder `database_id` en `wrangler.toml`.
4. Configurar secretos:
   - `BOT_TOKEN`
   - `TELEGRAM_WEBHOOK_SECRET`
   - `OWNER_TELEGRAM_IDS` (IDs numéricos separados por coma)
5. Variables no secretas opcionales (`[vars]` en `wrangler.toml`): `WEBAPP_URL` y `PUBLIC_PORTAL_URL` (https). Sin ellas, `/start` y `/workspace` responden solo texto, sin botones con URL placeholder.
6. Aplicar migraciones: `npm run db:remote`.
7. Desplegar: `npm run deploy`.
8. Configurar el webhook de Telegram hacia `/telegram/webhook`, usando el mismo secreto.

## Seguridad

- No guardar tokens ni claves API en el repositorio.
- Los secretos se configuran con `wrangler secret put`.
- Los portales solo exponen datos publicados.
- Las operaciones privadas deben exigir autenticación y autorización en el servidor.
- Las sesiones Durable Objects tienen TTL y expiración automática.

## Estado

Scaffold inicial. La autenticación WebApp completa, el motor multi-proveedor, agentes, editor visual, pedidos y pagos requieren sus siguientes módulos de implementación.