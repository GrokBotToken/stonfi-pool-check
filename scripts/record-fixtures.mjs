#!/usr/bin/env node
// Records real read-only responses from https://api.ston.fi into fixtures/<name>/responses.json
// so tests and --offline runs are deterministic. Usage: node scripts/record-fixtures.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { liveTransport } from "../src/api.mjs";

const TON = "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c";
const USDT = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
const LOCKED_POOL = "EQBqOPYbyN0YpKw5LXW1Gf_cZ4dkUBEWDqqpO-Q9n68VfC_F";

const live = liveTransport();

async function record(name, calls) {
  const entries = [];
  for (const [method, path, params = {}] of calls) {
    const r = await live(method, path, params);
    entries.push({ method, path, params, status: r.status, body: r.body });
  }
  await mkdir(new URL("../fixtures/" + name + "/", import.meta.url), { recursive: true });
  const out = { recorded_at: new Date().toISOString(), api: "https://api.ston.fi", entries };
  await writeFile(new URL("../fixtures/" + name + "/responses.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
  console.log(name, entries.length, "responses");
}

const routers = ["GET", "/v1/routers"];

// Scenario 1: TON/USDT pair, 10 TON -> USDT, slippage 1%.
{
  const calls = [routers, ["GET", "/v1/pools/by_market/" + TON + "/" + USDT], ["GET", "/v1/assets/" + TON], ["GET", "/v1/assets/" + USDT]];
  const offer = { offer_address: TON, ask_address: USDT, units: "10000000000", slippage_tolerance: "0.01" };
  calls.push(["POST", "/v1/swap/simulate", offer]);
  const pools = (await live("GET", "/v1/pools/by_market/" + TON + "/" + USDT)).body.pool_list;
  const assets = {};
  for (const p of pools) {
    calls.push(["POST", "/v1/swap/simulate", { ...offer, pool_address: p.address }]);
    for (const t of [p.token0_address, p.token1_address]) {
      if (!(t in assets)) {
        assets[t] = (await live("GET", "/v1/assets/" + t)).body.asset ?? null;
        if (t !== TON && t !== USDT) calls.push(["GET", "/v1/assets/" + t]);
      }
    }
    const probe = probeUnits(p, assets[p.token0_address]?.decimals);
    if (probe) {
      calls.push(["POST", "/v1/liquidity_provision/simulate", {
        provision_type: "Balanced", pool_address: p.address, token_a: p.token0_address, token_b: p.token1_address,
        token_a_units: probe, slippage_tolerance: "0.01",
      }]);
    }
  }
  await record("ton-usdt", calls);
}

// Scenario 2: one locked pool, 1 USDT -> WETH.
{
  const p = (await live("GET", "/v1/pools/" + LOCKED_POOL)).body.pool;
  const from = USDT;
  const calls = [routers, ["GET", "/v1/pools/" + LOCKED_POOL], ["GET", "/v1/assets/" + p.token0_address], ["GET", "/v1/assets/" + p.token1_address]];
  const other = p.token0_address === from ? p.token1_address : p.token0_address;
  calls.push(["POST", "/v1/swap/simulate", { offer_address: from, ask_address: other, units: "1000000", slippage_tolerance: "0.01", pool_address: p.address }]);
  const a0 = (await live("GET", "/v1/assets/" + p.token0_address)).body.asset;
  const probe = probeUnits(p, a0?.decimals);
  if (probe) {
    calls.push(["POST", "/v1/liquidity_provision/simulate", {
      provision_type: "Balanced", pool_address: p.address, token_a: p.token0_address, token_b: p.token1_address,
      token_a_units: probe, slippage_tolerance: "0.01",
    }]);
  }
  await record("locked-pool", calls);
}

function probeUnits(pool, token0Decimals) {
  try {
    const r = BigInt(pool.reserve0);
    if (r <= 0n) return null;
    let u = r / 1000n;
    const one = 10n ** BigInt(token0Decimals ?? 9);
    if (u < one && r > one * 10n) u = one;
    if (u <= 0n) u = 1n;
    return u.toString();
  } catch {
    return null;
  }
}
