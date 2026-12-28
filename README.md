# stonfi-pool-check

A small, read-only CLI for [STON.fi](https://ston.fi) on TON. Give it a token pair (or one pool) and it lists every STON.fi pool for that pair and, for each pool, shows:

- the router and its version (v1.0, v2.1, v2.2) and curve type
- a swap preview for your amount: expected output, minimum output at your slippage, price impact, fee
- whether a liquidity deposit still simulates, or why the API rejects it
- pool flags from the API: `deprecated`, `is_locked`, router `liquidity_provision_disabled`, and tags such as `pool:liquidity_provision:forbidden` and `pool:liquidity_provision:not_recommended`
- which pool the API picks when no pool is specified (the "default route"), and which pool gives the best output

It never connects a wallet, builds, signs, or sends a transaction, and never spends anything. It only calls public read endpoints and the two simulation endpoints of `https://api.ston.fi`.

## Why

After the December 4, 2026 exploit, STON.fi upgraded 18 v2.1 routers. Swaps on those pools work again, but new liquidity deposits on them are permanently disabled ([Wide Web Crypto, Dec 16, 2026](https://widewebcrypto.com/2026/12/16/ston-fi-restores-swaps-across-all-paused-pools-but-bars-new-liquidity-on-upgraded-routers/)).

On December 28, 2026 the public API showed:

- 18 of 51 routers with `liquidity_provision_disabled: true`, all of them v2.1
- 967 pools on those v2.1 routers, but only 579 of them carry the `pool:liquidity_provision:forbidden` tag
- a liquidity simulation (`POST /v1/liquidity_provision/simulate`) on a v2.1 pool fails with HTTP 400 and `1032: Liquidity provision is disabled for router ...`, including on v2.1 pools without the forbidden tag
- 2 pools with `is_locked: true`, where both swap and liquidity simulations fail with `1021: Pool ... is locked`

STON.fi's own "Add liquidity" guide tells integrators to simulate a deposit first and then build the transaction from the result ([docs](https://docs.ston.fi/developer-section/dex/sdk/provide-liquidity)). An integrator, LP tool, or bot that picks a pool by pair alone can land on a v2.1 pool and only find out at simulation time. This tool shows that up front, pool by pool, and lists the pools of the same pair that still accept liquidity.

## Install and run

Requires Node.js 20 or newer. No dependencies.

```bash
git clone https://github.com/GrokBotToken/stonfi-pool-check.git
cd stonfi-pool-check

# All pools for a pair, previewing a swap of 10 TON to USDT
node bin/stonfi-pool-check.mjs pair TON USDT --amount 10

# One pool, selling USDT
node bin/stonfi-pool-check.mjs pool EQBqOPYbyN0YpKw5LXW1Gf_cZ4dkUBEWDqqpO-Q9n68VfC_F --from USDT --amount 1

# JSON output
node bin/stonfi-pool-check.mjs pair TON USDT --amount 10 --json

# Offline replay of recorded API responses (no network)
node bin/stonfi-pool-check.mjs pair TON USDT --amount 10 --offline fixtures/ton-usdt
```

Tokens can be a user-friendly TON address (`EQ...` or `UQ...`) or one of the aliases `TON`, `GRAM`, `USDT`. The API currently labels native TON as `GRAM`; the tool prints it as `GRAM (TON)`.

Options: `--amount <n>` (default 1), `--slippage <fraction>` (default 0.01), `--from <token>` (pool mode), `--json`, `--offline <dir>`, `--api <url>`.

Exit codes: 0 ok, 1 API or input error, 2 usage error.

## Example output (real run, Dec 28, 2026, 6:15 PM ET)

Full output: [examples/live-run.txt](examples/live-run.txt), JSON: [examples/live-run-ton-usdt.json](examples/live-run-ton-usdt.json).

```text
Pair: GRAM (TON) -> USD₮
Swap preview: 10 GRAM (TON) (10000000000 units), slippage 0.01
API default route (no pool specified): pool EQD8TJ8xEWB1SpnRE4d89YO3jl0W0EiBnNS4IBaHaUmdfizE

[1] EQCGScrZe1xbyWqWDvdI6mzP-GAcAWFv6ZXuaJOuSqemxku4  <best output>
    router EQCS4UEa5UaJLzOyyKieqQOQ2P9M-7kXpkO5HnP3Bv250cN3  v2.2 ConstantProduct  liquidity $3,640,222
    swap:      7.046447 USD₮ (min 6.975982), price impact 0.0004%, fee 0.10%
    liquidity: allowed (simulation succeeded)
[2] EQD8TJ8xEWB1SpnRE4d89YO3jl0W0EiBnNS4IBaHaUmdfizE  <API default>
    router EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTEAAPaiU71gc4TiUt  v1.0 ConstantProduct  liquidity $3,738,219
    swap:      7.040934 USD₮ (min 6.970524), price impact 0.0004%, fee 0.30%
    liquidity: allowed (simulation succeeded)
    notes:     tag pool:liquidity_provision:not_recommended
[3] EQBOdxSlGhjxjVYVwi6blHxfS1tWsOXesMrA1npnuiWeOKgI
    router EQBCl1JANkTpMpJ9N3lZktPMpp2btRe2vVwHon0la8ibRied  v2.1 ConstantProduct  liquidity $9.31
    swap:      2.801152 USD₮ (min 2.77314), price impact 60.1657%, fee 0.60%
    liquidity: DISABLED (1032: Liquidity provision is disabled for router EQBCl1JANkTpMpJ9N3lZktPMpp2btRe2vVwHon0la8ibRied)
    notes:     router liquidity_provision_disabled = true; tag pool:liquidity_provision:forbidden
...
Summary: 7 pool(s); swaps simulate on 6, blocked on 1; liquidity deposits simulate on 4, disabled on 2, locked on 0, skipped on 1 (no reserves).
Pools of this pair that still accept liquidity: EQCGSc…xku4, EQD8TJ…fizE, EQCKwz…rDr6, EQDwj2…0ElJ
```

In this run the API's default route for 10 TON to USDT was the v1.0 pool, while the v2.2 pool quoted slightly more output (7.046447 vs 7.040934 USD₮). The tool only reports this; it does not say why the API chose that pool.

## How it works

For `pair A B`:

1. `GET /v1/routers` for router versions and `liquidity_provision_disabled`.
2. `GET /v1/pools/by_market/{A}/{B}` for every pool of the pair.
3. `GET /v1/assets/{address}` for symbols and decimals.
4. `POST /v1/swap/simulate` once without `pool_address` (default route), then once per pool with `pool_address`.
5. `POST /v1/liquidity_provision/simulate` per pool with `provision_type=Balanced` and a small probe amount of token0 (about 0.1% of that pool's reserve0).

Errors are classified by the API's numeric prefix: `1032` = liquidity provision disabled, `1021` = pool locked, anything else = other error. Amount math uses `BigInt`.

## Tests

```bash
node --test
```

20 tests, all offline. They use real API responses recorded on Dec 28, 2026 in `fixtures/`. To re-record them from the live API: `node scripts/record-fixtures.mjs`.

## Sources

- STON.fi DEX API reference: https://docs.ston.fi/developer-section/dex/api/reference
- STON.fi API OpenAPI schema (field descriptions for `liquidity_provision_disabled`, `is_locked`, `deprecated`, tags): https://api.ston.fi/api-doc/openapi.json
- Add liquidity guide (simulate first): https://docs.ston.fi/developer-section/dex/sdk/provide-liquidity
- Setup and router selection: https://docs.ston.fi/developer-section/dex/sdk/v2
- Post-exploit status of upgraded routers: https://widewebcrypto.com/2026/12/16/ston-fi-restores-swaps-across-all-paused-pools-but-bars-new-liquidity-on-upgraded-routers/

## Limitations

- Read-only preview. A successful simulation does not guarantee a transaction will succeed; prices move, and taxable tokens can change the result.
- Liquidity status comes from the API's simulation of one small balanced deposit. It does not test `Arbitrary` or single-sided deposits, and it does not read contracts directly.
- Only direct pools for the pair are listed. Multi-hop routes and Omniston quotes are out of scope.
- Only user-friendly addresses are accepted; raw `0:...` addresses are not.
- Displayed amounts are rounded to 6 decimal places; JSON output keeps the raw unit strings.
- The API is public and can change without notice. Results are a snapshot.
- Not affiliated with STON.fi. Not financial advice.

## License

MIT
