/**
 * Board data loading: reads the SICEscrow contract through an RpcClient and
 * (optionally, best-effort) recovers original posted amounts from TaskPosted.
 */

import {
  FUNCTION_SELECTORS,
  TASK_POSTED_TOPIC_V03,
  TASK_POSTED_TOPIC_V04,
  AbiDecodeError,
  decodeAbiString,
  decodeTaskPostedLog,
  decodeTaskResult,
  decodeUint256,
  encodeGetTask,
  layoutMatchesVersion,
  matchPostedLogToTask,
} from './abi.js';

export class BoardError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'BoardError';
    this.details = options.details ?? null;
  }
}

const toQuantity = (number) => `0x${BigInt(number).toString(16)}`;
const toTopic = (number) => `0x${BigInt(number).toString(16).padStart(64, '0')}`;
const clampBlock = (n, latest) => Math.max(0, Math.min(latest, Math.trunc(n)));

function parseBlockHeader(block) {
  if (!block || typeof block !== 'object') {
    throw new BoardError('RPC did not return the latest Base block header');
  }
  return {
    number: Number(BigInt(block.number)),
    timestamp: Number(BigInt(block.timestamp)),
  };
}

/**
 * Read VERSION, nextTaskId, totalEscrowed and the latest block in one batch,
 * then fetch tasks 1..nextTaskId-1 with batched getTask calls.
 *
 * @returns {Promise<object>} board data plus {endpoint, endpointsUsed, warnings}
 */
export async function fetchBoard(client, options = {}) {
  const {
    contractAddress,
    chainId = null,
    maxTasks = 300,
    batchSize = 25,
  } = options;

  if (!contractAddress) throw new TypeError('fetchBoard needs contractAddress');

  const head = await client.sendBatch([
    { method: 'eth_chainId', params: [] },
    {
      method: 'eth_call',
      params: [{ to: contractAddress, data: FUNCTION_SELECTORS.VERSION }, 'latest'],
    },
    {
      method: 'eth_call',
      params: [{ to: contractAddress, data: FUNCTION_SELECTORS.NEXT_TASK_ID }, 'latest'],
    },
    {
      method: 'eth_call',
      params: [{ to: contractAddress, data: FUNCTION_SELECTORS.TOTAL_ESCROWED }, 'latest'],
    },
    { method: 'eth_getBlockByNumber', params: ['latest', false] },
  ]);

  // Check the chain before decoding anything else: on the wrong chain the
  // contract address has no code, so eth_call returns 0x and a decode error
  // would hide the real problem.
  let actualChainId;
  try {
    // eth_chainId returns a hex quantity ("0x2105"), not an ABI-encoded word.
    actualChainId = Number(BigInt(head.results[0]));
  } catch (error) {
    throw new BoardError(`Could not decode the server's chain id: ${error.message}`, {
      details: error,
    });
  }
  if (chainId != null && actualChainId !== chainId) {
    throw new BoardError(
      `The RPC is on chain ${actualChainId}, not Base mainnet (${chainId}). ` +
        'Refusing to show data from the wrong chain. Use a Base mainnet RPC via ?rpc=…',
    );
  }

  let version;
  let nextTaskId;
  let totalEscrowed;
  let latestBlock;
  try {
    version = decodeAbiString(head.results[1]);
    nextTaskId = decodeUint256(head.results[2]);
    totalEscrowed = decodeUint256(head.results[3]);
    latestBlock = parseBlockHeader(head.results[4]);
  } catch (error) {
    if (error instanceof BoardError) throw error;
    throw new BoardError(`Could not decode the contract header: ${error.message}`, {
      details: error,
    });
  }

  if (nextTaskId > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new BoardError(`nextTaskId is unexpectedly large (${nextTaskId.toString()}).`);
  }
  const nextTaskIdNumber = Number(nextTaskId);
  const available = Math.max(0, nextTaskIdNumber - 1);
  const fetchCount = Math.min(available, Math.max(0, maxTasks));
  const warnings = [];
  if (available > fetchCount) {
    warnings.push(
      `Only the first ${fetchCount} of ${available} tasks were fetched (MAX_TASKS=${maxTasks}).`,
    );
  }

  const tasks = [];
  const endpointsUsed = new Set([head.endpoint]);

  for (let start = 1; start <= fetchCount; start += batchSize) {
    const ids = [];
    for (let id = start; id < start + batchSize && id <= fetchCount; id += 1) ids.push(id);

    const batch = await client.sendBatch(
      ids.map((id) => ({
        method: 'eth_call',
        // Pin reads to the header block so the whole board is one snapshot.
        params: [
          { to: contractAddress, data: encodeGetTask(id) },
          toQuantity(latestBlock.number),
        ],
      })),
    );
    endpointsUsed.add(batch.endpoint);

    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index];
      let task;
      try {
        task = decodeTaskResult(batch.results[index]);
      } catch (error) {
        if (error instanceof AbiDecodeError) {
          throw new BoardError(`Could not decode task #${id}: ${error.message}`);
        }
        throw error;
      }
      task.id = id;
      if (!layoutMatchesVersion(task.layout, version)) {
        warnings.push(
          `Task #${id} decoded as ${task.layout} but VERSION() is "${version}" — layout mismatch.`,
        );
      }
      tasks.push(task);
    }
  }

  return {
    chainId: actualChainId,
    version,
    nextTaskId: nextTaskIdNumber,
    totalEscrowed,
    latestBlock,
    tasks,
    warnings,
    endpoint: head.endpoint,
    endpointsUsed: [...endpointsUsed],
    usedFallback: head.usedFallback,
    fetchedAt: Date.now(),
  };
}

/**
 * Best-effort recovery of the original posted USDC amount from TaskPosted logs.
 *
 * getTask's amount is zeroed when a task is accepted/refunded/cancelled, so a
 * closed task shows 0 even though it was funded. TaskPosted carries the amount.
 * We only use a log after checking it against the live task state (id, poster,
 * deadline, specHash, feeBpsSnapshot) — the same immutable fields getTask
 * returns. If anything does not line up, the task is marked unavailable and
 * the UI says "posted amount unknown".
 *
 * Finding the block: Base produces blocks at a steady cadence. We estimate the
 * posting block from postedAt using a block rate measured from the latest
 * header, refine with a few eth_getBlockByNumber probes, then ask for
 * eth_getLogs over a small window (POSTED_LOG_BLOCK_RADIUS) around it. This
 * keeps log queries tiny — public RPCs generally reject wide ranges.
 *
 * @returns {Promise<{verified: Map<number, object>, unavailable: Map<number, string>, attempts: object[]}>}
 */
export async function enrichPostedAmounts(client, options = {}) {
  const {
    contractAddress,
    tasks = [],
    latestBlock,
    radius = 12,
    blocksPerSecondFallback = 5,
    maxRefineRounds = 5,
  } = options;

  const verified = new Map();
  const unavailable = new Map();
  const attempts = [];

  const candidates = tasks.filter(
    (task) => BigInt(task.amount) === 0n && Number(task.postedAt) > 0,
  );
  if (candidates.length === 0) return { verified, unavailable, attempts };
  if (!latestBlock || !Number.isFinite(latestBlock.number) || !Number.isFinite(latestBlock.timestamp)) {
    for (const task of candidates) unavailable.set(task.id, 'latest block header missing');
    return { verified, unavailable, attempts };
  }

  // Measure the current block cadence from the latest block and one ~1000
  // blocks earlier. Fall back to Base's 5 blocks/second if the probe fails.
  let blocksPerSecond = blocksPerSecondFallback;
  try {
    const anchorNumber = Math.max(0, latestBlock.number - 1000);
    const { results } = await client.sendBatch([
      { method: 'eth_getBlockByNumber', params: [toQuantity(anchorNumber), false] },
    ]);
    const anchor = results[0];
    if (anchor) {
      const anchorTimestamp = Number(BigInt(anchor.timestamp));
      const seconds = latestBlock.timestamp - anchorTimestamp;
      const blocks = latestBlock.number - anchorNumber;
      if (seconds > 0 && blocks > 0) {
        const measured = blocks / seconds;
        if (Number.isFinite(measured) && measured > 0) blocksPerSecond = measured;
      }
    }
  } catch (error) {
    attempts.push({ stage: 'block-rate', message: String(error?.message ?? error) });
  }

  // Step 1: estimate each posting block, then refine with block headers.
  const state = new Map();
  for (const task of candidates) {
    const ageSeconds = latestBlock.timestamp - task.postedAt;
    const estimate = clampBlock(
      latestBlock.number - Math.round(ageSeconds * blocksPerSecond),
      latestBlock.number,
    );
    state.set(task.id, { task, guess: estimate, block: null, failed: null });
  }

  for (let round = 0; round < maxRefineRounds; round += 1) {
    const pending = [...state.values()].filter((item) => item.block == null && item.failed == null);
    if (pending.length === 0) break;

    let results;
    try {
      const batch = await client.sendBatch(
        pending.map((item) => ({
          method: 'eth_getBlockByNumber',
          params: [toQuantity(item.guess), false],
        })),
      );
      results = batch.results;
    } catch (error) {
      for (const item of pending) item.failed = `block lookup failed: ${error.message}`;
      attempts.push({ stage: 'block-refine', message: String(error?.message ?? error) });
      break;
    }

    for (let index = 0; index < pending.length; index += 1) {
      const item = pending[index];
      const block = results[index];
      if (!block) {
        item.failed = 'block not found';
        continue;
      }
      const timestamp = Number(BigInt(block.timestamp));
      const diff = item.task.postedAt - timestamp;
      if (diff === 0) {
        item.block = item.guess;
        continue;
      }
      let step = Math.round(diff * blocksPerSecond);
      if (step === 0) step = diff > 0 ? 1 : -1;
      const nextGuess = clampBlock(item.guess + step, latestBlock.number);
      if (nextGuess === item.guess) {
        item.failed = 'block timestamp search did not converge';
      } else {
        item.guess = nextGuess;
      }
    }
  }

  const resolved = [...state.values()].filter((item) => item.block != null);
  for (const item of state.values()) {
    if (item.block == null) {
      unavailable.set(item.task.id, item.failed ?? 'could not locate the posting block');
    }
  }
  if (resolved.length === 0) return { verified, unavailable, attempts };

  // Step 2: one batched eth_getLogs call over a small window per task.
  let logResults;
  try {
    const batch = await client.sendBatch(
      resolved.map((item) => {
        const topic = item.task.layout === 'v0.3' ? TASK_POSTED_TOPIC_V03 : TASK_POSTED_TOPIC_V04;
        return {
          method: 'eth_getLogs',
          params: [
            {
              address: contractAddress,
              fromBlock: toQuantity(Math.max(0, item.block - radius)),
              toBlock: toQuantity(Math.min(latestBlock.number, item.block + radius)),
              topics: [topic, toTopic(item.task.id)],
            },
          ],
        };
      }),
    );
    logResults = batch.results;
  } catch (error) {
    for (const item of resolved) {
      unavailable.set(item.task.id, `TaskPosted log lookup failed: ${error.message}`);
    }
    attempts.push({ stage: 'getLogs', message: String(error?.message ?? error) });
    return { verified, unavailable, attempts };
  }

  for (let index = 0; index < resolved.length; index += 1) {
    const item = resolved[index];
    const logs = Array.isArray(logResults[index]) ? logResults[index] : [];
    const expectedVariant = item.task.layout === 'v0.3' ? 'v0.3' : 'v0.4';
    let failure = 'no TaskPosted log with this task id in the posting window';

    for (const log of logs) {
      if (log?.removed === true) continue;
      if (String(log?.address ?? '').toLowerCase() !== contractAddress.toLowerCase()) continue;
      let decoded;
      try {
        decoded = decodeTaskPostedLog(log);
      } catch (error) {
        failure = `TaskPosted log did not decode: ${error.message}`;
        continue;
      }
      if (decoded.variant !== expectedVariant) {
        failure = `unexpected TaskPosted variant ${decoded.variant}`;
        continue;
      }
      if (BigInt(decoded.taskId) !== BigInt(item.task.id)) continue;
      const match = matchPostedLogToTask(decoded, item.task);
      if (!match.ok) {
        failure = `TaskPosted log does not match getTask (${match.mismatches.join(', ')})`;
        continue;
      }
      if (decoded.amount <= 0n) {
        failure = 'TaskPosted log reports a zero amount';
        continue;
      }
      verified.set(item.task.id, {
        postedAmount: decoded.amount,
        transactionHash: log.transactionHash ?? null,
        blockNumber: log.blockNumber ? Number(BigInt(log.blockNumber)) : item.block,
        feeBpsSnapshot: decoded.feeBpsSnapshot,
      });
      failure = null;
      break;
    }

    if (failure) unavailable.set(item.task.id, failure);
  }

  return { verified, unavailable, attempts };
}
