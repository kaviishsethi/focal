# Bluff web

What a member opens in iPhone Safari from a link Bluff posts in iMessage: `/o/<offerId>` to Call an offer,
`/s/<splitId>` to pay their share of a split. Sign-in is Privy's phone login, shown only when an action needs it.
Members sign every transaction in their own embedded wallet; there are no server keys.

```sh
npm run dev -w web     # Vite with the mock API (mock/); try /o/demo, /o/nvda, /o/fed-no, /o/expired, /s/thai, /s/tacos, /s/settled
npm run build -w web   # web/dist, served later by the Bluff HTTP server from the same origin
npm test -w web
```

Env (public values only):

- `VITE_PRIVY_APP_ID`: the Privy app ID. For local dev it falls back to `PRIVY_APP_ID` in the repo's `.env`.
- `VITE_SOLANA_RPC_URL`: Solana mainnet RPC.

With both set, the app uses Privy and the RPC. In dev without them, it uses the mock wallet: sign-in succeeds at once,
the balance starts at $20 and nothing is broadcast.

Screenshots of every fixture state at 390×844 are in `screenshots/`.
