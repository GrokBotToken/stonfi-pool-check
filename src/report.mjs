import { fromUnits, pct } from "./units.mjs";

function short(addr) {
  return addr ? addr.slice(0, 6) + "…" + addr.slice(-4) : "?";
}

function usd(v) {
  if (v === null || v === undefined) return "n/a";
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 });
}

function swapText(s, decB, symB) {
  if (s.ok) {
    return `${fromUnits(s.ask_units, decB)} ${symB} (min ${fromUnits(s.min_ask_units, decB)}), price impact ${pct(s.price_impact)}, fee ${pct(s.fee_percent, 2)}`;
  }
  return `BLOCKED: ${s.code ? s.code + ": " : ""}${s.message}`;
}

function lpText(l) {
  if (l.ok) return "allowed (simulation succeeded)";
  if (l.status === "lp_disabled") return `DISABLED (${l.code ?? "?"}: ${l.message})`;
  if (l.status === "locked") return `LOCKED (${l.code ?? "?"}: ${l.message})`;
  if (l.skipped) return `skipped: ${l.message}`;
  return `error (HTTP ${l.status}): ${l.message}`;
}

export function formatReport(rep, meta = {}) {
  const { input } = rep;
  const symA = input.token_a.symbol;
  const symB = input.token_b.symbol;
  const lines = [];
  lines.push("stonfi-pool-check — read-only STON.fi pool status and swap preview");
  lines.push(`Source: ${meta.source ?? "https://api.ston.fi"}${meta.recordedAt ? " (fixture recorded " + meta.recordedAt + ")" : ""}`);
  if (meta.checkedAt) lines.push(`Checked: ${meta.checkedAt}`);
  lines.push("");
  lines.push(`Pair: ${symA} -> ${symB}`);
  lines.push(`  ${symA}: ${input.token_a.address} (${input.token_a.decimals} decimals)`);
  lines.push(`  ${symB}: ${input.token_b.address} (${input.token_b.decimals} decimals)`);
  lines.push(`Swap preview: ${input.amount} ${symA} (${input.offer_units} units), slippage ${input.slippage}`);
  if (rep.default_route) {
    const d = rep.default_route;
    lines.push(
      d.ok
        ? `API default route (no pool specified): pool ${d.pool}`
        : `API default route (no pool specified): failed — ${d.message}`,
    );
  }
  lines.push("");
  if (rep.pools.length === 0) lines.push("No STON.fi pools found for this pair.");
  rep.pools.forEach((p, i) => {
    const flags = [];
    if (p.is_default_route) flags.push("API default");
    if (rep.best_pool === p.pool && rep.summary.swap_ok > 1) flags.push("best output");
    lines.push(`[${i + 1}] ${p.pool}${flags.length ? "  <" + flags.join(", ") + ">" : ""}`);
    lines.push(`    router ${p.router}  ${p.router_version} ${p.router_type ?? ""}  liquidity ${usd(p.liquidity_usd)}`);
    lines.push(`    swap:      ${swapText(p.swap, input.token_b.decimals, symB)}`);
    lines.push(`    liquidity: ${lpText(p.liquidity)}`);
    if (p.notes.length) lines.push(`    notes:     ${p.notes.join("; ")}`);
  });
  const s = rep.summary;
  lines.push("");
  lines.push(
    `Summary: ${s.pools} pool(s); swaps simulate on ${s.swap_ok}, blocked on ${s.swap_blocked}; ` +
      `liquidity deposits simulate on ${s.lp_allowed}, disabled on ${s.lp_disabled}, locked on ${s.lp_locked}` +
      (s.lp_skipped ? ", skipped on " + s.lp_skipped + " (no reserves)" : "") + (s.lp_other_error ? `, other errors on ${s.lp_other_error}` : "") + ".",
  );
  if (s.lp_disabled > 0) {
    const alt = rep.pools.filter((p) => p.liquidity.ok).map((p) => short(p.pool));
    lines.push(
      alt.length
        ? `Pools of this pair that still accept liquidity: ${alt.join(", ")}`
        : "No pool of this pair accepted a liquidity simulation.",
    );
  }
  lines.push("");
  lines.push("Read-only: simulations are computed by the STON.fi API. Nothing is signed or sent. Not financial advice.");
  return lines.join("\n");
}
