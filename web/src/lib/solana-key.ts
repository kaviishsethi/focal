// Client-side Solana private key normalization for Privy wallet import.
// Accepts Phantom/Solflare base58 private keys or Solana CLI 64-byte JSON arrays ([12, 34, ...]).
// Keys stay strictly in browser memory and are passed directly to Privy's client SDK.

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_KEY = /^[1-9A-HJ-NP-Za-km-z]{43,128}$/;

function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i]!;
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j]! << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i]!]!;
  }
  return out;
}

/**
 * Normalizes a pasted Solana private key into base58 for Privy's `importWallet`, or returns null if invalid.
 * Supports:
 *   - Base58 private keys (Phantom, Solflare, Backpack)
 *   - 64-byte (or 32-byte) JSON byte arrays (Solana CLI `id.json`)
 */
export function normalizeSolanaPrivateKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed) || (parsed.length !== 64 && parsed.length !== 32)) return null;
      const bytes = new Uint8Array(parsed.length);
      for (let i = 0; i < parsed.length; i++) {
        const value = parsed[i];
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 255) return null;
        bytes[i] = value;
      }
      return encodeBase58(bytes);
    } catch {
      return null;
    }
  }
  return BASE58_KEY.test(trimmed) ? trimmed : null;
}

/** Shortens a Solana address for display: "AjWo…UXsE". */
export function shortAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}
