export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  FILES: R2Bucket;
  SESSIONS: DurableObjectNamespace;
  BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_WEBHOOK_PATH?: string;
  APP_ENV?: string;
  OWNER_TELEGRAM_IDS?: string;
  WEBAPP_URL?: string;
  PUBLIC_PORTAL_URL?: string;
}

type TelegramUpdate = {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type?: string };
    from?: { id: number; username?: string; first_name?: string; last_name?: string };
    text?: string;
  };
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });

function corsHeaders(origin: string | null): HeadersInit {
  return {
    "access-control-allow-origin": origin ?? "null",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
    "vary": "Origin"
  };
}

async function telegram(method: string, payload: Record<string, unknown>, token: string) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error(`Telegram API ${method} failed: ${response.status}`);
  return response.json();
}

async function sendMessage(chatId: number, text: string, token: string, replyMarkup?: unknown) {
  return telegram("sendMessage", {
    chat_id: chatId,
    text,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {})
  }, token);
}

function httpsUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.hostname.toLowerCase().includes("replace_with") ? url.toString() : null;
  } catch {
    return null;
  }
}

async function isAllowed(env: Env, telegramId: string): Promise<boolean> {
  const ownerIds = (env.OWNER_TELEGRAM_IDS ?? "").split(",").map(v => v.trim()).filter(Boolean);
  if (ownerIds.includes(telegramId)) return true;
  const row = await env.DB.prepare(
    "SELECT id FROM users WHERE telegram_id = ? AND status = 'active' AND role IN ('owner','admin','private_user') LIMIT 1"
  ).bind(telegramId).first();
  return Boolean(row);
}

async function handleTelegramUpdate(update: TelegramUpdate, env: Env) {
  const message = update.message;
  if (!message?.text || !message.from) return;
  const chatId = message.chat.id;
  const isPrivate = message.chat.type === "private";
  const telegramId = String(message.from.id);
  const text = message.text.trim();
  const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();

  if (command === "/start") {
    const allowed = await isAllowed(env, telegramId);
    const greeting = allowed
      ? "SECRETARY está listo. Abre tu Workspace para administrar tu asistente."
      : "SECRETARY: el acceso privado requiere autorización. Puedes consultar los portales públicos desde sus enlaces.";
    const webAppUrl = httpsUrl(env.WEBAPP_URL);
    const portalUrl = httpsUrl(env.PUBLIC_PORTAL_URL);
    const keyboard = allowed && webAppUrl && isPrivate
      ? { inline_keyboard: [[{ text: "Abrir SECRETARY WORKSPACE", web_app: { url: webAppUrl } }]] }
      : !allowed && portalUrl
        ? { inline_keyboard: [[{ text: "Consultar portal público", url: portalUrl }]] }
        : undefined;
    await sendMessage(chatId, greeting, env.BOT_TOKEN, keyboard);
    return;
  }

  if (!(await isAllowed(env, telegramId))) {
    // In groups stay silent instead of answering every message from strangers.
    if (isPrivate) await sendMessage(chatId, "No tienes autorización para utilizar las funciones privadas de SECRETARY.", env.BOT_TOKEN);
    return;
  }

  if (command === "/help") {
    await sendMessage(chatId, "Comandos disponibles:\n/start — Inicio\n/help — Ayuda\n/workspace — Abrir Workspace", env.BOT_TOKEN);
    return;
  }

  if (command === "/workspace") {
    const webAppUrl = httpsUrl(env.WEBAPP_URL);
    await sendMessage(
      chatId,
      webAppUrl ? "Abre tu espacio de trabajo:" : "El Workspace aún no tiene URL pública configurada (WEBAPP_URL).",
      env.BOT_TOKEN,
      webAppUrl && isPrivate ? { inline_keyboard: [[{ text: "Abrir Workspace", web_app: { url: webAppUrl } }]] } : undefined
    );
    return;
  }

  await sendMessage(chatId, "He recibido tu mensaje. El motor de IA y los agentes se incorporarán en el siguiente bloque de implementación.", env.BOT_TOKEN);
}

async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const supplied = request.headers.get("x-telegram-bot-api-secret-token");
  if (!env.TELEGRAM_WEBHOOK_SECRET || supplied !== env.TELEGRAM_WEBHOOK_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }
  let update: TelegramUpdate;
  try {
    update = await request.json<TelegramUpdate>();
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  try {
    await handleTelegramUpdate(update, env);
  } catch (error) {
    // Ack the update so Telegram does not retry it in a loop; the failure
    // stays visible in Worker logs instead of becoming a silent retry storm.
    console.error("telegram update failed", error instanceof Error ? error.message : String(error));
  }
  return new Response("ok");
}

async function handlePublicPortal(path: string, env: Env): Promise<Response> {
  const match = path.match(/^\/api\/public\/portals\/([a-z0-9-]+)$/i);
  if (!match) return json({ error: "Not found" }, 404);
  const portal = await env.DB.prepare(
    "SELECT id, name, slug, description, theme_json, settings_json FROM portals WHERE slug = ? AND status = 'published' LIMIT 1"
  ).bind(match[1]).first();
  if (!portal) return json({ error: "Portal not found" }, 404);
  const sections = await env.DB.prepare(
    "SELECT id, section_type, title, content_json, position FROM portal_sections WHERE portal_id = ? AND visible = 1 ORDER BY position ASC"
  ).bind(portal.id).all();
  const items = await env.DB.prepare(
    "SELECT id, item_type, name, slug, description, price_minor, currency, media_json, attributes_json FROM catalog_items WHERE portal_id = ? AND status = 'published' ORDER BY name ASC"
  ).bind(portal.id).all();
  return json({ portal, sections: sections.results, catalog: items.results });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });

    if (url.pathname === "/health") {
      return json({ ok: true, service: "secretary-bot-12", environment: env.APP_ENV ?? "unknown" });
    }

    const webhookPath = env.TELEGRAM_WEBHOOK_PATH ?? "/telegram/webhook";
    if (url.pathname === webhookPath && request.method === "POST") {
      return handleWebhook(request, env);
    }

    if (url.pathname.startsWith("/api/public/") && request.method === "GET") {
      const response = await handlePublicPortal(url.pathname, env);
      const headers = new Headers(response.headers);
      Object.entries(corsHeaders(origin)).forEach(([key, value]) => headers.set(key, value));
      return new Response(response.body, { status: response.status, headers });
    }

    return env.ASSETS.fetch(request);
  }
};

export class SecretarySession {
  private state: DurableObjectState;
  constructor(state: DurableObjectState) { this.state = state; }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/session") {
      const body = await request.json<{ userId: string; data: unknown; ttlSeconds?: number }>();
      if (!body.userId) return json({ error: "userId required" }, 400);
      const ttl = Math.min(Math.max(body.ttlSeconds ?? 3600, 60), 86400);
      const expiresAt = Date.now() + ttl * 1000;
      await this.state.storage.put("session", { userId: body.userId, data: body.data, expiresAt });
      await this.state.storage.setAlarm(expiresAt);
      return json({ ok: true, expiresAt });
    }
    if (request.method === "GET" && url.pathname === "/session") {
      const session = await this.state.storage.get<{ userId: string; data: unknown; expiresAt: number }>("session");
      if (!session || session.expiresAt <= Date.now()) {
        await this.state.storage.deleteAll();
        return json({ session: null });
      }
      return json({ session });
    }
    if (request.method === "DELETE" && url.pathname === "/session") {
      await this.state.storage.deleteAll();
      return json({ ok: true });
    }
    return json({ error: "Not found" }, 404);
  }

  async alarm(): Promise<void> {
    const session = await this.state.storage.get<{ expiresAt: number }>("session");
    if (session && session.expiresAt <= Date.now()) await this.state.storage.deleteAll();
  }
}