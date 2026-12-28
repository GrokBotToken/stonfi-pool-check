// Core logic: for a token pair (or one pool), list pools, read router metadata, and run
// read-only swap and liquidity-provision simulations against each pool.
import { sameAddress, isFriendlyAddress } from "./address.mjs";
import { toUnits } from "./units.mjs";

export const TON_ADDRESS = "EQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM9c";
export const USDT_ADDRESS = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";

const ALIASES = new Map([
  ["TON", TON_ADDRESS],
  ["GRAM", TON_ADDRESS],
  ["USDT", USDT_ADDRESS],
]);

export function resolveToken(input) {
  const s = String(input ?? "").trim();
  const alias = ALIASES.get(s.toUpperCase());
  if (alias) return alias;
  if (isFriendlyAddress(s)) return s;
  throw new Error(`"${input}" is not a TON address (48-character user-friendly form) or a known alias (TON, GRAM, USDT).`);
}

function assetLabel(asset, address) {
  if (!asset) return address;
  if (address === TON_ADDRESS || asset.kind === "Ton") return "GRAM (TON)";
  return asset.symbol || address;
}

/** Classify a failed simulation by the API's numeric error prefix, e.g. "1032: ...". */
export function classifyError(sim) {
  if (sim.ok) return null;
  const text = String(sim.error ?? "");
  const m = text.match(/^"?(\d{3,5}):\s*(.*?)"?$/s);
  const code = m ? Number(m[1]) : null;
  const message = m ? m[2] : text;
  let kind = "error";
  if (code === 1032 || /liquidity provision is disabled/i.test(text)) kind = "lp_disabled";
  else if (code === 1021 || /is locked/i.test(text)) kind = "locked";
  else if (sim.status === 599) kind = "no_fixture";
  return { code, kind, message, status: sim.status };
}

function lpProbeUnits(pool, token0Decimals) {
  // Small balanced deposit: about 0.1% of reserve0, at least 1 whole token0 if possible.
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

function routerVersion(router) {
  if (!router) return "unknown";
  return `v${router.major_version}.${router.minor_version}`;
}

async function loadAsset(api, address, cache) {
  if (cache.has(address)) return cache.get(address);
  let a = null;
  try {
    a = await api.getAsset(address);
  } catch {
    a = null;
  }
  cache.set(address, a);
  return a;
}

/**
 * Check all pools for a pair, or a single pool.
 * opts: { tokenA, tokenB, pool, amount (display units of tokenA), slippage, reverse }
 */
export async function checkPools(api, opts) {
  const slippage = opts.slippage ?? "0.01";
  const assetCache = new Map();
  const routers = await api.getRouters();
  const routerByAddr = new Map(routers.map((r) => [r.address, r]));

  let pools;
  let tokenA;
  let tokenB;
  if (opts.pool) {
    const p = await api.getPool(opts.pool);
    // Default sells token0 for token1; --from picks the side to sell.
    const from = opts.tokenA ? resolveToken(opts.tokenA) : p.token0_address;
    if (sameAddress(from, p.token0_address)) {
      [tokenA, tokenB] = [p.token0_address, p.token1_address];
    } else if (sameAddress(from, p.token1_address)) {
      [tokenA, tokenB] = [p.token1_address, p.token0_address];
    } else {
      throw new Error("--from is not one of the two assets of this pool.");
    }
    pools = [p];
  } else {
    tokenA = resolveToken(opts.tokenA);
    tokenB = resolveToken(opts.tokenB);
    if (sameAddress(tokenA, tokenB)) throw new Error("Token A and token B must be different.");
    pools = await api.getPoolsByMarket(tokenA, tokenB);
  }

  const [assetA, assetB] = await Promise.all([loadAsset(api, tokenA, assetCache), loadAsset(api, tokenB, assetCache)]);
  const decA = assetA?.decimals ?? 9;
  const decB = assetB?.decimals ?? 9;
  const amount = opts.amount ?? "1";
  const offerUnits = toUnits(amount, decA);

  // Which pool does the API pick when no pool is specified?
  let defaultRoute = null;
  if (!opts.pool) {
    const d = await api.simulateSwap({ offer: tokenA, ask: tokenB, units: offerUnits, slippage });
    defaultRoute = d.ok
      ? { ok: true, pool: d.data.pool_address, router: d.data.router_address, ask_units: d.data.ask_units }
      : { ok: false, ...classifyError(d) };
  }

  const results = [];
  for (const p of pools) {
    const router = routerByAddr.get(p.router_address) ?? null;
    const token0Asset = await loadAsset(api, p.token0_address, assetCache);
    const token1Asset = await loadAsset(api, p.token1_address, assetCache);

    const swap = await api.simulateSwap({ offer: tokenA, ask: tokenB, units: offerUnits, slippage, pool: p.address });
    const probe = lpProbeUnits(p, token0Asset?.decimals);
    const lp = probe
      ? await api.simulateLiquidity({ pool: p.address, tokenA: p.token0_address, tokenB: p.token1_address, tokenAUnits: probe, slippage })
      : { ok: false, status: 0, error: "Pool has no reserves; skipped liquidity simulation.", skipped: true };

    const tags = p.tags ?? [];
    const notes = [];
    if (p.deprecated) notes.push("pool marked deprecated by the API");
    if (p.is_locked) notes.push("pool is_locked = true");
    if (router?.is_locked) notes.push("router is_locked = true");
    if (router?.liquidity_provision_disabled === true) notes.push("router liquidity_provision_disabled = true");
    if (tags.includes("pool:liquidity_provision:forbidden")) notes.push("tag pool:liquidity_provision:forbidden");
    if (tags.includes("pool:liquidity_provision:not_recommended")) notes.push("tag pool:liquidity_provision:not_recommended");
    if (assetA?.taxable || assetB?.taxable) notes.push("a token is marked taxable; output may differ from simulation");

    results.push({
      pool: p.address,
      router: p.router_address,
      router_version: routerVersion(router),
      router_type: router?.router_type ?? null,
      router_liquidity_provision_disabled: router?.liquidity_provision_disabled ?? null,
      pool_locked: p.is_locked ?? null,
      deprecated: !!p.deprecated,
      tags,
      liquidity_usd: p.lp_total_supply_usd ?? null,
      token0: { address: p.token0_address, symbol: assetLabel(token0Asset, p.token0_address) },
      token1: { address: p.token1_address, symbol: assetLabel(token1Asset, p.token1_address) },
      swap: swap.ok
        ? {
            ok: true,
            ask_units: swap.data.ask_units,
            min_ask_units: swap.data.min_ask_units,
            price_impact: swap.data.price_impact,
            fee_units: swap.data.fee_units,
            fee_percent: swap.data.fee_percent,
          }
        : { ok: false, ...classifyError(swap) },
      liquidity: lp.ok
        ? {
            ok: true,
            status: "allowed",
            probe_token0_units: probe,
            token_a_units: lp.data.token_a_units,
            token_b_units: lp.data.token_b_units,
            estimated_lp_units: lp.data.estimated_lp_units,
            min_lp_units: lp.data.min_lp_units,
          }
        : { ok: false, probe_token0_units: probe, ...classifyError(lp), status: classifyError(lp).kind, skipped: !!lp.skipped },
      notes,
      is_default_route: defaultRoute?.ok ? sameAddress(defaultRoute.pool, p.address) : false,
    });
  }

  // Best swap output among pools that simulated successfully.
  let best = null;
  for (const r of results) {
    if (r.swap.ok && (best === null || BigInt(r.swap.ask_units) > BigInt(best.swap.ask_units))) best = r;
  }

  const summary = {
    pools: results.length,
    swap_ok: results.filter((r) => r.swap.ok).length,
    swap_blocked: results.filter((r) => !r.swap.ok).length,
    lp_allowed: results.filter((r) => r.liquidity.ok).length,
    lp_disabled: results.filter((r) => r.liquidity.status === "lp_disabled").length,
    lp_locked: results.filter((r) => r.liquidity.status === "locked").length,
    lp_skipped: results.filter((r) => r.liquidity.skipped).length,
    lp_other_error: results.filter((r) => !r.liquidity.ok && !r.liquidity.skipped && !["lp_disabled", "locked"].includes(r.liquidity.status)).length,
  };

  return {
    input: {
      mode: opts.pool ? "pool" : "pair",
      token_a: { address: tokenA, symbol: assetLabel(assetA, tokenA), decimals: decA },
      token_b: { address: tokenB, symbol: assetLabel(assetB, tokenB), decimals: decB },
      amount,
      offer_units: offerUnits,
      slippage,
    },
    default_route: defaultRoute,
    best_pool: best ? best.pool : null,
    summary,
    pools: results,
  };
}
