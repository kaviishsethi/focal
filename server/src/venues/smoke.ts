import type { EventMarket, PriceBelief } from "../basket/index.ts";
import { LiveCatalogProvider } from "./catalog.ts";
import { jupiterCategories, JupiterClient } from "./jupiter.ts";
import { PhoenixClient } from "./phoenix.ts";

// Use the sampled crypto page as the cache and keep all Jupiter reads on one limiter.
class SmokeJupiter extends JupiterClient {
  crypto: readonly EventMarket[] = [];

  override events(): readonly EventMarket[] {
    return this.refused ? [] : this.crypto;
  }
}

const phoenix = new PhoenixClient();
const jupiter = new SmokeJupiter();
const provider = new LiveCatalogProvider(undefined, {}, { phoenix, jupiter });

const phoenixSmoke = async () => {
  await phoenix.refreshMarkets();
  await phoenix.refreshMarks();
  const now = Date.now();
  const { instruments, perps } = phoenix.forTime(now);
  const marks = instruments.filter(({ symbol }) => phoenix.mark(symbol)).length;
  console.log(`Phoenix markets: ${instruments.length}; marks returned: ${marks}; fresh marks on valid perp specs: ${perps.length}`);
  for (const symbol of ["AAPL", "BTC", "GOLD", "NVDA", "SOL"]) {
    const mark = phoenix.mark(symbol);
    console.log(mark ? `  ${symbol}: ${mark.markPrice.price}, mark age ${now - mark.asOf} ms, fetched ${now - mark.fetchedAt} ms ago`
      : `  ${symbol}: no mark`);
  }
};

const jupiterSmoke = async () => {
  let candidate: EventMarket | undefined;
  for (const category of jupiterCategories) {
    const page = await jupiter.page(category);
    if (category === "crypto" && page) jupiter.crypto = page.markets;
    console.log(page ? `Jupiter ${category}: ${page.eventCount} events, ${page.markets.length} parsed markets`
      : `Jupiter ${category}: unavailable`);
    candidate ??= page?.markets.find((market) => market.status === "open" && market.closesAt > Date.now());
  }
  if (candidate && !jupiter.refused) {
    const start = performance.now();
    const quotes = await jupiter.refreshMarkets([candidate.marketId], [candidate]);
    console.log(`Jupiter refreshMarkets: ${quotes.size}/1 quotes, ${Math.round(performance.now() - start)} ms`);
  } else {
    console.log("Jupiter refreshMarkets: skipped (no available candidate)");
  }
};

const prepareSmoke = async () => {
  // Refresh just the marks after the paced Jupiter sampling.
  await phoenix.refreshMarks();
  const belief: PriceBelief = {
    id: "smoke", memberId: "smoke", groupId: "smoke", messageIds: ["smoke"],
    quote: "BTC is going up over the next few weeks", at: Date.now(),
    kind: "price", subject: "bitcoin", ticker: "BTC", assetClass: "crypto", direction: "up",
    horizon: "weeks", confidence: "high", tell: null,
  };
  const start = performance.now();
  const decide = await provider.prepareBelief(belief, async () => []);
  const elapsed = Math.round(performance.now() - start);
  const decision = decide({ id: "smoke", name: "Smoke" }, [], Date.now());
  const result = decision.kind === "offer" ? decision.basket.legs.map(({ kind }) => kind).join(" + ") : decision.reason;
  console.log(`prepareBelief (BTC up, a few weeks): ${elapsed} ms (${result})`);
};

try {
  await phoenixSmoke();
  await jupiterSmoke();
  await prepareSmoke();
  console.log(`Refusals: Phoenix=${phoenix.refused}, Jupiter=${jupiter.refused}`);
} finally {
  await provider.stop();
}
