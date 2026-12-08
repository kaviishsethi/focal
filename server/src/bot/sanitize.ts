// Shared output sanitizer and PII redactor for model-generated chat/portfolio text.
// Blocks bare domains, Telegram/shortlinks, Solana addresses, HTML tags, financial advice,
// and fake trade-execution claims across DM replies, catalyst lookups, and portfolio copy.
import { createHash } from "node:crypto";
import { cleanChatText } from "../basket/render.ts";

const htmlTag = /<\s*\/?\s*[a-z][^>]*>/i;
const bareLink = /\b(?:www\.|t\.me\/|tg:\/\/|bit\.ly\/|tinyurl\.com\/|linktr\.ee\/|https?:\/\/)/i;
const bareDomain = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|io|co|gg|me|xyz|app|dev|example|ly|gl|to|sh|cc|tv|info|biz|finance|trade|bet|market|money|crypto|sol|eth|uk|us|ca|de|fr|jp|au|in|ru|cn|gov|edu)(?:\/\S*)?\b|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ai\/\S+/i;
const solanaAddress = /(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/;
const adviceOrFakeFill = /\b(?:buy\s+the\s+dip|strong\s+buy|strong\s+sell|screaming\s+buy|best\s+buy|top\s+pick|load\s+up|price\s+target|target\s+price|financial\s+advice|you\s+should\s+(?:buy|sell|long|short)|i\s+recommend(?:\s+(?:buying|selling|longing|shorting))?|i(?:'d|\s+would)\s+(?:go\s+)?(?:long|short|buy|sell)|you\s+could\s+(?:go\s+)?(?:long|short|buy|sell)|buy\s+(?:\$?[a-z]{2,6}\s+)?now|guaranteed|will\s+(?:go\s+up|rally|moon|rip|soar|double|triple))\b|\b(?:i|we)\s+(?:just\s+)?(?:bought|invested|executed|sold|sent|wired|transferred|filled)\b/i;

/** Normalizes curly quotes/apostrophes to straight ASCII so deterministic and LLM text match cleanly. */
export function normalizeQuotes(text: string): string {
  return text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
}

/** True when model-generated text contains phishing links, addresses, markup, advice, or fake trade claims. */
export function hasUnsafeModelText(raw: string): boolean {
  const normalized = normalizeQuotes(raw);
  return htmlTag.test(normalized)
    || bareLink.test(normalized)
    || bareDomain.test(normalized)
    || solanaAddress.test(normalized)
    || adviceOrFakeFill.test(normalized);
}

/**
 * Shared sanitizer for model-written chat lines (DM replies and catalyst/research answers).
 * Strips markdown links/formatting first, then rejects the entire line if any unsafe token remains.
 */
export function sanitizeModelChatText(
  raw: string | null | undefined,
  options: { maxChars: number; extraReject?: RegExp; ensurePeriod?: boolean },
): string | null {
  if (!raw) return null;
  const normalized = normalizeQuotes(raw);
  if (htmlTag.test(normalized)) return null;
  const stripped = normalized
    .replace(/\(\s*\[[^\]]+\]\([^)]+\)(?:\s*[,;]\s*\[[^\]]+\]\([^)]+\))*\s*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, (_, label: string) =>
      bareLink.test(label) || bareDomain.test(label) ? "" : label)
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[*_`#]+/g, "")
    .replace(/!+/g, ".");
  if (hasUnsafeModelText(stripped)) return null;
  const cleaned = cleanChatText(stripped)
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,?])/g, "$1")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  if (options.extraReject?.test(cleaned)) return null;
  const clipped = cleaned.length <= options.maxChars
    ? cleaned
    : `${cleaned.slice(0, options.maxChars - 1).replace(/\s+\S*$/, "")}…`;
  if (options.ensurePeriod) {
    return /[.…?]$/.test(clipped) ? clipped : `${clipped}.`;
  }
  return clipped;
}

/** Redacts DM phone/email/user handles from log metadata while keeping group IDs readable. */
export function redactGroupId(groupId: string): string {
  if (!groupId.startsWith("dm:")) return groupId;
  const parts = groupId.split(":");
  const prefix = parts.slice(0, 2).join(":");
  const digest = createHash("sha256").update(groupId).digest("hex").slice(0, 10);
  return `${prefix}:${digest}`;
}
