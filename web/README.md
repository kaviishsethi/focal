# Bluff web

Two pages a member opens in iPhone Safari, served by the Bluff HTTP server on the same origin:

- `/setup`: the one link Bluff posts, once. Sign in with your phone number (Privy, which makes the wallet), say
  what Bluff should call you (the iMessage line gets no display names), let Bluff act on your calls (Privy's `addSigners` with the server's signer, under its one policy), add money with
  Apple Pay or USDC, done. A member who comes back lands on the first step they haven't finished. A link sent
  privately to a Telegram member or an iMessage email carries `?t=`, a one-time token. After sign in the page
  asks `/api/setup/link/preview` whose chat it is for, shows "link telegram" with "…1234 on telegram will call
  and pay from this wallet.", and sends the token to `/api/setup/link` only when the member taps "link it".
- `/access`: pause, resume or remove Bluff.

The page never signs a transaction. After setup, members "call" or "pay" in the chat, and Bluff's server signs only that,
for that amount.

```sh
npm run dev -w web     # Vite with the mock backend; add ?mock=<preset> (mock/fixtures.ts), e.g. /setup?mock=returning
npm run build -w web   # web/dist, served by the Bluff HTTP server
npm test -w web
```

Env (public values only): `VITE_PRIVY_APP_ID`, the Privy app ID. For local dev it falls back to `PRIVY_APP_ID` in the
repo's `.env`. Without it, dev uses the mock backend: sign-in succeeds at once and nothing leaves the browser.

Screenshots of every `/setup` and `/access` state at 390×844 are in `screenshots/`.
