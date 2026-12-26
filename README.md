# Collect

Collect is a static site with two Arkade Connect apps. Use a test wallet and test sats. The default build targets Mutinynet. The Connect package and wallet support are experimental.

| Open | What you can do |
| --- | --- |
| [Payment links](https://kukks.github.io/arkade-collect/#links) | Make a fixed one-time link, a fixed reusable link or a reusable link where the payer chooses the amount. Copy it or share the QR code. |
| [Split a bill](https://kukks.github.io/arkade-collect/#split) | Split a bill equally or by item. Assign shared items to multiple people and optionally exclude your own share. |
| [Activity](https://kukks.github.io/arkade-collect/#activity) | Reopen requests you created in this browser, view receipts or republish a request. |

## Try a payment

1. Use a build of [Arkade Wallet with Connect](https://github.com/arkade-os/wallet/pull/1215) on the same operator and network. Enable developer mode in the wallet or build it with `VITE_CONNECT_ENABLED=true`. Keep the wallet unlocked during pairing and approval.
2. Select **Connect wallet** in Collect. Scan the pairing QR with Arkade Wallet or copy the private pairing link into **Settings → Connected apps**. If the site has a trusted wallet URL configured, you can also open it directly.
3. Review the permissions and compare the complete addresses in both apps. The creator requests only `get_info`. Create a request and share the **payment link**. Keep the **pairing link** private.
4. Open the payment link in a different browser profile or device with another wallet. Choose a share or enter the amount if prompted. **Connect to pay** requests `get_info` and `ark_pay`. Verify the recipient, amount and network fee in the wallet before approving. Every new payment requires approval.
5. Check receipt status in the creator’s **Activity** and verify the actual payment in the receiving wallet. Disconnect Collect from the wallet’s **Connected apps** settings when finished.

**One-time links and bill shares require the creator to keep Collect open in the original browser.** The creator’s wallet can close after pairing. A suspended tab may need to be brought to the foreground. Reusable links accept payments while the creator is offline if a relay still serves the request.

### Splitting a receipt

Use **By item → Import receipt** to paste one item per line or pick a photo. English OCR runs locally using the bundled worker and language data. The photo stays in the browser. Review the parsed lines, correct names and prices, assign each item and enter tax and tip separately.

For prices like `Coffee 4.50`, select **My receipt uses decimal prices** before importing and enter the final total in sats. The decimal prices determine proportions. Collect does no exchange-rate lookup. For whole-sat prices the app adds up the items and extras itself. Tax and tip follow the item proportions. Shares are rounded once at the end so they add up to the exact total. A bill supports 2–20 people and up to 50 items. Everyone using the link can see all names, item assignments and payment status. Anyone with the link can pay any open share.

## Host on GitHub Pages

There is no application server, database service or private deployment key. The site uses the configured Nostr relays for messaging and the Arkade operator for network information and payment lookups. Internet access is required.

- **Prebuilt site** — Extract the static archive into the root of your Pages publishing branch. Keep `index.html`, `.nojekyll`, `assets/`, `ocr/` and the other files together. Select that branch and the root folder under **Settings → Pages → Deploy from a branch**.
- **Build from source** — Use this directory as the root of its own repository, including `.github/`, `vendor/` and the lockfile. Under **Settings → Pages**, choose **GitHub Actions**. Run **Publish Collect to Pages** from **Actions** on the default branch. The [Pages workflow](.github/workflows/pages.yml) runs the unit and browser tests and builds before deploying. It is manual so an ordinary push does not publish the site. See [GitHub’s custom workflow guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

Project paths such as `https://example.github.io/collect/#split` work without rewrite rules. Use a dedicated, trusted origin for wallet-connected code. Other projects under the same Pages hostname share the browser security origin. Keep the site URL stable once you distribute links. Opening `index.html` via `file://` is unsupported.

### Configuration

Use repository Actions variables for the workflow or copy [`.env.example`](.env.example) to `.env.local` for a local build. Build again after changes. All settings are public. Never put secrets in them.

| Variable | Default |
| --- | --- |
| `VITE_NETWORK` | `mutinynet` |
| `VITE_OPERATOR_URL` | `https://mutinynet.arkade.sh` |
| `VITE_RELAYS` | `wss://nostr.arkade.sh,wss://relay.damus.io` |
| `VITE_WALLET_URL` | Empty. Set only to a trusted HTTPS base URL for a Connect-enabled web wallet. |

Only loopback development endpoints may use HTTP or WS. Relays need to accept the event kinds used by Collect and Connect. Relay retention, public write policies and availability vary. The site serves its own fonts, QR code library, OCR worker and English data.

## How payment state works

- Each request has a new signing key, a separate read key and a signed, encrypted Nostr event. The fragment `#pay/<event-id>.<read-key>` stays out of the web request to the static host. Anyone with the full link can read and forward it. Relays can see event metadata and timing. Publicly shared links and old event copies cannot be recalled.
- Collect uses [NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md) envelopes. Experimental kinds 7851, 7852 and 7853 carry requests, owner status and payer reports. Ephemeral kinds 27851 and 27852 carry reservation requests and replies. The [pinned Connect SDK](vendor/README.md) handles wallet communication separately.
- For one-time requests and bill shares, the original browser serializes reservations in IndexedDB before it issues a grant. A second Collect payer cannot obtain the same slot. This coordinates cooperating clients. The underlying Arkade address can still receive independent transfers. Someone can hold a slot without finishing. There is no automatic timeout that could allow a second payment after the first was sent.
- A definitive decline releases a reservation. If the outcome is uncertain, check the wallet history first. Reopen the link in the original tab and use **Ask again with same ID** only with the original wallet connection. A failed report can be sent again without sending money again. If a link is stuck, reconcile with the recipient before creating a replacement.
- The creator checks the transaction ID, amount, destination script and output time against the configured operator. Collect rejects duplicate credit for a transaction within this browser. If the indexer lags, it retries once and offers **Republish and check receipts**. A matching output cannot establish the payer’s identity or which order a payment was intended for. Check the wallet before fulfilling an order.
- IndexedDB holds creator keys, local activity, reservations and payment attempts on this device. The Connect session is kept in tab session storage and requests a one-day expiry. The wallet retains its own spending keys. Clearing site data or losing the original profile can prevent recovery or future single-use grants. Closing the payer’s tab can lose access to a pending payment session.

## Develop and test

Use Node.js 24 and pnpm 10.25.0 in this directory.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

```sh
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
pnpm preview
```

`pnpm build` type-checks and writes the publishable site to `dist/`. The end-to-end suite serves its own production build under `/team/collect/` with a local WebSocket relay, the actual Connect client and wallet protocol, and a simulated ledger. It covers concurrent checkouts, late visitors, offline receipt delivery, a decline, delayed indexing, QR decoding and receipt OCR. Set `CHROME_PATH` to use an installed Chromium browser.

### Optional wallet integration test

Use an isolated [Arkade regtest](https://github.com/ArkLabsHQ/arkade-regtest) stack with the delegate and Nostr profiles, the operator at `localhost:7070`, a funded test faucet at `localhost:7011` and strfry at `localhost:7777`. In a [Connect-enabled wallet checkout](https://github.com/arkade-os/wallet/tree/7d72808e648b1462b928b588581442fb38006343), install dependencies and run `pnpm git-info` and `pnpm build:worker`. Set `WALLET_DIR` to the absolute path of that checkout, then run `pnpm test:regtest` from Collect.

The test requires free ports 3002 and 4206. It verifies the operator is on regtest, creates disposable wallets in isolated browser contexts, funds the payer with test sats and checks signed payment responses against the operator’s actual outputs. It uses a separate build directory and does not change the default site network.
