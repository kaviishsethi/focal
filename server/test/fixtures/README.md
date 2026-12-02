# Basket fixtures

- `phoenix-markets.json` keeps the seven curated rows from the recorded Phoenix exchange market list. `phoenix-marks.json` collects the six recorded marks. Phoenix did not record an ETH mark. `phoenix-ob_NVDA.json` and `phoenix-cal_us_equities_extended.json` are the recorded NVDA book and equity-hours calendar for reference. They do not gate 1x perp quotes.
- `jupiter-events.json` reconstructs the event envelope and flat market fields from the 2 December Jupiter crawl in `samples/research-outputs.txt` and its response examples. The crawl prints market close times to the minute. Unreported per-market volumes use zero. Re-check the Jupiter shapes against live responses before integration.
- `jupiter-thin-book.json` reconstructs the documented book shape from the recorded decimal bid levels and quantities for `POLY-7405315`.
- `jupiter-demo-books.constructed.json` supplies constructed depth at recorded quoted prices for the demo and tests. The recordings did not include these books. A market missing a book cannot receive an event leg.
