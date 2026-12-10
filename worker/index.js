const MODEL = "@cf/qwen/qwen3.8-27b";
const allowedCollections = ["history", "battles", "config"];

const cors = (origin, env) => {
  const allowed = (env.ALLOWED_ORIGIN || "").split(",").map(x => x.trim()).filter(Boolean);
  const h = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  if (origin && allowed.includes(origin)) {
    h.set("access-control-allow-origin", origin);
    h.set("vary", "Origin");
    h.set("access-control-allow-headers", "Content-Type, Authorization");
    h.set("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
  }
  return h;
};
const out = (data, status, origin, env) =>
  new Response(JSON.stringify(data), { status: status || 200, headers: cors(origin, env) });

function parsePath(path) {
  const p = String(path || "").split("/");
  return p.length === 2 && allowedCollections.includes(p[0]) && p[1]
    ? { collection: p[0], id: p[1] } : null;
}
function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64url(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(b, c => c.charCodeAt(0));
}
async function sign(payload, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload))));
}
async function issueToken(role, env) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify({ role, exp: Math.floor(Date.now()/1000) + 43200 })));
  return payload + "." + await sign(payload, env.AUTH_SECRET);
}
async function verifyToken(token, env) {
  if (!token || !env.AUTH_SECRET) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = await sign(parts[0], env.AUTH_SECRET);
  if (expected.length !== parts[1].length) return null;
  let diff = 0;
  for (let i=0;i<expected.length;i++) diff |= expected.charCodeAt(i) ^ parts[1].charCodeAt(i);
  if (diff) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(fromB64url(parts[0])));
    if (!p.exp || p.exp < Math.floor(Date.now()/1000) || !["admin","user"].includes(p.role)) return null;
    return p;
  } catch { return null; }
}
function parseModelText(result) {
  let value = result?.response
    ?? result?.choices?.[0]?.message?.content
    ?? result?.result
    ?? "";
  if (Array.isArray(value)) value = value.map(x => x.text || "").join("\n");
  let s = String(value).trim();
  if (s.startsWith("```")) s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(s);
}
async function handle(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin") || "";
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin, env) });
  if (origin && !(env.ALLOWED_ORIGIN || "").split(",").map(x=>x.trim()).includes(origin))
    return out({ error: "このサイトからのアクセスは許可されていません" }, 403, origin, env);

  if (url.pathname === "/api/health") {
    return out({ ok: true, service: "jyunya-fashion-api", ai: "Cloudflare Workers AI", model: MODEL }, 200, origin, env);
  }
  if (url.pathname === "/api/login" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    if (!env.APP_PASSWORD || !env.ADMIN_PASSWORD || !env.AUTH_SECRET)
      return out({ error: "APP_PASSWORD・ADMIN_PASSWORD・AUTH_SECRETの設定が必要です" }, 503, origin, env);
    let role = null;
    if (typeof body.password === "string" && body.password === env.ADMIN_PASSWORD) role = "admin";
    else if (typeof body.password === "string" && body.password === env.APP_PASSWORD) role = "user";
    if (!role) return out({ error: "パスワードが違います" }, 401, origin, env);
    return out({ token: await issueToken(role, env), isOwner: role === "admin", expiresIn: 43200 }, 200, origin, env);
  }

  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const session = await verifyToken(token, env);
  if (!session) return out({ error: "ログイン期限切れ、または認証エラーです。再ログインしてください。" }, 401, origin, env);
  if (url.pathname === "/api/session") return out({ ok: true, isOwner: session.role === "admin" }, 200, origin, env);

  if (url.pathname === "/api/claude" && request.method === "POST") {
    if (!env.AI || !env.DB) return out({ error: "Workers AIまたはD1の接続がありません" }, 503, origin, env);
    const raw = await request.text();
    if (raw.length > 7 * 1024 * 1024) return out({ error: "画像が大きすぎます（7MB以内にしてください）" }, 413, origin, env);
    let body;
    try { body = JSON.parse(raw); } catch { return out({ error: "リクエスト形式が不正です" }, 400, origin, env); }
    if (typeof body.prompt !== "string" || body.prompt.length > 30000) return out({ error: "プロンプトが不正です" }, 400, origin, env);
    const images = Array.isArray(body.images) ? body.images : [];
    if (images.length > 1) return out({ error: "画像は1回につき1枚までです" }, 400, origin, env);
    const content = [{ type: "text", text: body.prompt }];
    for (const img of images) {
      if (!img || typeof img.data !== "string" || img.data.length > 6_000_000) return out({ error: "画像データが不正または大きすぎます" }, 400, origin, env);
      const media = ["image/jpeg", "image/png", "image/webp"].includes(img.mediaType) ? img.mediaType : "image/jpeg";
      content.push({ type: "image_url", image_url: { url: "data:" + media + ";base64," + img.data } });
    }
    const day = new Date().toISOString().slice(0, 10);
    const usage = await env.DB.prepare("SELECT calls FROM usage WHERE day=?").bind(day).first();
    const limit = Math.max(1, Math.min(10, Number(env.DAILY_AI_LIMIT || 5)));
    if (usage && usage.calls >= limit) return out({ error: "本日のAI利用上限に達しました。無料枠を守るため、明日また試してください。" }, 429, origin, env);
    await env.DB.prepare("INSERT INTO usage (day,calls) VALUES (?,1) ON CONFLICT(day) DO UPDATE SET calls=calls+1").bind(day).run();

    let result;
    try {
      result = await env.AI.run(MODEL, {
        messages: [{ role: "user", content }],
        max_tokens: 1800,
        temperature: 0.2,
        stream: false,
        store: false,
        reasoning_effort: "low"
      });
    } catch (e) {
      return out({ error: "Workers AIの実行に失敗しました: " + (e.message || "モデルエラー") }, 502, origin, env);
    }
    try { return out({ result: parseModelText(result), model: MODEL }, 200, origin, env); }
    catch { return out({ error: "AIの返答をJSONとして読み取れませんでした。もう一度お試しください。" }, 502, origin, env); }
  }

  if (url.pathname === "/api/records" && request.method === "GET") {
    if (!env.DB) return out({ error: "D1が未接続です" }, 503, origin, env);
    const path = url.searchParams.get("path");
    if (path) {
      const p = parsePath(path);
      if (!p) return out({ error: "path不正" }, 400, origin, env);
      const row = await env.DB.prepare("SELECT data FROM records WHERE collection=? AND id=?").bind(p.collection,p.id).first();
      return out(row ? { exists:true,id:p.id,data:JSON.parse(row.data) } : { exists:false,id:p.id,data:null }, 200, origin, env);
    }
    const collection = url.searchParams.get("collection");
    if (!allowedCollections.includes(collection)) return out({ error: "collection不正" }, 400, origin, env);
    const direction = url.searchParams.get("direction") === "asc" ? "ASC" : "DESC";
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 200)));
    const rows = await env.DB.prepare("SELECT id,data FROM records WHERE collection=? ORDER BY CAST(json_extract(data,'$.createdAt') AS INTEGER) " + direction + " LIMIT ?").bind(collection,limit).all();
    return out({ docs:(rows.results||[]).map(x=>({id:x.id,data:JSON.parse(x.data)})) },200,origin,env);
  }
  if (url.pathname === "/api/records" && request.method === "POST") {
    if (!env.DB) return out({ error: "D1が未接続です" }, 503, origin, env);
    const body = await request.json().catch(()=>({}));
    const p = parsePath(body.path);
    if (body.op !== "set" || !p || !body.data || typeof body.data !== "object") return out({ error: "保存データ不正" },400,origin,env);
    const data = JSON.stringify(body.data);
    if (data.length > 1500000) return out({ error: "保存データが大きすぎます" },413,origin,env);
    const now = Date.now();
    await env.DB.prepare("INSERT INTO records(collection,id,data,created_at,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at").bind(p.collection,p.id,data,Number(body.data.createdAt||now),now).run();
    return out({ok:true},200,origin,env);
  }
  if (url.pathname === "/api/records" && request.method === "DELETE") {
    if (!env.DB) return out({ error: "D1が未接続です" },503,origin,env);
    const p = parsePath(url.searchParams.get("path"));
    if (!p) return out({error:"path不正"},400,origin,env);
    await env.DB.prepare("DELETE FROM records WHERE collection=? AND id=?").bind(p.collection,p.id).run();
    return out({ok:true},200,origin,env);
  }
  return out({error:"Not found"},404,origin,env);
}
export default {
  async fetch(request, env) {
    try { return await handle(request,env); }
    catch (e) { return out({error:e.message||"Internal server error"},500,request.headers.get("Origin")||"",env); }
  }
};