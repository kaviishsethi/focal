# Basket fixtures

## Recorded

- `phoenix-markets.json` holds all 115 rows of the recorded Phoenix exchange market list (2 Dec 2026, about 00:58 UTC),
  trimmed to the fields the parser reads: symbol, marketStatus, baseLotsDecimals, tickSize, takerFee, isolatedOnly,
  and `metadata.name` and `metadata.assetClass`. PUMP, kBONK, kSHIB and kPEPE have negative lot decimals, so they are
  instruments without a usable perp spec.
- `phoenix-marks.json` collects the six recorded marks (BTC, GOLD, SOL, NVDA, TSLA, AAPL). Every other market,
  ETH included, is unpriced and gets no perp leg.
- `phoenix-ob_NVDA.json` and `phoenix-cal_us_equities_extended.json` are the recorded NVDA book and equity-hours
  calendar, kept for reference. They do not gate 1x perp quotes.
- `jupiter-catalog.json` uses the documented `/events?includeMarkets=true` envelope, built from the 2 December crawl in
  `jupiter/samples/research-outputs.txt`: 404 events, of which 20 have the 247 market rows the crawl printed. Events
  without rows have `markets: []` and are untradable. Market close times are in seconds, to the minute the crawl
  printed. buyYes, sellYes and buyNo prices are recorded. Nested markets carry no `eventId`, and per-market volume was
  not printed, so it defaults to zero. Event `category` is recorded. The crawl did not print the markets'
  settlement rules (`rulesPrimary`, `rulesSecondary`), so every market's rules are null.
- `jupiter-thin-book.json` reconstructs the documented book shape from the recorded levels for `POLY-7405315`.
- `jupiter-resolved-markets.json` holds four markets read from Jupiter's public prediction API on 2 Dec 2026 at about
  19:12 UTC, without a key, keyed by market ID and trimmed to marketId, eventId (only `GET /markets/{id}` returns
  it), status, result, marketResultPubkey, title, openTime, closeTime, resolveAt and pricing. `POLY-7484430` (resolved
  no, before its close time) and `POLY-3380921` (still "open" with a null result, a day past its close time) are
  `GET /markets/{id}` replies. `POLY-3380923` (resolved yes) and `POLY-3215006` (open, a one-sided book on each side)
  are rows of `GET /events?includeMarkets=true` for esports and economics. Every resolved market read that day had
  status "closed", a lowercase "yes" or "no" result and all prices zero; an empty ask reads $1, the mirror of a $0 bid
  on the other side.

## Constructed

- `sellNoPriceUsd` in `jupiter-catalog.json` is $1 minus `buyYesPriceUsd`, which is how a binary market prices it; the
  crawl did not print it. A zero-priced row gets zero.
- `jupiter-demo-books.constructed.json` supplies YES depth at recorded quoted prices for six markets. Tests load it
  through `loadCatalog("explicit")`; a market without a book cannot receive an event leg there.
- `loadCatalog("quoted")`, which the bot and the conversion CLI use, gives every market without a recorded book 100
  contracts of depth at its quoted buy prices on both sides. This is demo depth only; real fills need live books.

Re-check the Jupiter shapes against live responses before integration.

## Execution (`execution/`)

- `recorded-transactions.json` holds four mainnet transactions as raw base64, read from public RPC on 2 Dec 2026, with
  the fee payer of each: three Jupiter `CreateOrder2` orders (`Q46gxg8i…` deposits 93,000,000, `5MEKBFa8…` 50,000,000,
  `nW4oEAAb…` 35,821,039, all in JupUSD) and Phoenix's app's sponsored deposit `59e2Wkcf…`, whose Ember deposit
  (160,000) loads its mints from Phoenix's lookup table.
- `swap-v2-build.json` is Jupiter's recorded `GET /swap/v2/build` response for $0.50 of USDC to SOL for a random taker,
  as the execution design note recorded it. The execution tests re-amount it and use its taker as the member.
- `phoenix-lookup-table.json` holds the 203 addresses of Phoenix's lookup table `BnouXqk6…`, read from public RPC on
  2 Dec 2026 (slot in the file). The compile tests resolve a Phoenix open and close against it; USDC sits at index 7 and
  PhUsd at 13.
- The recorded `CreateOrder2` orders bear out what their two strings are: the order account is
  PDA("order", owner, first string) and the position PDA("position", second string, owner, isYes), so the second is the
  hashed market ID (`decode.test.ts`).

## iMessage (`imessage/`)

- `message.received.json`, `message.sent.json`, `reaction.added.json` and `reaction.removed.json` are messages.dev
  webhook deliveries built from the examples in its docs (`concepts/webhooks.md` and `llms.txt`, read 2 Dec 2026), with
  the docs' 555 numbers. No account has sent one yet. The removal reuses the addition's `rxn_` ID, the case Bluff
  guards against.
- `demo/` is the demo thread as messages.dev deliveries, constructed, for `npm run imessage:replay` and its test.
