# Collect

Collect runs on GitHub Pages and uses Nostr to share payment links and bills. It opens Arkade Wallet for address sharing and payments. Experimental Arkade Connect pairing is also available.

| App | Mutinynet · Test sats | Bitcoin mainnet · Real bitcoin |
| --- | --- | --- |
| Payment links | [Create a test link](https://kukks.github.io/arkade-collect/#links) | [Create a mainnet link](https://kukks.github.io/arkade-collect/?network=bitcoin#links) |
| Split a bill | [Split a test bill](https://kukks.github.io/arkade-collect/#split) | [Split a mainnet bill](https://kukks.github.io/arkade-collect/?network=bitcoin#split) |
| Activity | [Test requests](https://kukks.github.io/arkade-collect/#activity) | [Mainnet requests](https://kukks.github.io/arkade-collect/?network=bitcoin#activity) |

Use Mutinynet first. It remains the default for existing links. The network switch opens a new form on the chosen network. A mainnet link carries `?network=bitcoin` and an encrypted request bound to that network and operator. Check the network banner before continuing. Collect checks the operator’s current payment limits for each payable share and each new payment.

## Try a payment

1. Select **Connect wallet**. Copy your Arkade address or unified Bitcoin link from **Receive** in [arkade.money](https://arkade.money/) for Bitcoin or [arkade-wallet.pages.dev](https://arkade-wallet.pages.dev/) for Mutinynet. Paste it into Collect and choose **Check address**. Collect uses only the Arkade address.
2. Compare the full address before confirming. With a wallet that supports [private callbacks](https://github.com/arkade-os/wallet/pull/1215), you can also choose **Use a private wallet redirect** and share your address directly from the web or installed wallet. Return in the same browser profile to restore your draft.
3. Make a one-time link, a reusable link with a fixed or payer-chosen amount, or a bill. Share the payment link or QR code with the payer.
4. On another device or browser profile, open the link, select a share or enter an amount if needed, and choose **Pay in Arkade**. Check the full destination, amount and fee in the wallet. Approve if correct. Use the wallet’s return option when available. With older wallets, reopen the payment link and use **Check payment** with the transaction ID from your wallet.
5. Collect checks the returned transaction ID against an output for the expected amount and destination. The creator independently checks the payment in **Activity** and should verify it in the receiving wallet before fulfilling an order.

**One-time links and bill shares require the creator to keep Collect open in the original browser.** The creator’s wallet can close after sharing an address. A suspended tab may need to be brought to the foreground. Reusable links accept payments while the creator is offline if a relay still serves the request.

### Wallet redirects and privacy

Collect uses [Arkade Wallet app links](https://github.com/arkade-os/wallet/pull/1215). The HTTPS wallet link wraps a `web+arkade://connect` or `web+arkade://send` intent in the fragment. A send carries the Arkade address and exact amount in a Bitcoin payment URI. Approval happens in the wallet’s own window. No iframe or app server is needed.

Collect sends only `callback_fragment`. A compatible wallet returns to a URL like `?network=bitcoin#return=<id>&status=sent&txid=<id>`. The browser omits the entire fragment from its HTTP request to GitHub Pages. This keeps the address, public key, transaction ID and return identifier out of the host’s request logs. Older wallets never receive a query callback to fall back to. They can still send a payment, even if they cannot return to Collect.

Collect clears the result from the address bar before checking it. The random return identifier is single-use, network-bound and expires after 30 minutes. The draft and checkout read key stay in this browser. Used records are deleted on return and abandoned records are removed on the next handoff after expiry. Fragments are visible to scripts running on the page. The selected Arkade operator sees the transaction ID when Collect verifies the payment.

If you leave the wallet without a clear result, open the original link in the same browser, select the same share, and use **Check payment** with the transaction ID from your wallet. This only checks the operator’s index. It never sends again. If the wallet has no matching payment, reconcile with the recipient before replacing a reserved request.

### Pair over Nostr

With an [Arkade Connect wallet](https://github.com/arkade-os/wallet/pull/1215) on the same operator, enable developer mode or build with `VITE_CONNECT_ENABLED=true`. Choose **Pair via Nostr with a QR code** when creating a link or **Connect to pay** during checkout. Scan the QR, open an installed Connect wallet, or paste the private pairing link in **Settings → Connected apps**. Keep the wallet open, review the permissions and compare both addresses. The creator requests `get_info`. The payer requests `get_info` and `ark_pay`. Each new payment still needs approval. Keep the pairing link private and disconnect in the wallet when finished.

### Splitting a receipt

Use **By item → Import receipt** to paste one item per line or pick a photo. English OCR runs locally using the bundled worker and language data. The photo stays in the browser. Review the parsed lines, correct names and prices, assign each item and enter tax and tip separately.

For prices like `Coffee 4.50`, select **My receipt uses decimal prices** before importing and enter the final total in sats. The decimal prices determine proportions. Collect does no exchange-rate lookup. For whole-sat prices the app adds up the items and extras itself. Tax and tip follow the item proportions. Shares are rounded once at the end so they add up to the exact total. A bill supports 2–20 people and up to 50 items. Everyone using the link can see all names, item assignments and payment status. Anyone with the link can pay any open share.

### Group expenses

Open **Split a bill → Group**. Add the people on the trip, enter expenses in whole sats and select who paid and who shared each expense. You can save one draft per network in this browser and resume it from Group. Adding a person leaves existing priced expenses unchanged.

Collect rounds each person's total share once, offsets what they paid, then pairs the largest remaining debt with the largest remaining credit until everyone is even. Check the names and paste a distinct Arkade address for each person who is owed sats. Only their receiving addresses are included. Creating a settlement publishes a fixed snapshot. Everyone with the link can see the group, expenses, addresses and transfer status. Avoid creating another link for the same expenses.

Keep the organizer tab open. Each transfer has its own reservation and goes straight to the listed recipient. Check the full destination with them before approving. An indexed output confirms the amount and destination, but anyone with the link can pay a transfer.

## Host on GitHub Pages

There is no application server, database service or private deployment key. The site uses the configured Nostr relays for messaging and the Arkade operator for network information and payment lookups. Internet access is required.

- **Prebuilt site** — Extract the static archive into the root of your Pages publishing branch. Keep `index.html`, `.nojekyll`, `assets/`, `ocr/` and the other files together. Select that branch and the root folder under **Settings → Pages → Deploy from a branch**.
- **Build from source** — Use this directory as the root of its own repository, including `.github/`, `vendor/` and the lockfile. Under **Settings → Pages**, choose **GitHub Actions**. The [Pages workflow](.github/workflows/pages.yml) tests and builds each push to `main`. To publish, run **Publish Collect to Pages** from **Actions** on the default branch. A manual run repeats the tests and deploys the resulting build. See [GitHub’s custom workflow guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

Project paths such as `https://example.github.io/collect/#split` work without rewrite rules. Use a dedicated, trusted origin for wallet-connected code. Other projects under the same Pages hostname share the browser security origin. Keep the site URL stable once you distribute links. Opening `index.html` via `file://` is unsupported.

### Configuration

Use repository Actions variables for the workflow or copy [`.env.example`](.env.example) to `.env.local` for a local build. Build again after changes. All settings are public. Never put secrets in them.

| Variable | Default |
| --- | --- |
| `VITE_NETWORK` | Empty. Both networks are available, starting on Mutinynet. |
| `VITE_OPERATOR_URL` | `https://mutinynet.arkade.sh` for Mutinynet and `https://arkade.computer` for Bitcoin. |
| `VITE_RELAYS` | `wss://nostr.arkade.sh,wss://relay.damus.io` |
| `VITE_WALLET_URL` | Empty. Set only to a trusted HTTPS base URL for a Connect-enabled web wallet. |
| `VITE_APP_LINK_URL` | The official web wallet for each built-in operator. Set explicitly for custom operators supporting wallet redirects. |

Setting any network, operator or wallet override produces a single-network build. Set `VITE_NETWORK` explicitly when overriding an endpoint. Changing only the relays preserves both networks. URL parameters cannot supply an operator or wallet origin.

Only loopback development endpoints may use HTTP or WS. Relays need to accept the event kinds used by Collect and Connect. Relay retention, public write policies and availability vary. The site serves its own fonts, QR code library, OCR worker and English data.

## How payment state works

- Each request has a new signing key, a separate read key and a signed, encrypted Nostr event. The fragment `#pay/<event-id>.<read-key>` stays out of the web request to the static host. Anyone with the full link can read and forward it. Relays can see event metadata and timing. Publicly shared links and old event copies cannot be recalled.
- Collect uses [NIP-44 v2](https://github.com/nostr-protocol/nips/blob/master/44.md) envelopes. Experimental kinds 7851, 7852 and 7853 carry requests, owner status and payer reports. Ephemeral kinds 27851 and 27852 carry reservation requests and replies. The [pinned Connect SDK](vendor/README.md) handles wallet communication separately.
- For one-time requests and bill shares, the original browser serializes reservations in IndexedDB before it issues a grant. A second Collect payer cannot obtain the same slot. This coordinates cooperating clients. The underlying Arkade address can still receive independent transfers. Someone can hold a slot without finishing. There is no automatic timeout that could allow a second payment after the first was sent.
- A definitive decline releases a reservation. If the outcome is uncertain, check the wallet history first. Redirect payments only support **Check payment**. For Connect, use **Ask again with same ID** only with the original wallet connection. A failed report can be sent again without sending money again.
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

Use an isolated [Arkade regtest](https://github.com/ArkLabsHQ/arkade-regtest) stack with the delegate and Nostr profiles, the operator at `localhost:7070`, a funded test faucet at `localhost:7011` and strfry at `localhost:7777`. In a [Connect-enabled wallet checkout with fragment callbacks](https://github.com/arkade-os/wallet/pull/1215), install dependencies and run `pnpm git-info` and `pnpm build:worker`. Set `WALLET_DIR` to the absolute path of that checkout, then run `pnpm test:regtest` from Collect. For a wallet without Connect or private redirects, run `pnpm test:regtest -g "manual return"`.

The tests require free ports 3002 and 4206. They verify the operator is on regtest, create disposable wallets in isolated browser contexts and fund the payer with test sats. They exercise both Connect pairing and a full redirect from bill creation through payment and return, checking the result against the operator’s actual outputs. They use a separate build directory and leave the default site network unchanged.
