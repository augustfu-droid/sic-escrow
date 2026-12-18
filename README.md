# SIC Task Board

A zero-build, read-only board for [SICEscrow](../../) tasks on **Base mainnet**.
It reads the contract directly through public JSON-RPC — no wallet, no backend,
no indexer to trust, no tracking.

Part of the W1-1 delivery for [siccfo/sic-escrow#24](https://github.com/siccfo/sic-escrow/issues/24).

> **Live preview:** _pending fork deploy_ — run the included Pages workflow (see
> [Deploy to GitHub Pages](#deploy-to-github-pages)) and put the resulting URL
> here and in the PR. On a fork the site is `https://<owner>.github.io/sic-escrow/`.

![Live board showing tasks 1–4, read from SICEscrow on Base mainnet](screenshots/live-desktop.png)

## What it does

- Reads `VERSION()`, `nextTaskId()`, `totalEscrowed()` and the latest block in
  one JSON-RPC batch, then `getTask(1..nextTaskId-1)` pinned to that block in
  batches (25 per call) — one coherent snapshot.
- Shows, for every task: **id**, **status name**, **amount in USDC**, **deadline
  (UTC and relative)**, **poster**, **worker** and **specHash** (plus posted-at,
  submitted-at, fee snapshot, result hash, dispute-reason hash and ABI layout
  under “More on-chain fields”).
- **Open tasks are kept visible and visually distinct**: sorted first, green
  accent border and badge. Assigned / Submitted / Disputed are amber; settled
  ones are slate.
- **Filter by status**: All plus all eight SICEscrow statuses, with counts.
- **BaseScan**: every card links to the contract's BaseScan page, plus the
  posting transaction when the `TaskPosted` log was verified; poster/worker
  addresses link to their BaseScan pages. Header shows contract address,
  version, chain, `nextTaskId`, total escrowed, RPC and last-read time.
- **RPC resilience**: configurable public endpoints with fallback, batched
  calls, retry with backoff, `429` / `Retry-After` handling, per-request timeout
  and an overall deadline. A failure shows a clear panel with the endpoints and
  attempts tried, plus a Retry button. No polling: data loads once per page load
  or when you press Refresh.
- **Both task layouts**: v0.3 (11 ABI words, live today) and v0.4 drafts (13 and
  15 words) decode from the ABI word count and are cross-checked against
  `VERSION()`.
- **Honest amounts**: closed tasks have `getTask().amount == 0` because the
  contract zeroes it at settlement. Original posted amounts are recovered from
  `TaskPosted` logs and used **only after** the log matches the live task's id,
  poster, deadline, specHash and fee snapshot. If that cannot be verified the
  card says “posted amount unknown” instead of guessing.
- Zero dependencies, no build step, no CDN assets, no cookies/localStorage, no
  analytics, no API keys, no third-party scripts. MIT licensed.

## Run locally

The board is static files. Serve this folder over HTTP (ES modules and RPC CORS
need an origin; opening `index.html` via `file://` will not work):

```bash
cd examples/task-board
python3 -m http.server 8080
# open http://127.0.0.1:8080/
```

Any static file server works (`npx serve .`, `php -S`, nginx…). There is
nothing to install and nothing to build.

While the live contract is in the state captured below (all Wave 0 tasks
settled), the default page shows four Accepted cards. To preview the open /
in-progress / completed styles use the clearly-labelled sample data:

```text
http://127.0.0.1:8080/?demo=1
```

`?demo=1` loads a local fixture (8 tasks covering every status) and shows a
“Sample data — not live” banner. The default view never uses fixture data.

### Change the RPC

Append one or more comma-separated endpoints; they are tried first and the
built-in public list stays as fallback:

```text
http://127.0.0.1:8080/?rpc=https://your-base-rpc.example
http://127.0.0.1:8080/?rpc=https://rpc-one.example,https://rpc-two.example
```

Or edit `DEFAULT_RPC_URLS` in [`config.js`](config.js). Endpoints must be Base
mainnet (chain id 8453); the board refuses to render data from another chain.
HTTPS is required by the page's CSP (localhost/127.0.0.1 over HTTP is allowed
for local testing).

Default endpoints, in order:

1. `https://mainnet.base.org` (official public endpoint)
2. `https://base-rpc.publicnode.com`
3. `https://base.drpc.org`
4. `https://base.gateway.tenderly.co`
5. `https://1rpc.io/base`

All five were verified from a browser origin (CORS) to answer the `eth_call`
batch, `eth_getBlockByNumber` and the small-window `eth_getLogs` used here.

## Deploy to GitHub Pages

Everything needed for Pages is included.

**Option A — included workflow (recommended).** A workflow at
[`.github/workflows/task-board-pages.yml`](../../.github/workflows/task-board-pages.yml)
publishes `examples/task-board/` as the repository's Pages site:

1. Push the branch/fork to GitHub.
2. Repository **Settings → Pages → Build and deployment → Source: GitHub
   Actions**.
3. Run **Actions → “Deploy task board to GitHub Pages” → Run workflow** (or
   push to `main` touching `examples/task-board/`).
4. Open `https://<owner>.github.io/sic-escrow/`.

**Option B — no workflow.** Publish this one folder to a `gh-pages` branch:

```bash
# from the repo root, one-off
npx gh-pages -d examples/task-board
# Settings → Pages → Deploy from a branch → gh-pages → / (root)
```

**Option C — any static host.** Point a static host (Cloudflare Pages, Netlify,
S3…) at `examples/task-board/` with no build command and output directory `.`.

The page uses only relative URLs, so it works at a domain root or a subpath.
No server, secrets, environment variables or build step are needed.

## How it is built

No framework, no bundler, no `node_modules` at runtime, no third-party scripts.
Plain HTML + CSS + ES modules, loaded directly by the browser.

| File | Purpose |
| --- | --- |
| [`index.html`](index.html) | Page shell: header, contract strip, filters, error panel, footer, CSP meta. |
| [`styles.css`](styles.css) | Dark ledger styling; green open accent, amber in-progress, slate settled; responsive down to 390 px. |
| [`config.js`](config.js) | Contract address, chain id, public RPC list, limits, retry/timeout knobs. |
| [`js/abi.js`](js/abi.js) | Dependency-free ABI encode/decode: selectors, `string`/`uint256`, all three Task layouts, `TaskPosted` v0.3/v0.4 logs, layout/version check. |
| [`js/rpc.js`](js/rpc.js) | JSON-RPC batching, endpoint fallback, retries/backoff, `Retry-After`, timeouts, total budget, clear errors. |
| [`js/board.js`](js/board.js) | `fetchBoard()` and best-effort `enrichPostedAmounts()` (posted-amount recovery + verification). |
| [`js/format.js`](js/format.js) | USDC/UTC/relative formatting, status buckets, filter/sort/count, amount display rules. |
| [`js/app.js`](js/app.js) | DOM rendering, filter interaction, error and loading states, Refresh. |
| [`js/demo.js`](js/demo.js) | Local sample fixture for `?demo=1` only. |
| [`scripts/live-check.mjs`](scripts/live-check.mjs) | Node script that reads Base mainnet through the same modules and asserts the acceptance facts. |
| [`tests/`](tests/) | 44 unit tests (`node --test`) + captured live fixtures. |
| [`docs/`](docs/) | Captured live-check output (`.txt` / `.json`). |
| [`screenshots/`](screenshots/) | Desktop, mobile, sample and error-state captures. |

### Contract reads

| Step | JSON-RPC | Notes |
| --- | --- | --- |
| Header | `eth_chainId`; `eth_call` `VERSION()` `0xffa1ad74`, `nextTaskId()` `0xfdc3d8d7`, `totalEscrowed()` `0xf9168231`; `eth_getBlockByNumber('latest')` | one batch (5 calls) |
| Tasks | `eth_call` `getTask(id)` `0x1d65e77e` for id `1..nextTaskId-1`, pinned to the header block | batched 25 per request; at most `MAX_TASKS = 300` per load (anti-hammering), truncation reported in the UI note |
| Posted amounts | `eth_getBlockByNumber` block-refine probes, then `eth_getLogs` for `TaskPosted` | best-effort, small windows (±12 blocks), only for closed tasks whose `amount` is zero |

There is no polling and no background refresh; the page fetches once on load and
again only when you press Refresh. `nextTaskId()` is used as the upper bound —
task ids start at 1.

### Amounts: escrow vs. posted

`getTask().amount` is **USDC still held in escrow**. SICEscrow zeroes it in
`accept` / `refund` / `cancel` paths, so the four live tasks (all `Accepted`)
read `amount = 0`. To avoid showing a misleading “0 USDC”, the board recovers
the original `TaskPosted` amount:

1. Estimate the posting block from `postedAt`, measuring the current block
   cadence from the latest headers, then refine with a few block-header probes.
2. Ask `eth_getLogs` for the v0.3 (or v0.4) `TaskPosted` topic + task id over a
   ±12-block window around that block. (Public RPCs reject wide ranges, so the
   window is kept tiny.)
3. Decode the log and accept it **only if** `taskId`, `poster`, `deadline`,
   `specHash` and `feeBpsSnapshot` equal the live `getTask` values. On a match
   the UI shows `posted · settled · 0 in escrow` and a `✓ posted amount
   verified` tag, plus a BaseScan posting-tx link.
4. If the log is missing, decode fails, or any field differs, the amount is
   marked **“posted amount unknown”** — never guessed. For open tasks the shown
   amount is the live `getTask` escrow amount.

Live result captured 2026-12-18 07:59 UTC (see [`docs/live-check.txt`](docs/live-check.txt)):
task 1 was funded with **1 USDC**, tasks 2–4 with **5 USDC** each; all four
logs matched their `getTask` fields and the escrow is now 0. The captured
`TaskPosted` logs and raw `getTask` results are in
[`tests/fixtures/`](tests/fixtures/).

### Version and ABI layouts

`VERSION()` is shown in the header (`SICEscrow-0.3.0` is live). The `getTask`
tuple layout is chosen from its ABI word count and cross-checked against
`VERSION()`; a mismatch is reported in the UI note and tested.

| Layout | Words | Fields (in order) |
| --- | --- | --- |
| v0.3 (live) | 11 | poster, worker, amount, deadline, postedAt, submittedAt, feeBpsSnapshot, status, specHash, resultHash, disputeReasonHash |
| v0.4 first draft | 13 | poster, worker, **taskArbiter**, amount, deadline, postedAt, submittedAt, feeBpsSnapshot, status, **bounty**, specHash, resultHash, disputeReasonHash |
| v0.4 current draft | 15 | the 13-word layout plus **disputedAt** (after submittedAt) and **workerGross** (last) |

Status names: `None, Open, Assigned, Submitted, Disputed, Accepted, Refunded,
Resolved, Cancelled` (status 0–8). TaskPosted has a v0.3 topic (4 data words)
and a v0.4 topic (6 data words); both are decoded. v0.4 is a draft and not
deployed on Base mainnet; its decoder is exercised with synthetic fixtures only.
Unknown word counts throw a clear decode error rather than guessing.

### RPC error, retry and rate-limit behaviour

- **Fallback:** endpoints are tried in order. After a working endpoint serves a
  batch it is remembered as the preferred start for the next batch, so a
  fallback is not re-probed on every request.
- **Retry:** up to 2 attempts per endpoint with 600 ms backoff. Retryable:
  HTTP 408/425/429/5xx, network errors, timeouts, JSON-RPC rate-limit codes
  (`-32005`, `-32011`, `-32029`, 429) and rate-limit-ish messages. Non-retryable
  JSON-RPC errors (e.g. unsupported method, block range too large) skip straight
  to the next endpoint.
- **Retry-After:** honoured up to 5 s. If an endpoint asks for a longer
  cooldown the board does not stall — it moves to the next endpoint immediately.
- **Timeouts:** 9 s per request, 30 s overall load budget, so a dead network
  ends in an error instead of an endless spinner.
- **Errors:** a clear panel names the title, message and every `endpoint —
  attempt — reason` tried, with a **Try again** button. If a refresh fails after
  a successful load, the last good board stays on screen. Nothing is fetched
  again automatically except on browser `online` after an error.
- The tests in [`tests/rpc.test.mjs`](tests/rpc.test.mjs) cover shuffling batch
  responses, 429 retry, long Retry-After → fallback, JSON-RPC rate-limit
  retries, non-retryable fallback, all-endpoints-failed errors, malformed
  batches, timeouts and preferred-endpoint memory.

### Security & privacy

- Read-only: **no wallet connection, no signing, no transactions, no keys, no
  backend, no accounts**.
- No cookies, localStorage, analytics, pixels or third-party scripts. No fonts
  or images fetched from third parties (system fonts + inline SVG).
- Only network requests: POSTs to the public Base RPC endpoints above (or the
  `?rpc=` override), with `credentials: 'omit'`, `cache: 'no-store'`,
  `referrerPolicy: 'no-referrer'`. BaseScan requests happen only when you click
  a link (`target="_blank" rel="noopener noreferrer"`).
- A restrictive `Content-Security-Policy` meta tag limits scripts/styles to
  same-origin, blocks frames/forms/base changes and only allows HTTPS RPC
  connections (plus localhost for local testing). No inline scripts or styles.
- Data is untrusted RPC output rendered with `textContent`/DOM text nodes, never
  as HTML. Addresses and hashes are format-checked during ABI decoding.
- If this page and the chain disagree, trust the chain.

## Tests and live check

```bash
cd examples/task-board
npm test           # 44 tests, Node >= 20, no dependencies
npm run live-check # reads Base mainnet, 11 assertions; add --json for JSON
```

`npm test` runs `node --test tests/*.test.mjs`; no packages are installed.
Current result: **44 pass, 0 fail**.

- [`tests/abi.test.mjs`](tests/abi.test.mjs) — selectors; live v0.3 tasks and
  `TaskPosted` logs; 13-word and 15-word v0.4 layouts; malformed data; log ↔
  task matching; string/offset decode.
- [`tests/format.test.mjs`](tests/format.test.mjs) — USDC/UTC/relative formatting,
  status buckets, filtering/sorting, amount captions, explorer URLs.
- [`tests/rpc.test.mjs`](tests/rpc.test.mjs) — batching, retries, `Retry-After`,
  fallback, timeouts, error details, preferred endpoint.
- [`tests/board.test.mjs`](tests/board.test.mjs) — `fetchBoard` over captured
  live responses (wrong chain, max-task cap, decode failure), posted-amount
  enrichment: verified, tampered, `getLogs` failure, v0.4 log, block-estimate
  refinement.

`live-check` prints the contract, block, `VERSION()`, `nextTaskId()`, every
task row, the recovered posted amounts with posting-tx hashes, and per-check
PASS/FAIL. It reads the chain through the same modules as the browser page.
What was captured on **2026-12-18 07:59 UTC at Base block 71,951,910** (text run; the JSON run 20 s later is block 71,951,931):

```text
contract      0x6a156bb17046cb941b79ac7691b242163f98a472
chain         8453 (Base mainnet)
VERSION()     SICEscrow-0.3.0
nextTaskId()  5
totalEscrowed 0 USDC

id  status    escrow  posted  deadline (UTC)
1   Accepted  0 USDC  1 USDC  2026-12-04 08:48:32 UTC
2   Accepted  0 USDC  5 USDC  2026-12-19 15:33:28 UTC
3   Accepted  0 USDC  5 USDC  2026-12-19 15:33:28 UTC
4   Accepted  0 USDC  5 USDC  2026-12-19 15:33:28 UTC

11 passed, 0 failed
```

Full output: [`docs/live-check.txt`](docs/live-check.txt) and
[`docs/live-check.json`](docs/live-check.json). Fixtures were captured the same
day: raw `getTask` tuples + `VERSION`/`nextTaskId`/`totalEscrowed` in
[`tests/fixtures/live-v03.json`](tests/fixtures/live-v03.json), and the four
`TaskPosted` logs in
[`tests/fixtures/posted-logs-v03.json`](tests/fixtures/posted-logs-v03.json).
The test fixture includes the four real v0.3 tasks 1–4, as requested.

### Manual check against the live contract

1. Serve the folder and open the default view (no query string).
2. Header should show contract `0x6a156b…a472`, version `SICEscrow-0.3.0`,
   network Base mainnet · 8453, `nextTaskId` 5, `totalEscrowed` 0 USDC.
3. Four cards should appear: **#1–#4**, all **Accepted**; each shows poster
   `0xbfca…2faa`, its worker, full specHash, a UTC deadline and a relative time.
4. Amounts: `1 USDC` posted for #1 and `5 USDC` for #2–#4, each captioned
   `posted · settled · 0 in escrow` with `✓ posted amount verified` and a
   “Posting tx … ↗” BaseScan link. The note under the list should read
   “Posted amounts verified against TaskPosted logs for 4 of 4 closed tasks.”
5. Click **Open** in the filter bar → empty state (“No tasks with status
   ‘Open’ right now.”) and a **Show all tasks** button; click **Accepted** → 4
   cards; click **All** → all 4 back. Open **More on-chain fields** on a card
   to see posted/submitted timestamps, fee snapshot (50 bps), result hash and
   `ABI layout: v0.3 · 11 words`.
6. Click any **BaseScan ↗** or posting-tx link: it goes to
   `basescan.org/address/0x6a156b…` or the task's posting transaction.
7. Press **Refresh**: the status pill shows the endpoint being tried (fallbacks
   if needed) and the board reloads. With the network blocked (DevTools
   Offline), the error panel lists each endpoint/attempt and offers **Try
   again**; reload the page to return to a clean live view.
8. Open `?demo=1` to see the Open (green) cards and the in-progress/completed
   styles, then use the filter chips to confirm they narrow to 2 open / 3
   active / 3 completed. The amber “Sample data — not live” banner must be
   visible; clicking “Return to live data” removes `?demo=1`.
9. RPC override: `?rpc=https://base-rpc.publicnode.com` should show
   `base-rpc.publicnode.com` in the header's RPC cell and still load 4 tasks.
   `?rpc=https://no-such-rpc.invalid` should fall back to the defaults. A
   non-Base RPC such as `?rpc=https://ethereum-rpc.publicnode.com` should show
   “The RPC is on chain 1, not Base mainnet (8453)…” and no tasks, rather than
   rendering data from the wrong chain.

Browser smoke checks were run with Playwright (Chromium headless) against
the local static server:

- live load: 4 cards, amounts `1/5/5/5`, 4 verified tags, 4 posting-tx links, no
  console errors, no failed requests;
- filter clicks: Open → empty state + Show all; Accepted → 4; All → 4;
  details expand; Refresh completes and updates the block/last-read time;
- 429 fallback: with `mainnet.base.org` forced to answer 429 (`Retry-After: 0`),
  the board retried it once, fell back to `base-rpc.publicnode.com`, and still
  rendered all 4 tasks with enrichment done (2 hits on mainnet, 0 errors);
- `?rpc=https://base-rpc.publicnode.com` is used directly; an unresolvable
  `?rpc=` host falls back to the defaults; a wrong-chain RPC shows the
  wrong-chain error and no tasks;
- `?demo=1`: 8 cards, 2 open / 3 active / 3 completed, banner visible, filters
  narrow correctly; 390 px mobile viewport has no horizontal scroll
  (`scrollWidth == clientWidth == 390`);
- all RPC hosts forced to 503: error panel appears with 10 attempt details
  (5 endpoints × 2 attempts), Retry button, 0 cards.

Environment used for the captures: Node 22.23.2, Chromium (Playwright
headless), macOS. No console errors or failed requests in the live, sample or
mobile runs.

## Screenshots

| Live board (tasks 1–4, 2026-12-18) | Sample data (`?demo=1`) |
| --- | --- |
| ![Live desktop board](screenshots/live-desktop.png) | ![Sample board with open tasks](screenshots/sample-desktop.png) |

More: [`live-mobile.png`](screenshots/live-mobile.png) (390 px, no horizontal
scroll), [`live-desktop-details.png`](screenshots/live-desktop-details.png)
(expanded fields), [`error-state.png`](screenshots/error-state.png) (all RPCs
returning 503 → error panel).

## Known limitations (honest notes)

- **Read-only.** There is deliberately no wallet connect, write call, or
  on-chain action.
- **Posted-amount recovery is best-effort.** It depends on the RPC allowing
  small-range `eth_getLogs` for historical blocks. All five default endpoints
  did when tested; if not, closed cards correctly say “posted amount unknown”
  and stay at the on-chain amount (0). Nothing is guessed.
- **Block search assumes a roughly steady block cadence.** The rate is measured
  from the latest ~1000 blocks and refined by block-header probes; if it cannot
  converge, the posted amount is marked unknown.
- **v0.4 is a draft, not deployed.** Its 13-word and 15-word Task decoders and
  its TaskPosted decoder are covered by synthetic tests; live reads are v0.3.
- **Task ids start at 1.** `nextTaskId` is assumed to be the next id; the board
  fetches `1..nextTaskId-1` (bounded by `MAX_TASKS = 300`). If the contract ever
  changes id semantics this assumption needs revisiting.
- **No per-task explorer page exists.** “BaseScan” per card links to the contract
  screen (and to the posting tx when present); task ids are not visible on
  BaseScan as first-class objects.
- **Client clock** drives relative times; UTC timestamps are absolute.
- **Live preview URL** is added after the fork's Pages deploy (see top).
  The page itself is complete and static; only hosting is pending.
- Captured state is a point in time: as of capture the four Wave 0 tasks are
  `Accepted`, escrow is 0 and `nextTaskId` is 5. Wave 1 funding/selection is a
  separate, issuer-driven step.

## License

MIT — see [`LICENSE`](LICENSE) (same licence as the repository root).
