import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { toUnits, fromUnits, pct } from "../src/units.mjs";
import { decodeFriendly, isFriendlyAddress, sameAddress } from "../src/address.mjs";
import { resolveToken, classifyError, checkPools, TON_ADDRESS, USDT_ADDRESS } from "../src/check.mjs";
import { StonApi, fixtureTransport } from "../src/api.mjs";
import { formatReport } from "../src/report.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin", "stonfi-pool-check.mjs");
const fx = (name) => path.join(root, "fixtures", name);

async function offlineApi(name) {
  return new StonApi(await fixtureTransport(fx(name)));
}

function run(args) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
}

test("toUnits converts decimal amounts exactly", () => {
  assert.equal(toUnits("10", 9), "10000000000");
  assert.equal(toUnits("0.5", 6), "500000");
  assert.equal(toUnits("1.000001", 6), "1000001");
  assert.equal(toUnits("123456789.123456789", 9), "123456789123456789");
});

test("toUnits rejects bad input", () => {
  assert.throws(() => toUnits("abc", 9), /Invalid amount/);
  assert.throws(() => toUnits("-1", 9), /Invalid amount/);
  assert.throws(() => toUnits("0", 9), /greater than zero/);
  assert.throws(() => toUnits("0.0000001", 6), /decimal places/);
});

test("fromUnits formats and trims", () => {
  assert.equal(fromUnits("7047918", 6), "7.047918");
  assert.equal(fromUnits("1000000000", 9), "1");
  assert.equal(fromUnits("1000", 9), "0.000001");
  assert.equal(fromUnits("1", 9), "<0.000001");
  assert.equal(fromUnits("123456789123456789", 18), "0.123456");
});

test("pct formats fractions", () => {
  assert.equal(pct("0.000003671"), "0.0004%");
  assert.equal(pct("0.003"), "0.3000%");
  assert.equal(pct(undefined), "n/a");
});

test("address decoding accepts valid EQ/UQ forms and rejects bad checksums", () => {
  assert.ok(isFriendlyAddress(TON_ADDRESS));
  assert.ok(isFriendlyAddress(USDT_ADDRESS));
  const d = decodeFriendly(USDT_ADDRESS);
  assert.equal(d.workchain, 0);
  assert.equal(isFriendlyAddress(USDT_ADDRESS.slice(0, -1) + (USDT_ADDRESS.endsWith("s") ? "t" : "s")), false);
  assert.equal(isFriendlyAddress("not-an-address"), false);
});

test("sameAddress treats bounceable and non-bounceable forms as equal", () => {
  // UQ variant of the USDT jetton master (same workchain and hash, non-bounceable tag).
  const raw = Buffer.from(USDT_ADDRESS.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  raw[0] = 0x51;
  let crc = 0;
  for (const b of raw.subarray(0, 34)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  raw[34] = crc >> 8;
  raw[35] = crc & 0xff;
  const uq = raw.toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
  assert.ok(uq.startsWith("UQ"));
  assert.ok(sameAddress(uq, USDT_ADDRESS));
  assert.equal(sameAddress(TON_ADDRESS, USDT_ADDRESS), false);
});

test("resolveToken handles aliases and addresses", () => {
  assert.equal(resolveToken("ton"), TON_ADDRESS);
  assert.equal(resolveToken("GRAM"), TON_ADDRESS);
  assert.equal(resolveToken("usdt"), USDT_ADDRESS);
  assert.equal(resolveToken(USDT_ADDRESS), USDT_ADDRESS);
  assert.throws(() => resolveToken("DOGE"), /not a TON address/);
});

test("classifyError maps API error codes", () => {
  assert.equal(classifyError({ ok: false, status: 400, error: "1032: Liquidity provision is disabled for router X" }).kind, "lp_disabled");
  assert.equal(classifyError({ ok: false, status: 400, error: '"1021: Pool X is locked"' }).kind, "locked");
  const e = classifyError({ ok: false, status: 400, error: "1010: Pool X does not support token pair A / B" });
  assert.equal(e.kind, "error");
  assert.equal(e.code, 1010);
  assert.equal(classifyError({ ok: true }), null);
});

test("pair check on recorded TON/USDT data finds disabled liquidity on v2.1 pools", async () => {
  const rep = await checkPools(await offlineApi("ton-usdt"), { tokenA: "TON", tokenB: "USDT", amount: "10", slippage: "0.01" });
  assert.equal(rep.summary.pools, 7);
  assert.equal(rep.summary.lp_disabled, 2);
  assert.equal(rep.summary.lp_allowed, 4);
  assert.equal(rep.summary.lp_skipped, 1);
  assert.equal(rep.summary.swap_ok, 6);
  const v21 = rep.pools.filter((p) => p.router_version === "v2.1");
  assert.equal(v21.length, 2);
  for (const p of v21) {
    assert.equal(p.liquidity.status, "lp_disabled");
    assert.equal(p.liquidity.code, 1032);
    assert.equal(p.router_liquidity_provision_disabled, true);
    assert.equal(p.swap.ok, true, "swaps still simulate on v2.1 pools");
  }
});

test("pair check reports the API default route and the best output separately", async () => {
  const rep = await checkPools(await offlineApi("ton-usdt"), { tokenA: "TON", tokenB: "USDT", amount: "10", slippage: "0.01" });
  const def = rep.pools.find((p) => p.is_default_route);
  assert.ok(def);
  assert.equal(def.pool, rep.default_route.pool);
  const best = rep.pools.find((p) => p.pool === rep.best_pool);
  for (const p of rep.pools) if (p.swap.ok) assert.ok(BigInt(best.swap.ask_units) >= BigInt(p.swap.ask_units));
});

test("v1 TON/USDT pool carries the not_recommended tag but still simulates liquidity", async () => {
  const rep = await checkPools(await offlineApi("ton-usdt"), { tokenA: "TON", tokenB: "USDT", amount: "10", slippage: "0.01" });
  const v1 = rep.pools.find((p) => p.router_version === "v1.0");
  assert.ok(v1.tags.includes("pool:liquidity_provision:not_recommended"));
  assert.equal(v1.liquidity.ok, true);
});

test("locked pool reports LOCKED for both swap and liquidity", async () => {
  const rep = await checkPools(await offlineApi("locked-pool"), {
    pool: "EQBqOPYbyN0YpKw5LXW1Gf_cZ4dkUBEWDqqpO-Q9n68VfC_F",
    tokenA: "USDT",
    amount: "1",
    slippage: "0.01",
  });
  assert.equal(rep.pools.length, 1);
  const p = rep.pools[0];
  assert.equal(rep.input.token_a.address, USDT_ADDRESS);
  assert.equal(p.swap.ok, false);
  assert.equal(p.swap.code, 1021);
  assert.equal(p.liquidity.status, "locked");
  assert.equal(rep.summary.lp_locked, 1);
});

test("pool mode rejects --from that is not in the pool", async () => {
  await assert.rejects(
    checkPools(await offlineApi("locked-pool"), { pool: "EQBqOPYbyN0YpKw5LXW1Gf_cZ4dkUBEWDqqpO-Q9n68VfC_F", tokenA: TON_ADDRESS }),
    /not one of the two assets/,
  );
});

test("pair mode rejects identical tokens", async () => {
  await assert.rejects(checkPools(await offlineApi("ton-usdt"), { tokenA: "TON", tokenB: "GRAM" }), /must be different/);
});

test("text report is readable and mentions disabled liquidity", async () => {
  const rep = await checkPools(await offlineApi("ton-usdt"), { tokenA: "TON", tokenB: "USDT", amount: "10", slippage: "0.01" });
  const text = formatReport(rep, { source: "offline fixtures" });
  assert.match(text, /liquidity: DISABLED \(1032/);
  assert.match(text, /Pools of this pair that still accept liquidity/);
  assert.match(text, /Read-only/);
});

test("CLI offline text run exits 0", () => {
  const r = run(["pair", "TON", "USDT", "--amount", "10", "--offline", fx("ton-usdt")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Summary: 7 pool\(s\)/);
});

test("CLI --json output parses and matches summary", () => {
  const r = run(["pair", "TON", "USDT", "--amount", "10", "--offline", fx("ton-usdt"), "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.summary.lp_disabled, 2);
  assert.equal(j.input.offer_units, "10000000000");
});

test("CLI usage errors exit 2", () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(["pair", "TON"]).status, 2);
  assert.equal(run(["swap", "TON", "USDT"]).status, 2);
  assert.equal(run(["pair", "TON", "USDT", "--slippage", "5"]).status, 2);
  assert.equal(run(["--help"]).status, 0);
});

test("CLI input errors exit 1", () => {
  const r = run(["pair", "NOPE", "USDT", "--offline", fx("ton-usdt")]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not a TON address/);
  const r2 = run(["pair", "TON", "USDT", "--amount", "0", "--offline", fx("ton-usdt")]);
  assert.equal(r2.status, 1);
});

test("CLI reports missing fixtures instead of calling the network", () => {
  const r = run(["pair", "TON", "USDT", "--amount", "3", "--offline", fx("ton-usdt")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /No fixture/);
  assert.match(r.stdout, /swap:      BLOCKED: No fixture/);
});
