// Money arrives as decimal strings. It is never parsed as a float.

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

export const USDC_DECIMALS = 6;

/** "46.5" → 46_500_000n at 6 decimals. Throws on anything that isn't a plain non-negative decimal. */
export function toBaseUnits(decimal: string, decimals: number): bigint {
  const m = DECIMAL.exec(decimal);
  if (!m) throw new Error(`not a decimal amount: ${decimal}`);
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error(`more than ${decimals} decimals: ${decimal}`);
  return BigInt((m[1] ?? "") + frac.padEnd(decimals, "0"));
}

/** Base units → whole cents, rounded up, as a decimal string ("26.08", "5"). */
export function baseUnitsToCentsUp(units: bigint, decimals: number): string {
  const perCent = 10n ** BigInt(decimals - 2);
  const cents = (units + perCent - 1n) / perCent;
  const whole = cents / 100n;
  const rest = cents % 100n;
  return rest === 0n ? whole.toString() : `${whole}.${rest.toString().padStart(2, "0")}`;
}

/** "184.00" → "$184", "52.3" → "$52.30", "1234.5" → "$1,234.50". */
export function formatUsd(decimal: string): string {
  const m = DECIMAL.exec(decimal);
  if (!m) throw new Error(`not a decimal amount: ${decimal}`);
  const whole = (m[1] ?? "0").replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (m[2] ?? "").replace(/0+$/, "");
  return frac === "" ? `$${whole}` : `$${whole}.${frac.padEnd(2, "0")}`;
}
