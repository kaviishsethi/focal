import { jupiterCategories, JupiterClient } from "./jupiter.ts";
import { PhoenixClient } from "./phoenix.ts";
import type { EventMarket } from "../basket/index.ts";

const phoenix = new PhoenixClient();
const jupiter = new JupiterClient();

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

try {
  await phoenixSmoke();
  await jupiterSmoke();
  console.log(`Refusals: Phoenix=${phoenix.refused}, Jupiter=${jupiter.refused}`);
} finally {
  phoenix.stop();
  jupiter.stop();
}
