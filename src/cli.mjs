import { StonApi, liveTransport, fixtureTransport, DEFAULT_API } from "./api.mjs";
import { checkPools } from "./check.mjs";
import { formatReport } from "./report.mjs";

export const HELP = `stonfi-pool-check — read-only STON.fi pool status and swap preview

Usage:
  stonfi-pool-check pair <tokenA> <tokenB> [--amount 1] [--slippage 0.01] [--json]
  stonfi-pool-check pool <poolAddress> [--from <token>] [--amount 1] [--slippage 0.01] [--json]

Tokens: a user-friendly TON address (EQ.../UQ...), or an alias: TON, GRAM, USDT.
  --from <token>   For "pool": which side to sell in the swap preview (default: pool token0).

Options:
  --amount <n>     Amount of the sold token, in display units (default 1)
  --slippage <f>   Slippage tolerance as a fraction (default 0.01 = 1%)
  --json           Print JSON instead of text
  --offline <dir>  Use recorded fixtures in <dir> instead of the live API
  --api <url>      API base URL (default ${DEFAULT_API})
  -h, --help       Show this help

Exit codes: 0 ok, 1 API or input error, 2 usage error.
`;

export function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--json") opts.json = true;
    else if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split(/=(.*)/s);
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined) throw new UsageError(`Missing value for --${k}`);
      opts[k] = v;
    } else opts._.push(a);
  }
  return opts;
}

class UsageError extends Error {}

export async function main(argv, io = { out: (s) => process.stdout.write(s + "\n"), err: (s) => process.stderr.write(s + "\n") }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    io.err(e.message);
    return 2;
  }
  if (opts.help || opts._.length === 0) {
    io.out(HELP);
    return opts.help ? 0 : 2;
  }
  const [mode, ...rest] = opts._;
  const check = { amount: opts.amount ?? "1", slippage: opts.slippage ?? "0.01" };
  if (mode === "pair") {
    if (rest.length !== 2) {
      io.err("Usage: stonfi-pool-check pair <tokenA> <tokenB>");
      return 2;
    }
    [check.tokenA, check.tokenB] = rest;
  } else if (mode === "pool") {
    if (rest.length !== 1) {
      io.err("Usage: stonfi-pool-check pool <poolAddress>");
      return 2;
    }
    check.pool = rest[0];
    if (opts.from) check.tokenA = opts.from;
  } else {
    io.err(`Unknown command "${mode}". Use "pair" or "pool".`);
    return 2;
  }
  if (!/^\d*\.?\d+$/.test(check.slippage) || Number(check.slippage) < 0 || Number(check.slippage) >= 1) {
    io.err("--slippage must be a fraction between 0 and 1, e.g. 0.01");
    return 2;
  }

  try {
    let transport;
    let meta = {};
    if (opts.offline) {
      transport = await fixtureTransport(opts.offline);
      meta = { source: "offline fixtures " + opts.offline, recordedAt: transport.recordedAt };
    } else {
      const baseUrl = opts.api ?? DEFAULT_API;
      transport = liveTransport(baseUrl);
      meta = { source: baseUrl, checkedAt: new Date().toISOString() };
    }
    const api = new StonApi(transport);
    const rep = await checkPools(api, check);
    if (opts.json) io.out(JSON.stringify({ meta, ...rep }, null, 2));
    else io.out(formatReport(rep, meta));
    return 0;
  } catch (e) {
    io.err("Error: " + (e?.message ?? String(e)));
    return 1;
  }
}
