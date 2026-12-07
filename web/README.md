# focal web

The pages a member opens in iPhone Safari, served by the focal HTTP server on the same origin:

- `/setup`: the one link focal posts, once. Sign in with your phone number (Privy, which makes the wallet), say
  what focal should call you (the iMessage line gets no display names), let focal act on your calls (Privy's `addSigners` with the server's signer, under its one policy), add money with
  Apple Pay or USDC, done. A member who comes back lands on the first step they haven't finished. A link sent
  privately to a Telegram member or an iMessage email carries `?t=`, a one-time token. After sign in the page
  looks up which chat the link belongs to, shows "link telegram" with "…1234 on telegram will call
  and pay from this wallet.", and sends the token to `/api/setup/link` only when the member taps "link it".
- `/access`: pause, resume or remove focal.
- `/dashboard`: the member's investing app: Home, Explore, Portfolio, Agents and Activity.

The page never signs a transaction. After setup, members "call" or "pay" in the chat, and focal's server signs only that,
for that amount.

```sh
npm run dev -w web     # Vite with the mock backend; add ?mock=<preset> (mock/fixtures.ts), e.g. /setup?mock=returning
npm run build -w web   # web/dist, served by the focal HTTP server
npm test -w web
```

Env (public values only): `VITE_PRIVY_APP_ID`, the Privy app ID. For local dev it falls back to `PRIVY_APP_ID` in the
repo's `.env`. Without it, dev uses the mock backend: sign-in succeeds at once and nothing leaves the browser.

