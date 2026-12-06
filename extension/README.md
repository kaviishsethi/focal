# bluff for X

The Tell sits in every post's action bar on x.com. Click it and Bluff reads the post, prices it as a basket (a
Phoenix perp plus a Jupiter prediction). Open the card or copy its link to share it in Telegram. No build step: this folder is the extension.

## Try it in 15 seconds

1. Start Bluff: `npm run start -w server` from the repo root. It serves `http://127.0.0.1:3000`.
2. Open `chrome://extensions` (in Arc it's `arc://extensions`, in Brave `brave://extensions`), turn on **Developer
   mode**, click **Load unpacked** and pick this `extension/` folder.
3. Open any post on `https://x.com`, then click The Tell (the notched eye) in its action bar, next to share.
4. Pick an amount to estimate the payoff, then open the card or copy its link. Call or fade from your group chat.

## Another server

Click the extension's icon, put your Bluff address (say `https://your-host.ts.net:10000`) under **bluff server**
and hit **save**. Chrome asks once for permission to reach that host. The dot turns green when `/healthz` answers.

## What's in here

| File | Job |
| --- | --- |
| `manifest.json` | Manifest V3. Runs on x.com and twitter.com, and can reach the local server. Any other server is an optional permission you grant from the popup. |
| `background.js` | The only code that talks to Bluff (`POST /api/takes`, `/healthz`), so X's content security policy never gets in the way. |
| `content.js` | Adds the button to each post and draws the ticket drawer in a closed shadow root, so no styles leak either way. |
| `popup.html`, `popup.js` | Server address, connection status, and a link to the dashboard. |
| `icons/` | The Tell (`docs/brand/bluff-mark.svg`) at 16, 32, 48 and 128 px. |
