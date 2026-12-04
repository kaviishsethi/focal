import { MICRO_PER_CENT, MICRO_PER_USD } from "./config.ts";

export function divideUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

export function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

// Convert venue decimals through their text representation, including JSON numbers.
export function decimalToMicro(value: string | number): bigint {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) throw new TypeError("Expected a nonnegative venue decimal");
  const [, whole, fraction = "", exponent = "0"] = match;
  const power = Number(exponent) - fraction.length;
  if (!Number.isSafeInteger(power) || Math.abs(power) > 324) {
    throw new RangeError("Venue decimal exponent is out of range");
  }
  const units = BigInt(whole + fraction) * MICRO_PER_USD;
  return power >= 0 ? units * 10n ** BigInt(power) : units / 10n ** BigInt(-power);
}

export function formatMoney(micro: bigint): string {
  const cents = abs(micro) / MICRO_PER_CENT;
  const dollars = cents / 100n;
  const remainder = cents % 100n;
  const sign = micro < 0n && cents > 0n ? "-" : "";
  return remainder === 0n
    ? `${sign}$${dollars}`
    : `${sign}$${dollars}.${String(remainder).padStart(2, "0")}`;
}

const thousands = (whole: bigint) => whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * A market price as a card shows it, rounded down: "$97,432" from $1,000, "$182.40" from $1, and "$0.1234" under it
 * (at most four significant decimals, trailing zeros dropped).
 */
export function formatPrice(micro: bigint): string {
  if (micro < 0n) throw new RangeError("A price is never negative");
  if (micro >= 1_000n * MICRO_PER_USD) return `$${thousands(micro / MICRO_PER_USD)}`;
  if (micro >= MICRO_PER_USD) {
    const cents = micro / MICRO_PER_CENT;
    return `$${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
  }
  const decimals = String(micro).padStart(6, "0");
  const leading = decimals.length - decimals.replace(/^0+/, "").length;
  const kept = decimals.slice(0, Math.min(6, leading + 4)).replace(/0+$/, "");
  return `$0.${kept || "0"}`;
}
