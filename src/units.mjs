// Exact decimal <-> integer unit conversion using BigInt. No floating point.

export function toUnits(amount, decimals) {
  const s = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`Invalid amount "${amount}". Use a positive decimal like 1 or 0.5.`);
  const [whole, frac = ""] = s.split(".");
  if (frac.length > decimals) {
    throw new Error(`Amount "${amount}" has more than ${decimals} decimal places.`);
  }
  const units = BigInt(whole + frac.padEnd(decimals, "0"));
  if (units <= 0n) throw new Error("Amount must be greater than zero.");
  return units.toString();
}

export function fromUnits(units, decimals, maxFrac = 6) {
  let n = BigInt(units);
  const neg = n < 0n;
  if (neg) n = -n;
  const base = 10n ** BigInt(decimals);
  const whole = n / base;
  let frac = (n % base).toString().padStart(decimals, "0");
  if (decimals > maxFrac) frac = frac.slice(0, maxFrac);
  frac = frac.replace(/0+$/, "");
  // Do not show a non-zero amount as 0 just because it is below the display precision.
  if (!frac && n % base !== 0n) return (neg ? ">-" : "<") + "0." + "0".repeat(maxFrac - 1) + "1";
  return (neg ? "-" : "") + whole.toString() + (frac ? "." + frac : "");
}

export function pct(fraction, digits = 4) {
  if (fraction === undefined || fraction === null || fraction === "") return "n/a";
  const n = Number(fraction);
  if (!Number.isFinite(n)) return String(fraction);
  return (n * 100).toFixed(digits) + "%";
}
