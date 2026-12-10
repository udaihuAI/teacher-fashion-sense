const cors = (origin, env) => {
  const allowed = (env.ALLOWED_ORIGIN || "").split(",").map(x => x.trim());
  const h = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  if (origin && (allowed.includes(origin) || allowed.includes("*"))) {
    h.set("access-control-allow-origin", allowed.includes("*") ? "*" : origin);
    h.set("vary", "Origin");
    h.set("access-control-allow-headers", "Content-Type, Authorization");
    h.set("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
  }
  return h;
};
const out = (data, status, origin, env) => new Response(JSON.stringify(data), { status: status || 200, headers: cors(origin, env) });
const allowedCollections = ["history", "battles", "config"];
function parsePath(path) {
  const p = String(path || "").split("/");
  return p.length === 2 && allowedCollections.includes(p[0]) && p[1] ? { collection: p[0], id: p[1] } : null;
}
async function handle(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin") || "";
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin, env) });
  if (url.pathname === "/api/health") return out({ ok: true, service: "jyunya-fashion-api" }, 200, origin, env);
  if (url.pathname === "/api/login" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    if (!env.APP_PASSWORD) return out({ error: "APP_PASSWORDが未設定です" }, 503, origin, env);
    if (body.password !== env.APP_PASSWORD) return out({ error: "パスワードが違います" }, 401, origin, env);
    return out({ token: env.APP_PASSWORD }, 200, origin, env);
  }
  const token = (request.headers.get("Authorization") || "").replace("Bearer ", "");
  if (!env.APP_PASSWORD || token !== env.APP_PASSWORD) return out({ error: "ログイン期限切れ、または認証エラーです" }, 401, origin, env);
  if (url.pathname === "/api/session") return out({ ok: true }, 200, origin, env);

  if (url.pathname === "/api/claude" && request.method === "POST") {
    if (!env.ANTHROPIC_API_KEY || !env.DB) return out({ error: "Claude APIキーまたはD1の設定がありません" }, 503, origin, env);
    const raw = await request.text();
    if (raw.length > 8 * 1024 * 1024) return out({ error: "画像が大きすぎます" }, 413, origin, env);
    const body = JSON.parse(raw);
    if (typeof body.prompt !== "string" || body.prompt.length > 50000) return out({ error: "プロンプトが不正です" }, 400, origin, env);
    const images = Array.isArray(body.images) ? body.images : [];
    if (images.length > 3) return out({ error: "画像は3枚までです" }, 400, origin, env);
    const content = [{ type: "text", text: body.prompt }];
    for (const img of images) {
      if (!img || typeof img.data !== "string") return out({ error: "画像データが不正です" }, 400, origin, env);
      const media = ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(img.mediaType) ? img.mediaType : "image/jpeg";
      content.push({ type: "image", source: { type: "base64", media_type: media, data: img.data } });
    }
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("INSERT INTO usage (day,calls) VALUES (?,1) ON CONFLICT(day) DO UPDATE SET calls=calls+1").bind(day).run();
    const usage = await env.DB.prepare("SELECT calls FROM usage WHERE day=?").bind(day).first();
    if (usage && usage.calls > Number(env.DAILY_AI_LIMIT || 50)) return out({ error: "本日のAI利用上限に達しました" }, 429, origin, env);
    const api = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: env.CLAUDE_MODEL || "claude-sonnet-4-5-20250929", max_tokens: 8192, messages: [{ role: "user", content }] })
    });
    const result = await api.json().catch(() => ({}));
    if (!api.ok) return out({ error: result.error && result.error.message ? result.error.message : "Claude API error" }, 502, origin, env);
    let text = (result.content || []).filter(x => x.type === "text").map(x => x.text).join("\n").trim();
    if (text.startsWith("```")) text = text.slice(text.indexOf("\n") + 1, text.lastIndexOf("```")).trim();
    try { return out({ result: JSON.parse(text) }, 200, origin, env); }
    catch (_) { return out({ error: "Claudeの返答をJSONとして解析できませんでした" }, 502, origin, env); }
  }

  if (url.pathname === "/api/records" && request.method === "GET") {
    if (!env.DB) return out({ error: "D1が未接続です" }, 503, origin, env);
    const path = url.searchParams.get("path");
    if (path) {
      const p = parsePath(path);
      if (!p) return out({ error: "path不正" }, 400, origin, env);
      const row = await env.DB.prepare("SELECT data FROM records WHERE collection=? AND id=?").bind(p.collection, p.id).first();
      return out(row ? { exists: true, id: p.id, data: JSON.parse(row.data) } : { exists: false, id: p.id, data: null }, 200, origin, env);
    }
    const collection = url.searchParams.get("collection");
    if (!allowedCollections.includes(collection)) return out({ error: "collection不正" }, 400, origin, env);
    const direction = url.searchParams.get("direction") === "asc" ? "ASC" : "DESC";
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 200)));
    const rows = await env.DB.prepare("SELECT id,data FROM records WHERE collection=? ORDER BY CAST(json_extract(data,'$.createdAt') AS INTEGER) " + direction + " LIMIT ?").bind(collection, limit).all();
    return out({ docs: (rows.results || []).map(x => ({ id: x.id, data: JSON.parse(x.data) })) }, 200, origin, env);
  }
  if (url.pathname === "/api/records" && request.method === "POST") {
    if (!env.DB) return out({ error: "D1が未接続です" }, 503, origin, env);
    const body = await request.json();
    const p = parsePath(body.path);
    if (body.op !== "set" || !p || !body.data || typeof body.data !== "object") return out({ error: "保存データ不正" }, 400, origin, env);
    const data = JSON.stringify(body.data);
    if (data.length > 1500000) return out({ error: "保存データが大きすぎます" }, 413, origin, env);
    const now = Date.now();
    await env.DB.prepare("INSERT INTO records(collection,id,data,created_at,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at").bind(p.collection,p.id,data,Number(body.data.createdAt || now),now).run();
    return out({ ok: true }, 200, origin, env);
  }
  if (url.pathname === "/api/records" && request.method === "DELETE") {
    if (!env.DB) return out({ error: "D1が未接続です" }, 503, origin, env);
    const p = parsePath(url.searchParams.get("path"));
    if (!p) return out({ error: "path不正" }, 400, origin, env);
    await env.DB.prepare("DELETE FROM records WHERE collection=? AND id=?").bind(p.collection,p.id).run();
    return out({ ok: true }, 200, origin, env);
  }
  return out({ error: "Not found" }, 404, origin, env);
}
export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (e) { return out({ error: e.message || "Internal server error" }, 500, request.headers.get("Origin") || "", env); }
  }
};
