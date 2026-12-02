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
