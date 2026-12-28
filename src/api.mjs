// Minimal read-only client for the public STON.fi DEX REST API (https://api.ston.fi).
// Only GET requests and the two simulation POST endpoints are used. Simulations are
// calculations on the API side; nothing here builds, signs, or sends a transaction.
import { readFile } from "node:fs/promises";
import path from "node:path";

export const DEFAULT_API = "https://api.ston.fi";

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.append(k, String(v));
  }
  return u.toString();
}

/** Live transport. Returns { status, body } where body is parsed JSON or raw text. */
export function liveTransport(baseUrl = DEFAULT_API, { timeoutMs = 30000 } = {}) {
  return async function request(method, pathname, params = {}) {
    const query = qs(params);
    const url = baseUrl.replace(/\/$/, "") + pathname + (query ? "?" + query : "");
    const res = await fetch(url, {
      method,
      headers: { accept: "application/json", "user-agent": "stonfi-pool-check/0.1 (+https://github.com/GrokBotToken/stonfi-pool-check)" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body };
  };
}

/**
 * Offline transport backed by fixtures recorded with scripts/record-fixtures.mjs.
 * Fixture file shape: { recorded_at, api, entries: [ { method, path, params, status, body } ] }
 */
export async function fixtureTransport(dir) {
  const file = path.join(dir, "responses.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  const key = (method, p, params) => method + " " + p + "?" + qs(Object.fromEntries(Object.entries(params).sort()));
  const map = new Map();
  for (const e of data.entries) map.set(key(e.method, e.path, e.params || {}), e);
  const transport = async (method, pathname, params = {}) => {
    const hit = map.get(key(method, pathname, params));
    if (!hit) {
      return { status: 599, body: `No fixture for ${method} ${pathname}?${qs(params)}` };
    }
    return { status: hit.status, body: hit.body };
  };
  transport.recordedAt = data.recorded_at;
  return transport;
}

function errorText(body) {
  if (typeof body === "string") return body;
  if (body && typeof body === "object") return body.error || body.message || JSON.stringify(body);
  return String(body);
}

export class StonApi {
  constructor(transport) {
    this.t = transport;
  }

  async #get(pathname, params) {
    const r = await this.t("GET", pathname, params);
    if (r.status !== 200) throw new ApiError(`GET ${pathname} failed (${r.status}): ${errorText(r.body)}`, r.status, r.body);
    return r.body;
  }

  async getAsset(address) {
    const b = await this.#get(`/v1/assets/${encodeURIComponent(address)}`);
    return b.asset ?? b;
  }

  async getRouters() {
    const b = await this.#get("/v1/routers");
    return b.router_list ?? b;
  }

  async getPool(address) {
    const b = await this.#get(`/v1/pools/${encodeURIComponent(address)}`);
    return b.pool ?? b;
  }

  async getPoolsByMarket(a, b) {
    const r = await this.#get(`/v1/pools/by_market/${encodeURIComponent(a)}/${encodeURIComponent(b)}`);
    return r.pool_list ?? r;
  }

  /** Simulation calls return { ok, status, data } or { ok:false, status, error } instead of throwing. */
  async #simulate(pathname, params) {
    const r = await this.t("POST", pathname, params);
    if (r.status === 200) return { ok: true, status: 200, data: r.body };
    return { ok: false, status: r.status, error: errorText(r.body) };
  }

  simulateSwap({ offer, ask, units, slippage, pool }) {
    return this.#simulate("/v1/swap/simulate", {
      offer_address: offer,
      ask_address: ask,
      units,
      slippage_tolerance: slippage,
      pool_address: pool,
    });
  }

  simulateLiquidity({ pool, tokenA, tokenB, tokenAUnits, slippage }) {
    return this.#simulate("/v1/liquidity_provision/simulate", {
      provision_type: "Balanced",
      pool_address: pool,
      token_a: tokenA,
      token_b: tokenB,
      token_a_units: tokenAUnits,
      slippage_tolerance: slippage,
    });
  }
}
