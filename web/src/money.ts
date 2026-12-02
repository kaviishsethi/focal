// Money arrives as decimal strings. It is never parsed as a float.

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** "184.00" → "$184", "52.3" → "$52.30", "1234.5" → "$1,234.50". */
export function formatUsd(decimal: string): string {
  const m = DECIMAL.exec(decimal);
  if (!m) throw new Error(`not a decimal amount: ${decimal}`);
  const whole = (m[1] ?? "0").replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (m[2] ?? "").replace(/0+$/, "");
  return frac === "" ? `$${whole}` : `$${whole}.${frac.padEnd(2, "0")}`;
}

/** True when a decimal amount is more than zero. */
export function positive(decimal: string): boolean {
  return DECIMAL.test(decimal) && /[1-9]/.test(decimal);
}
