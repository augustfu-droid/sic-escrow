/**
 * Sample board used only when the page is opened with `?demo=1`.
 * It lets reviewers preview the Open / in-progress / completed styles without
 * waiting for a live open task to exist. The page labels it "Sample data — not
 * live" and the default load never touches this file's data.
 */

import { STATUS_NAMES } from './abi.js';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ZERO_HASH = `0x${'0'.repeat(64)}`;
const POSTER = '0xbfca846b085c94c490488d036735ce903da2faaa';
const WORKERS = [
  '0xbea03ee7f9fbea92b5443f3deedec2fb7e0c4615',
  '0x93be7f04de2fd79379f910f598d13e16e5d8e867',
  '0x1088eb47b6fb18160c68be204c1e628c3fd4e8f1',
];

function hashFromSeed(seed) {
  let out = '';
  let x = (seed * 2654435761) >>> 0;
  for (let i = 0; i < 64; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out += ((x >>> 24) & 0xff).toString(16).padStart(2, '0');
  }
  return `0x${out}`;
}

export function buildDemoBoard(nowMs = Date.now()) {
  const now = Math.floor(nowMs / 1000);
  const HOUR = 3600;
  const DAY = 86400;

  const specs = [
    { id: 5, status: 1, amount: 5_000_000n, deadline: now + 2 * DAY + 4 * HOUR, postedAt: now - 3 * HOUR, submittedAt: 0, worker: ZERO_ADDRESS },
    { id: 6, status: 1, amount: 25_000_000n, deadline: now + 5 * DAY, postedAt: now - DAY, submittedAt: 0, worker: ZERO_ADDRESS },
    { id: 7, status: 2, amount: 10_000_000n, deadline: now + DAY + 6 * HOUR, postedAt: now - 2 * DAY, submittedAt: 0, worker: WORKERS[0] },
    { id: 8, status: 3, amount: 15_000_000n, deadline: now + 9 * HOUR, postedAt: now - 4 * DAY, submittedAt: now - HOUR, worker: WORKERS[1] },
    { id: 9, status: 4, amount: 20_000_000n, deadline: now - DAY, postedAt: now - 6 * DAY, submittedAt: now - 3 * DAY, worker: WORKERS[2] },
    { id: 10, status: 5, amount: 0n, deadline: now - 3 * DAY, postedAt: now - 8 * DAY, submittedAt: now - 5 * DAY, worker: WORKERS[0] },
    { id: 11, status: 6, amount: 0n, deadline: now - 4 * DAY, postedAt: now - 9 * DAY, submittedAt: 0, worker: ZERO_ADDRESS },
    { id: 12, status: 8, amount: 0n, deadline: now - 2 * DAY, postedAt: now - 10 * DAY, submittedAt: 0, worker: ZERO_ADDRESS },
  ];

  const tasks = specs.map((spec) => ({
    id: spec.id,
    layout: 'v0.3',
    wordCount: 11,
    poster: POSTER,
    worker: spec.worker,
    amount: spec.amount,
    deadline: spec.deadline,
    postedAt: spec.postedAt,
    submittedAt: spec.submittedAt,
    feeBpsSnapshot: 50,
    status: spec.status,
    statusName: STATUS_NAMES[spec.status],
    specHash: hashFromSeed(spec.id * 17 + 1),
    resultHash: spec.submittedAt > 0 ? hashFromSeed(spec.id * 17 + 2) : ZERO_HASH,
    disputeReasonHash: spec.status === 4 ? hashFromSeed(spec.id * 17 + 3) : ZERO_HASH,
    taskArbiter: null,
    disputedAt: spec.status === 4 ? now - 2 * DAY : null,
    bounty: null,
    workerGross: null,
  }));

  return {
    demo: true,
    chainId: 8453,
    version: 'SICEscrow-0.3.0',
    nextTaskId: 13,
    totalEscrowed: 75_000_000n,
    latestBlock: { number: 0, timestamp: now },
    tasks,
    warnings: [],
    endpoint: null,
    endpointsUsed: [],
    usedFallback: false,
    fetchedAt: nowMs,
  };
}

export function buildDemoPosted() {
  return {
    verified: new Map([
      [10, { postedAmount: 5_000_000n, transactionHash: null, blockNumber: null }],
      [11, { postedAmount: 2_000_000n, transactionHash: null, blockNumber: null }],
      [12, { postedAmount: 1_000_000n, transactionHash: null, blockNumber: null }],
    ]),
    unavailable: new Map(),
    attempts: [],
  };
}
