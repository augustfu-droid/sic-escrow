/**
 * Minimal, dependency-free ABI helpers for the SICEscrow read-only task board.
 *
 * Only the handful of views/logs the board needs are encoded or decoded:
 *   VERSION()            -> string
 *   nextTaskId()         -> uint256
 *   totalEscrowed()      -> uint256
 *   getTask(uint256)     -> Task tuple (11, 13, or 15 ABI words, see below)
 *   TaskPosted(...)      -> event log used to recover the original posted amount
 *
 * Why hand-rolled instead of a library? The board is zero-build static HTML +
 * ESM JavaScript. Doing the ABI work here keeps it dependency-free, offline
 * friendly, and auditable in one small file.
 *
 * Task struct layouts handled:
 *   v0.3  (11 words): poster, worker, amount, deadline, postedAt, submittedAt,
 *                     feeBpsSnapshot, status, specHash, resultHash, disputeReasonHash
 *   v0.4  (13 words, first draft): poster, worker, taskArbiter, amount, deadline,
 *                     postedAt, submittedAt, feeBpsSnapshot, status, bounty,
 *                     specHash, resultHash, disputeReasonHash
 *   v0.4  (15 words, current draft): adds disputedAt and workerGross
 *
 * The layout is selected by the ABI word count, then cross-checked against the
 * on-chain VERSION() string with `layoutMatchesVersion`.
 */

export const FUNCTION_SELECTORS = Object.freeze({
  VERSION: '0xffa1ad74',
  NEXT_TASK_ID: '0xfdc3d8d7',
  GET_TASK: '0x1d65e77e',
  TOTAL_ESCROWED: '0xf9168231',
});

/** keccak256("TaskPosted(uint256,address,uint256,uint64,bytes32,uint16)") */
export const TASK_POSTED_TOPIC_V03 =
  '0x07de8ee6900cae3cc430b65d983b76e725019e9352ace666ad09cfbafe5c0c96';

/** keccak256("TaskPosted(uint256,address,uint256,uint64,bytes32,uint16,address,bool)") */
export const TASK_POSTED_TOPIC_V04 =
  '0x1fdbd8725cf90e4390898169c3c15a5af694f65420b381515a25c08e7efba41c';

/** Status enum from SICEscrow / SICEscrowV04. */
export const STATUS_NAMES = Object.freeze([
  'None',
  'Open',
  'Assigned',
  'Submitted',
  'Disputed',
  'Accepted',
  'Refunded',
  'Resolved',
  'Cancelled',
]);

export class AbiDecodeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AbiDecodeError';
  }
}

const HEX_RE = /^0x[0-9a-fA-F]*$/;

export function stripHexPrefix(hex) {
  if (typeof hex !== 'string' || !HEX_RE.test(hex)) {
    throw new AbiDecodeError('Expected a 0x-prefixed hex string');
  }
  return hex.slice(2);
}

/** Split an ABI payload into 32-byte words (64 hex chars each). */
export function splitWords(hex) {
  const body = stripHexPrefix(hex);
  if (body.length % 64 !== 0) {
    throw new AbiDecodeError(
      `ABI payload is ${body.length} hex chars, not a multiple of 32 bytes`,
    );
  }
  return body.match(/.{64}/g) ?? [];
}

export function wordToBigInt(word) {
  if (typeof word !== 'string' || !/^[0-9a-fA-F]{64}$/.test(word)) {
    throw new AbiDecodeError('Invalid 32-byte ABI word');
  }
  return BigInt(`0x${word}`);
}

function toNumber(word, bits, label) {
  const value = wordToBigInt(word);
  if (value >= 1n << BigInt(bits)) {
    throw new AbiDecodeError(`${label} does not fit uint${bits}`);
  }
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AbiDecodeError(`${label} is too large to display safely`);
  }
  return Number(value);
}

export function decodeUint256(hex) {
  const words = splitWords(hex);
  if (words.length !== 1) {
    throw new AbiDecodeError(`Expected one uint256 word, got ${words.length}`);
  }
  return wordToBigInt(words[0]);
}

export function decodeAddress(word) {
  if (typeof word !== 'string' || !/^[0-9a-fA-F]{64}$/.test(word)) {
    throw new AbiDecodeError('Invalid address ABI word');
  }
  // An address occupies the low 20 bytes; the top 12 bytes must be zero.
  if (!/^0{24}$/.test(word.slice(0, 24))) {
    throw new AbiDecodeError('ABI word is not a cleanly padded address');
  }
  return `0x${word.slice(24).toLowerCase()}`;
}

export function decodeBytes32(word) {
  if (typeof word !== 'string' || !/^[0-9a-fA-F]{64}$/.test(word)) {
    throw new AbiDecodeError('Invalid bytes32 ABI word');
  }
  return `0x${word.toLowerCase()}`;
}

/** Decode a Solidity `string` return value (offset + length + UTF-8 bytes). */
export function decodeAbiString(hex) {
  const words = splitWords(hex);
  if (words.length < 1) throw new AbiDecodeError('Empty string return value');
  const offsetBytes = toNumber(words[0], 256, 'string offset');
  if (offsetBytes % 32 !== 0) throw new AbiDecodeError('Unaligned string offset');
  const lengthIndex = offsetBytes / 32;
  if (lengthIndex >= words.length) throw new AbiDecodeError('String length word out of range');
  const byteLength = toNumber(words[lengthIndex], 256, 'string length');
  if (byteLength > 4096) throw new AbiDecodeError('String return value is unexpectedly large');
  const hexBytes = words
    .slice(lengthIndex + 1)
    .join('')
    .slice(0, byteLength * 2);
  if (hexBytes.length !== byteLength * 2) {
    throw new AbiDecodeError('String return value is truncated');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(hexBytes.match(/.{2}/g) ?? [], (b) => Number.parseInt(b, 16)),
    );
  } catch {
    throw new AbiDecodeError('String return value is not valid UTF-8');
  }
}

export function encodeGetTask(taskId) {
  const id = BigInt(taskId);
  if (id < 0n || id > (1n << 256n) - 1n) throw new RangeError('taskId out of uint256 range');
  return FUNCTION_SELECTORS.GET_TASK + id.toString(16).padStart(64, '0');
}

/** Identify the Task tuple layout by its ABI word count. */
export function layoutForWordCount(wordCount) {
  if (wordCount === 11) return 'v0.3';
  if (wordCount === 13) return 'v0.4-13';
  if (wordCount === 15) return 'v0.4-15';
  return null;
}

/** Does a decoded layout make sense for the on-chain VERSION() string? */
export function layoutMatchesVersion(layout, version) {
  if (typeof version !== 'string') return true;
  const match = /^SICEscrow-(\d+)\.(\d+)/.exec(version);
  if (!match) return true; // Unknown future label: trust the word count.
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 0 && minor === 3) return layout === 'v0.3';
  if (major === 0 && minor >= 4) return layout === 'v0.4-13' || layout === 'v0.4-15';
  return true;
}

function readCommonTaskFields(words, indices) {
  const status = toNumber(words[indices.status], 8, 'task.status');
  if (status >= STATUS_NAMES.length) {
    throw new AbiDecodeError(`Unknown task status ${status}`);
  }
  return {
    poster: decodeAddress(words[indices.poster]),
    worker: decodeAddress(words[indices.worker]),
    amount: wordToBigInt(words[indices.amount]),
    deadline: toNumber(words[indices.deadline], 64, 'task.deadline'),
    postedAt: toNumber(words[indices.postedAt], 64, 'task.postedAt'),
    submittedAt: toNumber(words[indices.submittedAt], 64, 'task.submittedAt'),
    feeBpsSnapshot: toNumber(words[indices.feeBpsSnapshot], 16, 'task.feeBpsSnapshot'),
    status,
    statusName: STATUS_NAMES[status],
    specHash: decodeBytes32(words[indices.specHash]),
    resultHash: decodeBytes32(words[indices.resultHash]),
    disputeReasonHash: decodeBytes32(words[indices.disputeReasonHash]),
  };
}

const COMMON_V03 = {
  poster: 0,
  worker: 1,
  amount: 2,
  deadline: 3,
  postedAt: 4,
  submittedAt: 5,
  feeBpsSnapshot: 6,
  status: 7,
  specHash: 8,
  resultHash: 9,
  disputeReasonHash: 10,
};

const COMMON_V04_13 = {
  poster: 0,
  worker: 1,
  amount: 3,
  deadline: 4,
  postedAt: 5,
  submittedAt: 6,
  feeBpsSnapshot: 7,
  status: 8,
  specHash: 10,
  resultHash: 11,
  disputeReasonHash: 12,
};

const COMMON_V04_15 = {
  poster: 0,
  worker: 1,
  amount: 3,
  deadline: 4,
  postedAt: 5,
  submittedAt: 6,
  feeBpsSnapshot: 8,
  status: 9,
  specHash: 11,
  resultHash: 12,
  disputeReasonHash: 13,
};

/**
 * Decode the return value of `getTask(uint256)`.
 * Accepts all three known Task layouts; throws on anything else.
 */
export function decodeTaskResult(hex) {
  const words = splitWords(hex);
  const layout = layoutForWordCount(words.length);
  if (!layout) {
    throw new AbiDecodeError(
      `Unsupported getTask result: ${words.length} ABI words ` +
        '(known layouts: 11 = v0.3, 13 or 15 = v0.4 draft)',
    );
  }

  if (layout === 'v0.3') {
    return {
      layout,
      wordCount: words.length,
      ...readCommonTaskFields(words, COMMON_V03),
      taskArbiter: null,
      disputedAt: null,
      bounty: null,
      workerGross: null,
    };
  }

  if (layout === 'v0.4-13') {
    const bountyWord = wordToBigInt(words[9]);
    if (bountyWord > 1n) throw new AbiDecodeError('task.bounty is not a bool');
    return {
      layout,
      wordCount: words.length,
      ...readCommonTaskFields(words, COMMON_V04_13),
      taskArbiter: decodeAddress(words[2]),
      disputedAt: null,
      bounty: bountyWord === 1n,
      workerGross: null,
    };
  }

  // v0.4-15
  const bountyWord = wordToBigInt(words[10]);
  if (bountyWord > 1n) throw new AbiDecodeError('task.bounty is not a bool');
  return {
    layout,
    wordCount: words.length,
    ...readCommonTaskFields(words, COMMON_V04_15),
    taskArbiter: decodeAddress(words[2]),
    disputedAt: toNumber(words[7], 64, 'task.disputedAt'),
    bounty: bountyWord === 1n,
    workerGross: wordToBigInt(words[14]),
  };
}

/**
 * Decode a `TaskPosted` log. The event signature (topics[0]) tells us whether
 * it is the v0.3 (4 data words) or v0.4 (6 data words) variant.
 *
 * topics: [signature, taskId, poster]
 * data:   amount, deadline, specHash, feeBpsSnapshot [, taskArbiter, bounty]
 */
export function decodeTaskPostedLog(log) {
  const topics = log?.topics;
  if (!Array.isArray(topics) || topics.length < 3) {
    throw new AbiDecodeError('Not a TaskPosted log: expected 3 topics');
  }
  const signature = String(topics[0]).toLowerCase();
  const words = splitWords(log.data);
  const taskId = wordToBigInt(stripHexPrefix(topics[1]).padStart(64, '0'));
  const poster = decodeAddress(stripHexPrefix(topics[2]).padStart(64, '0'));

  if (signature === TASK_POSTED_TOPIC_V03) {
    if (words.length !== 4) {
      throw new AbiDecodeError(`v0.3 TaskPosted has 4 data words, got ${words.length}`);
    }
    return {
      variant: 'v0.3',
      taskId,
      poster,
      amount: wordToBigInt(words[0]),
      deadline: toNumber(words[1], 64, 'TaskPosted.deadline'),
      specHash: decodeBytes32(words[2]),
      feeBpsSnapshot: toNumber(words[3], 16, 'TaskPosted.feeBpsSnapshot'),
    };
  }

  if (signature === TASK_POSTED_TOPIC_V04) {
    if (words.length !== 6) {
      throw new AbiDecodeError(`v0.4 TaskPosted has 6 data words, got ${words.length}`);
    }
    const bountyWord = wordToBigInt(words[5]);
    if (bountyWord > 1n) throw new AbiDecodeError('TaskPosted.bounty is not a bool');
    return {
      variant: 'v0.4',
      taskId,
      poster,
      amount: wordToBigInt(words[0]),
      deadline: toNumber(words[1], 64, 'TaskPosted.deadline'),
      specHash: decodeBytes32(words[2]),
      feeBpsSnapshot: toNumber(words[3], 16, 'TaskPosted.feeBpsSnapshot'),
      taskArbiter: decodeAddress(words[4]),
      bounty: bountyWord === 1n,
    };
  }

  throw new AbiDecodeError('Unknown TaskPosted event signature');
}

/**
 * Verify a decoded TaskPosted log against the live getTask state.
 * poster, deadline, specHash and feeBpsSnapshot are immutable for a task, and
 * the task id must match, so a match proves the log belongs to this task.
 */
export function matchPostedLogToTask(decodedLog, task) {
  const mismatches = [];
  if (BigInt(decodedLog.taskId) !== BigInt(task.id)) mismatches.push('taskId');
  if (decodedLog.poster.toLowerCase() !== task.poster.toLowerCase()) mismatches.push('poster');
  if (decodedLog.deadline !== task.deadline) mismatches.push('deadline');
  if (decodedLog.specHash.toLowerCase() !== task.specHash.toLowerCase()) mismatches.push('specHash');
  if (decodedLog.feeBpsSnapshot !== task.feeBpsSnapshot) mismatches.push('feeBpsSnapshot');
  return { ok: mismatches.length === 0, mismatches };
}
