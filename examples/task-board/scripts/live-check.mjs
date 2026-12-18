#!/usr/bin/env node
/**
 * Live check for the SIC Task Board.
 *
 * Reads the deployed SICEscrow v0.3 contract on Base mainnet through the same
 * zero-dependency modules the browser page uses, then asserts the acceptance
 * facts: Base chain id, VERSION, nextTaskId > 5, tasks 1..4 exist and decode,
 * and their TaskPosted amounts are recovered and verified against getTask.
 *
 * Usage:
 *   node scripts/live-check.mjs
 *   node scripts/live-check.mjs --rpc https://base-rpc.publicnode.com
 *   node scripts/live-check.mjs --json
 *
 * Exit code 0 = all checks passed, 1 = a check failed, 2 = could not read RPC.
 */

import {
  BLOCKS_PER_SECOND_FALLBACK,
  CHAIN_ID,
  CONTRACT_ADDRESS,
  DEFAULT_RPC_URLS,
  GET_TASK_BATCH_SIZE,
  MAX_TASKS,
  POSTED_LOG_BLOCK_RADIUS,
} from '../config.js';
import { fetchBoard, enrichPostedAmounts } from '../js/board.js';
import { formatRelative, formatUsdc, formatUtc } from '../js/format.js';
import { RpcClient } from '../js/rpc.js';

const args = process.argv.slice(2);
let rpcOverride = null;
let json = false;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--json') json = true;
  else if (args[i] === '--rpc') rpcOverride = args[i + 1] ?? null;
  else if (args[i].startsWith('--rpc=')) rpcOverride = args[i].slice('--rpc='.length);
  else if (args[i] === '--help' || args[i] === '-h') {
    console.log('Usage: node scripts/live-check.mjs [--rpc <url>] [--json]');
    process.exit(0);
  } else {
    console.error(`Unknown argument: ${args[i]}`);
    process.exit(2);
  }
}

const endpoints = rpcOverride
  ? [rpcOverride, ...DEFAULT_RPC_URLS.filter((url) => url !== rpcOverride)]
  : DEFAULT_RPC_URLS;

const client = new RpcClient({
  endpoints,
  timeoutMs: 12000,
  maxAttemptsPerEndpoint: 2,
  retryDelaysMs: [600, 1500],
  maxRetryAfterMs: 5000,
  totalBudgetMs: 60000,
  headers: { 'user-agent': 'sic-task-board-live-check/1.0' },
});

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
}

function printSummary(data, enrichment) {
  const nowSeconds = Date.now() / 1000;
  console.log('SIC task board — live check');
  console.log('============================================================');
  console.log(`contract      ${CONTRACT_ADDRESS}`);
  console.log(`RPC           ${data.endpoint}`);
  console.log(`chain         ${data.chainId} (Base mainnet)`);
  console.log(`block         ${data.latestBlock.number.toLocaleString('en-US')}`);
  console.log(`block time    ${formatUtc(data.latestBlock.timestamp)} (${formatRelative(data.latestBlock.timestamp, nowSeconds)})`);
  console.log(`VERSION()     ${data.version}`);
  console.log(`nextTaskId()  ${data.nextTaskId}`);
  console.log(`totalEscrowed ${formatUsdc(data.totalEscrowed)} USDC`);
  console.log('');
  console.log('id  status      escrow   posted      deadline (UTC)             poster/worker');
  console.log('--  ----------  -------  ----------  -------------------------  ----------------------------------------');
  for (const task of data.tasks) {
    const posted = enrichment.verified.get(task.id);
    const poster = task.poster.slice(0, 10);
    const worker = /^0x0+$/.test(task.worker) ? 'unassigned' : task.worker.slice(0, 10);
    console.log(
      [
        String(task.id).padEnd(2),
        task.statusName.padEnd(10),
        `${formatUsdc(task.amount)} USDC`.padEnd(7),
        (posted ? `${formatUsdc(posted.postedAmount)} USDC` : 'unknown').padEnd(10),
        formatUtc(task.deadline).padEnd(25),
        `${poster}… / ${worker}…`,
      ].join('  '),
    );
  }
  console.log('');
  console.log(`TaskPosted verification: ${enrichment.verified.size} verified, ${enrichment.unavailable.size} unavailable`);
  for (const [id, info] of enrichment.verified) {
    console.log(`  task #${id}: posted ${formatUsdc(info.postedAmount)} USDC · tx ${info.transactionHash}`);
  }
  for (const [id, reason] of enrichment.unavailable) {
    console.log(`  task #${id}: unavailable — ${reason}`);
  }
  console.log('');
  console.log('Checks');
  for (const item of checks) {
    console.log(`  [${item.ok ? 'PASS' : 'FAIL'}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
  }
  const failed = checks.filter((item) => !item.ok).length;
  console.log(`\n${checks.length - failed} passed, ${failed} failed`);
}

try {
  const data = await fetchBoard(client, {
    contractAddress: CONTRACT_ADDRESS,
    chainId: CHAIN_ID,
    maxTasks: MAX_TASKS,
    batchSize: GET_TASK_BATCH_SIZE,
  });

  const enrichment = await enrichPostedAmounts(client, {
    contractAddress: CONTRACT_ADDRESS,
    tasks: data.tasks,
    latestBlock: data.latestBlock,
    radius: POSTED_LOG_BLOCK_RADIUS,
    blocksPerSecondFallback: BLOCKS_PER_SECOND_FALLBACK,
  });

  check('RPC answers on Base mainnet (chain id 8453)', data.chainId === 8453, `got ${data.chainId}`);
  check('VERSION() is SICEscrow-0.3.x', /^SICEscrow-0\.3\./.test(data.version), data.version);
  check('nextTaskId() is at least 5', data.nextTaskId >= 5, `got ${data.nextTaskId}`);
  check('tasks 1..4 exist on chain', [1, 2, 3, 4].every((id) => data.tasks.some((task) => task.id === id)));
  check(
    'tasks 1..4 decode as the v0.3 11-word Task layout',
    [1, 2, 3, 4].every((id) => {
      const task = data.tasks.find((item) => item.id === id);
      return task && task.layout === 'v0.3' && task.wordCount === 11;
    }),
  );
  check(
    'tasks 1..4 are Accepted (status 5) — the wave 0 tasks are settled',
    [1, 2, 3, 4].every((id) => data.tasks.find((task) => task.id === id)?.statusName === 'Accepted'),
  );
  check(
    'tasks 1..4 have a well-formed specHash',
    [1, 2, 3, 4].every((id) => /^0x[0-9a-f]{64}$/.test(data.tasks.find((task) => task.id === id)?.specHash ?? '')),
  );
  check('all four TaskPosted amounts are recovered and verified against getTask', enrichment.verified.size >= 4);
  check('no task was marked posted-amount unavailable', enrichment.unavailable.size === 0);
  check(
    'posted amounts for tasks 1..4 are 1 / 5 / 5 / 5 USDC',
    enrichment.verified.get(1)?.postedAmount === 1_000_000n &&
      enrichment.verified.get(2)?.postedAmount === 5_000_000n &&
      enrichment.verified.get(3)?.postedAmount === 5_000_000n &&
      enrichment.verified.get(4)?.postedAmount === 5_000_000n,
    [1, 2, 3, 4]
      .map((id) => `${id}:${enrichment.verified.get(id)?.postedAmount != null ? formatUsdc(enrichment.verified.get(id).postedAmount) : '?'}`)
      .join(' '),
  );
  check('every verified TaskPosted log carries a transaction hash', [...enrichment.verified.values()].every((item) => /^0x[0-9a-f]{64}$/.test(item.transactionHash ?? '')));

  if (json) {
    const payload = {
      checkedAt: new Date().toISOString(),
      rpcEndpoint: data.endpoint,
      chainId: data.chainId,
      blockNumber: data.latestBlock.number,
      blockTimestamp: data.latestBlock.timestamp,
      contract: CONTRACT_ADDRESS,
      version: data.version,
      nextTaskId: data.nextTaskId,
      totalEscrowed: data.totalEscrowed.toString(),
      tasks: data.tasks.map((task) => {
        const posted = enrichment.verified.get(task.id);
        return {
          id: task.id,
          status: task.statusName,
          amount: task.amount.toString(),
          postedAmount: posted ? posted.postedAmount.toString() : null,
          postedTx: posted?.transactionHash ?? null,
          deadline: task.deadline,
          poster: task.poster,
          worker: task.worker,
          specHash: task.specHash,
          layout: task.layout,
        };
      }),
      checks,
    };
    console.log(JSON.stringify(payload, null, 2));
  } else {
    printSummary(data, enrichment);
  }

  process.exitCode = checks.every((item) => item.ok) ? 0 : 1;
} catch (error) {
  console.error('Live check could not complete:', error?.message ?? error);
  if (Array.isArray(error?.attempts)) {
    for (const attempt of error.attempts) {
      console.error(`  ${attempt.endpoint} attempt ${attempt.attempt}: ${attempt.message}`);
    }
  }
  process.exitCode = 2;
}
