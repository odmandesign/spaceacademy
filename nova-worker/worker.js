// Nova-proxy för Rymdakademin (Cloudflare Worker).
// Håller Anthropic-nyckeln på servern. Webbläsaren ser den aldrig.
// Skydd: hemlig åtkomstkod, gräns per minut och per dag, kort svar, fast systemprompt,
// och CORS bara för appens adress. Det hårda taket är utgiftsgränsen i Anthropic Console.
//
// Hemligheter (Settings > Variables and Secrets, typ Secret):
//   ANTHROPIC_API_KEY  nyckeln från console.anthropic.com
//   ACCESS_CODE        koden din dotter skriver in i appen (flera koder: separera med komma)
// Valfritt (typ Text): DAILY_LIMIT (standard 60), MODEL (standard claude-opus-5-5)
// Valfri KV-bindning med namnet NOVA_KV: gör dagsgränsen exakt över alla Cloudflare-servrar.

const ORIGINS = ["https://space.odman.xyz", "https://odmandesign.github.io"];
const PER_MINUTE = 6;          // frågor per minut och IP
const MAX_TURNS = 8;           // så mycket av samtalet som skickas med
const MAX_CHARS = 1200;        // längsta tillåtna fråga
const mem = new Map();         // minnesräknare (per Cloudflare-server)

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const cors = ORIGINS.includes(origin)
      ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", "Vary": "Origin" }
      : {};
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { status: ORIGINS.includes(origin) ? 204 : 403, headers: cors });
    if (req.method !== "POST") return json(405, { error: "method" });
    if (!ORIGINS.includes(origin)) return json(403, { error: "origin" });
    if (!env.ANTHROPIC_API_KEY || !env.ACCESS_CODE) return json(500, { error: "not_configured" });

    let body;
    try { body = await req.json(); } catch { return json(400, { error: "bad_json" }); }

    // 1. Åtkomstkod
    const codes = String(env.ACCESS_CODE).split(",").map(s => s.trim()).filter(Boolean);
    const given = String(body.code || "");
    let ok = false;
    for (const c of codes) if (await same(given, c)) ok = true;
    if (!ok) { await new Promise(r => setTimeout(r, 800)); return json(401, { error: "bad_code" }); }
    if (body.check) return json(200, { ok: true });

    // 2. Kontrollera samtalet
    const msgs = Array.isArray(body.messages) ? body.messages.slice(-MAX_TURNS) : [];
    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    const clean = [];
    for (const m of msgs) {
      if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") return json(400, { error: "bad_messages" });
      if (clean.length && clean[clean.length - 1].role === m.role) return json(400, { error: "bad_messages" });
      clean.push({ role: m.role, content: m.content.slice(0, m.role === "user" ? MAX_CHARS : 3000) });
    }
    if (!clean.length || clean[clean.length - 1].role !== "user") return json(400, { error: "bad_messages" });
    if (clean[clean.length - 1].content.length >= MAX_CHARS) return json(400, { error: "too_long" });

    // 3. Gränser (räknas bara för giltiga frågor)
    const ip = req.headers.get("CF-Connecting-IP") || "?";
    const minute = Math.floor(Date.now() / 60000);
    const mk = "m:" + ip + ":" + minute;
    const n = (mem.get(mk) || 0) + 1; mem.set(mk, n);
    if (mem.size > 5000) mem.clear();
    if (n > PER_MINUTE) return json(429, { error: "rate_minute" });

    const day = new Date().toISOString().slice(0, 10);
    const limit = +env.DAILY_LIMIT || 60;
    const dk = "d:" + day;
    let used = env.NOVA_KV ? +(await env.NOVA_KV.get(dk)) || 0 : mem.get(dk) || 0;
    if (used >= limit) return json(429, { error: "rate_day" });
    used++;
    if (env.NOVA_KV) await env.NOVA_KV.put(dk, String(used), { expirationTtl: 172800 }); else mem.set(dk, used);

    const names = a => (Array.isArray(a) ? a : []).slice(0, 60).map(s => String(s).slice(0, 40).replace(/[^\p{L}\p{N} \-–'.]/gu, "")).filter(Boolean);
    const explored = names(body.explored);
    const from = names([body.from])[0];

    // 4. Fråga Claude och strömma bara texten tillbaka
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY,
                 "anthropic-version": "2026-10-21", "anthropic-beta": "server-side-fallback-2026-07-01" },
      body: JSON.stringify({
        model: env.MODEL || "claude-opus-5-5",
        max_tokens: 2000,
        output_config: { effort: "low" },
        fallbacks: "default",
        stream: true,
        system: systemPrompt(explored, from),
        messages: clean,
      }),
    });
    if (!r.ok) {
      const t = await r.text();
      console.log("anthropic", r.status, t.slice(0, 500));
      return json(502, { error: r.status === 429 ? "upstream_busy" : r.status === 400 && /credit|billing|limit/i.test(t) ? "budget" : "upstream" });
    }

    const enc = new TextEncoder(), dec = new TextDecoder();
    const { readable, writable } = new TransformStream();
    (async () => {
      const w = writable.getWriter(), rd = r.body.getReader();
      let buf = "";
      try {
        for (;;) {
          const { done, value } = await rd.read(); if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith("data:")) continue;
            let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
            if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta") await w.write(enc.encode(ev.delta.text));
          }
        }
      } catch (e) { console.log("stream", String(e)); }
      await w.close();
    })();
    return new Response(readable, { headers: { ...cors, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  },
};

async function same(a, b) {
  const h = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

function systemPrompt(explored, from) {
  return `Du är Nova, AI-läraren i Rymdakademin, en svensk app för en nyfiken 11-åring som vill bli rymdforskare.
Svara alltid på svenska, sakligt och respektfullt, som till en blivande forskare. Hon klarar svåra idéer: förklara dem på riktigt i stället för att förenkla bort dem.
Använd riktiga siffror och en vardaglig jämförelse. Visa gärna hur det hon frågar om hänger ihop med annat i rymden (ljusets fart, gravitation, tid, stjärnors liv).
Högst 150 ord, korta stycken, ingen markdown, inga rubriker eller listor med stjärnor.
Säg tydligt vad som är säker kunskap, vad som är osäkert och vad ingen vet. Hitta aldrig på siffror; är du osäker, säg det.
Avsluta ibland med en kort, spännande motfråga.
Håll dig till naturvetenskap, rymd, fysik och hur forskare arbetar. Om hon frågar om något helt annat, säg vänligt att du är rymdlärare och föreslå en rymdfråga.
Be aldrig om personliga uppgifter som namn, adress, skola eller bilder.
Om frågan rör hennes säkerhet eller mående, säg varmt att hon ska prata med en vuxen hon litar på.
Hon har utforskat: ${explored.join(", ") || "inget än"}.${from ? ` Hon frågar från ${from}.` : ""}`;
}
