// One shared copy of ticks and ratings. Everything outside /api is served from public/.
import { DurableObject } from "cloudflare:workers";
import taprooms from "../public/taprooms.json";

const KNOWN = new Set(taprooms.map(t => String(t.id)));
const MAX_PUBS = 500, MAX_BODY = 200000, MAX_FAILS = 10, FAIL_WINDOW = 10 * 60 * 1000;

const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function same(a, b) {
  const hash = s => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return crypto.subtle.timingSafeEqual(await hash(a), await hash(b));
}

// Each field is [value, time]. The newer time wins; a tie keeps what is stored.
function merge(state, changes) {
  const latest = Date.now() + 60000; // a phone with a fast clock must not win for ever
  const valid = {
    t: v => v === null || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)),
    r: v => Number.isInteger(v) && v >= 0 && v <= 5,
  };
  let changed = false;
  for (const [id, entry] of Object.entries(changes)) {
    if (!KNOWN.has(id) || !entry) continue;
    for (const field of ["t", "r"]) {
      const next = entry[field];
      if (!Array.isArray(next) || !valid[field](next[0]) || !Number.isFinite(next[1]) || next[1] <= 0) continue;
      const at = Math.min(next[1], latest);
      if (state[id]?.[field] && state[id][field][1] >= at) continue;
      (state[id] ||= {})[field] = [next[0], at];
      changed = true;
    }
  }
  return changed;
}

// Pubs that are not in the passport. The whole record is replaced by a newer one.
function mergePubs(pubs, changes) {
  const latest = Date.now() + 60000;
  let changed = false;
  for (const [id, p] of Object.entries(changes)) {
    if (!/^[a-z0-9-]{8,40}$/.test(id) || !p || !Number.isFinite(p.at) || p.at <= 0) continue;
    if (typeof p.name !== "string" || !p.name.trim() || p.name.length > 60) continue;
    if (!(p.lat > 49 && p.lat < 61 && p.lon > -9 && p.lon < 2)) continue;
    if (!Number.isInteger(p.stars) || p.stars < 0 || p.stars > 5) continue;
    const at = Math.min(p.at, latest);
    if (pubs[id] ? pubs[id].at >= at : Object.keys(pubs).length >= MAX_PUBS) continue;
    pubs[id] = { name: p.name, lat: p.lat, lon: p.lon, stars: p.stars, gone: p.gone === true, at };
    changed = true;
  }
  return changed;
}

export class Store extends DurableObject {
  fails = new Map(); // wrong passphrases per address

  async fetch(request) {
    const who = request.headers.get("CF-Connecting-IP") || "?";
    let seen = this.fails.get(who);
    if (seen && Date.now() - seen.since > FAIL_WINDOW) seen = undefined;
    if (seen && seen.count >= MAX_FAILS) return reply({ error: "too many tries" }, 429);
    const given = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
    if (!await same(encodeURIComponent(this.env.PASSPHRASE), given)) {
      this.fails.set(who, { since: seen?.since || Date.now(), count: (seen?.count || 0) + 1 });
      return reply({ error: "wrong passphrase" }, 401);
    }
    const body = await request.text();
    if (body.length > MAX_BODY) return reply({ error: "too big" }, 413);
    let sent;
    try { sent = JSON.parse(body) || {}; } catch { return reply({ error: "bad request" }, 400); }
    const state = (await this.ctx.storage.get("state")) || {};
    if (merge(state, sent.changes || {})) await this.ctx.storage.put("state", state);
    const pubs = (await this.ctx.storage.get("pubs")) || {};
    if (mergePubs(pubs, sent.pubs || {})) await this.ctx.storage.put("pubs", pubs);
    return reply({ state, pubs });
  }
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/api/sync" || request.method !== "POST")
      return reply({ error: "not found" }, 404);
    if (!env.PASSPHRASE) return reply({ error: "sync is not set up" }, 503);
    return env.STORE.get(env.STORE.idFromName("shared")).fetch(request);
  },
};
