/**
 * Test helpers: build synthetic ABI words, TaskPosted logs and tasks without
 * any dependency. Also used to exercise the v0.4 layouts that are not deployed
 * on Base mainnet yet.
 */

export function word(value) {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new RangeError('negative');
    return value.toString(16).padStart(64, '0');
  }
  return BigInt(value).toString(16).padStart(64, '0');
}

export function addressWord(address) {
  const body = address.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(body)) throw new Error(`bad address ${address}`);
  return body.padStart(64, '0');
}

export function hex32(value) {
  const body = value.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(body)) throw new Error('bad bytes32');
  return body;
}

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const ZERO_HASH = `0x${'0'.repeat(64)}`;

/** A synthetic decoded-task input for tests (fields common to all layouts). */
export function makeTask(overrides = {}) {
  return {
    id: 1,
    poster: '0x1111111111111111111111111111111111111111',
    worker: ZERO_ADDRESS,
    amount: 5_000_000n,
    deadline: 1_800_000_000,
    postedAt: 1_790_000_000,
    submittedAt: 0,
    feeBpsSnapshot: 50,
    status: 1,
    statusName: 'Open',
    specHash: `0x${'ab'.repeat(32)}`,
    resultHash: ZERO_HASH,
    disputeReasonHash: ZERO_HASH,
    layout: 'v0.3',
    wordCount: 11,
    taskArbiter: null,
    disputedAt: null,
    bounty: null,
    workerGross: null,
    ...overrides,
  };
}

/** Encode a v0.3 Task tuple (11 words) for getTask return data. */
export function encodeTaskV03(task) {
  return `0x${[
    addressWord(task.poster),
    addressWord(task.worker),
    word(task.amount),
    word(task.deadline),
    word(task.postedAt),
    word(task.submittedAt),
    word(task.feeBpsSnapshot),
    word(task.status),
    hex32(task.specHash),
    hex32(task.resultHash),
    hex32(task.disputeReasonHash),
  ].join('')}`;
}

/** Encode the early v0.4 draft Task tuple (13 words). */
export function encodeTaskV04_13(task) {
  return `0x${[
    addressWord(task.poster),
    addressWord(task.worker),
    addressWord(task.taskArbiter ?? '0x3333333333333333333333333333333333333333'),
    word(task.amount),
    word(task.deadline),
    word(task.postedAt),
    word(task.submittedAt),
    word(task.feeBpsSnapshot),
    word(task.status),
    word(task.bounty ? 1 : 0),
    hex32(task.specHash),
    hex32(task.resultHash),
    hex32(task.disputeReasonHash),
  ].join('')}`;
}

/** Encode the current v0.4 draft Task tuple (15 words). */
export function encodeTaskV04_15(task) {
  return `0x${[
    addressWord(task.poster),
    addressWord(task.worker),
    addressWord(task.taskArbiter ?? '0x3333333333333333333333333333333333333333'),
    word(task.amount),
    word(task.deadline),
    word(task.postedAt),
    word(task.submittedAt),
    word(task.disputedAt ?? 0),
    word(task.feeBpsSnapshot),
    word(task.status),
    word(task.bounty ? 1 : 0),
    hex32(task.specHash),
    hex32(task.resultHash),
    hex32(task.disputeReasonHash),
    word(task.workerGross ?? 0n),
  ].join('')}`;
}

/** A v0.3 TaskPosted log for `task` with the given amount. */
export function taskPostedLogV03(task, amount, overrides = {}) {
  const { address, blockNumber, transactionHash, removed } = overrides;
  return {
    address: address ?? '0x6a156bb17046cb941b79ac7691b242163f98a472',
    topics: [
      '0x07de8ee6900cae3cc430b65d983b76e725019e9352ace666ad09cfbafe5c0c96',
      `0x${word(task.id)}`,
      `0x${addressWord(task.poster)}`,
    ],
    data: `0x${[
      word(amount),
      word(task.deadline),
      hex32(task.specHash),
      word(task.feeBpsSnapshot),
    ].join('')}`,
    blockNumber: `0x${(blockNumber ?? 1).toString(16)}`,
    blockHash: `0x${'cd'.repeat(32)}`,
    transactionHash: transactionHash ?? `0x${'ef'.repeat(32)}`,
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: removed ?? false,
  };
}

/** A v0.4 TaskPosted log for `task` with the given amount. */
export function taskPostedLogV04(task, amount, overrides = {}) {
  const { address, blockNumber, transactionHash, removed } = overrides;
  return {
    address: address ?? '0x6a156bb17046cb941b79ac7691b242163f98a472',
    topics: [
      '0x1fdbd8725cf90e4390898169c3c15a5af694f65420b381515a25c08e7efba41c',
      `0x${word(task.id)}`,
      `0x${addressWord(task.poster)}`,
    ],
    data: `0x${[
      word(amount),
      word(task.deadline),
      hex32(task.specHash),
      word(task.feeBpsSnapshot),
      addressWord(task.taskArbiter ?? '0x3333333333333333333333333333333333333333'),
      word(task.bounty ? 1 : 0),
    ].join('')}`,
    blockNumber: `0x${(blockNumber ?? 1).toString(16)}`,
    blockHash: `0x${'cd'.repeat(32)}`,
    transactionHash: transactionHash ?? `0x${'ef'.repeat(32)}`,
    transactionIndex: '0x0',
    logIndex: '0x0',
    removed: removed ?? false,
  };
}
