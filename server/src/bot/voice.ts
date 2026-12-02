import { assets } from "../basket/config.ts";
import type { OfferText } from "../basket/index.ts";
import { botConfig } from "./config.ts";

const dares = ["you keep saying that", "never put a dollar on it"] as const;
const assetNames = Object.values(assets).flatMap(({ aliases }) => [...aliases]);

export function dareLine(messageId: string): string {
  return Number(messageId) % dares.length === 0 ? dares[0] : dares[1];
}

export function stockLine(text: string): string | undefined {
  if (/\b(?:are|r) (?:you|u) (?:a )?(?:real )?bot\b|\bis this (?:a )?bot\b/i.test(text)) {
    return "yeah. still better at this than you.";
  }
  if (/\bwhat (?:should (?:i|we) buy|(?:do (?:i|we)|to) buy|would you buy)\b/i.test(text)) {
    return "i don't do picks. say what you think and i'll back it.";
  }
  const asset = text.match(/\b(?:what (?:do you think (?:of|about)|(?:is )?your take on)|thoughts on)\s+(.+?)[?!.\s]*$/i)?.[1];
  if (asset && (/^\$[a-z][a-z0-9]{0,9}$/i.test(asset) || /^[A-Z]{2,6}$/.test(asset)
    || assetNames.some((name) => name === asset.toLowerCase()))) {
    return "i don't have takes. you do.";
  }
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function offerCard(text: OfferText, recorded = true): string | undefined {
  const [quote = "", ...lines] = text.card.lines;
  const label = botConfig.recordedPricesLabel;
  if ([quote, ...lines, ...(recorded ? ["", label] : [])].join("\n").length > botConfig.send.maxTextLength) return undefined;
  return [
    `<blockquote>${escapeHtml(quote)}</blockquote>`,
    ...lines.map(escapeHtml),
    ...(recorded ? ["", `<b>${escapeHtml(label)}</b>`] : []),
  ].join("\n");
}
