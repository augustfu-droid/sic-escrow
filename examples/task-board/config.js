/**
 * SIC Task Board configuration.
 *
 * Everything in this file is public information. There are no keys, secrets,
 * wallets, or backend endpoints here -- only the mainnet contract address and
 * a list of public Base JSON-RPC endpoints.
 *
 * Override the RPC list at runtime with a query parameter, e.g.
 *   ./index.html?rpc=https://my-base-rpc.example
 * You can pass several comma-separated endpoints; they are tried in order,
 * with the public defaults kept as fallbacks.
 */

/** SICEscrow v0.3.0 on Base mainnet (see BOUNTY.md / README.md in the repo root). */
export const CONTRACT_ADDRESS = '0x6a156bb17046cb941b79ac7691b242163f98a472';

/** Base mainnet. The board refuses to display data from another chain. */
export const CHAIN_ID = 8453;
export const CHAIN_NAME = 'Base mainnet';

/**
 * Public Base JSON-RPC endpoints, tried in order. These are plain public
 * endpoints: no account, no API key. If one is rate limited or down the next
 * one is used. All were verified to answer `eth_call` and small-range
 * `eth_getLogs` from a browser (CORS) when this was written.
 */
export const DEFAULT_RPC_URLS = [
  'https://mainnet.base.org',
  'https://base-rpc.publicnode.com',
  'https://base.drpc.org',
  'https://base.gateway.tenderly.co',
  'https://1rpc.io/base',
];

/** Hard cap on how many tasks one page load will ask for (anti-hammering). */
export const MAX_TASKS = 300;

/** `getTask` calls per JSON-RPC batch. */
export const GET_TASK_BATCH_SIZE = 25;

/** Per-request timeout. */
export const REQUEST_TIMEOUT_MS = 9000;

/** One retry per endpoint, then move to the next endpoint. */
export const MAX_ATTEMPTS_PER_ENDPOINT = 2;

/** Sleep after a failed attempt (index 0 = after the first failure). */
export const RETRY_DELAYS_MS = [600, 1500];

/** Never sleep longer than this for a `Retry-After` header; skip the endpoint instead. */
export const MAX_RETRY_AFTER_MS = 5000;

/** Whole-load budget across all endpoints; keeps a dead network from hanging the page. */
export const TOTAL_BUDGET_MS = 30000;

/** Base blocks are 200 ms apart (5 per second); used only as a fallback estimate. */
export const BLOCKS_PER_SECOND_FALLBACK = 5;

/** Half-width, in blocks, of the window used to look up a task's TaskPosted log. */
export const POSTED_LOG_BLOCK_RADIUS = 12;

/** BaseScan (Base mainnet explorer). */
export const BASESCAN_BASE_URL = 'https://basescan.org';

/** `?demo=1` loads a clearly-labelled local sample fixture instead of the chain. */
export const DEMO_QUERY_PARAM = 'demo';
export const RPC_QUERY_PARAM = 'rpc';
