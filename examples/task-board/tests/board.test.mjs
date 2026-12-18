import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { BoardError, enrichPostedAmounts, fetchBoard } from '../js/board.js';
import {
  TASK_POSTED_TOPIC_V03,
  TASK_POSTED_TOPIC_V04,
  decodeTaskResult,
} from '../js/abi.js';
import {
  encodeTaskV03,
  makeTask,
  taskPostedLogV03,
  taskPostedLogV04,
} from './builders.mjs';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/live-v03.json', import.meta.url), 'utf8'),
);
const CONTRACT = '0x6a156bb17046cb941b79ac7691b242163f98a472';
const POSTER = '0xbfca846b085c94c490488d036735ce903da2faaa';

function stubClient(handler) {
  const calls = [];
  return {
    calls,
    async sendBatch(batch) {
      calls.push(batch);
      const results = await handler(batch, calls.length);
      return {
        results,
        endpoint: 'https://rpc.test',
        attempts: [],
        usedFallback: false,
      };
    },
  };
}

function liveHead() {
  return [
    '0x2105',
    fixture.versionRaw,
    fixture.nextTaskIdRaw,
    fixture.totalEscrowedRaw,
    {
      number: `0x${fixture.blockNumber.toString(16)}`,
      timestamp: `0x${fixture.blockTimestamp.toString(16)}`,
    },
  ];
}

function liveBoardHandler(batch) {
  if (batch.length === 5 && batch[0].method === 'eth_chainId' && batch[1].method === 'eth_call') {
    return liveHead();
  }
  if (batch.every((call) => call.method === 'eth_call')) {
    return batch.map((call) => {
      const id = Number(BigInt(`0x${call.params[0].data.slice(10)}`));
      return fixture.taskRaw[id - 1];
    });
  }
  throw new Error(`unexpected batch for test: ${JSON.stringify(batch)}`);
}

test('fetchBoard reads the header in one batch, then getTask(1..4) in a second batch', async () => {
  const client = stubClient(liveBoardHandler);
  const data = await fetchBoard(client, { contractAddress: CONTRACT, chainId: 8453 });

  assert.equal(data.chainId, 8453);
  assert.equal(data.version, 'SICEscrow-0.3.0');
  assert.equal(data.nextTaskId, 5);
  assert.equal(data.totalEscrowed, 0n);
  assert.equal(data.latestBlock.number, fixture.blockNumber);
  assert.equal(data.latestBlock.timestamp, fixture.blockTimestamp);
  assert.equal(data.tasks.length, 4);
  assert.deepEqual(data.tasks.map((task) => task.id), [1, 2, 3, 4]);
  assert.ok(data.tasks.every((task) => task.layout === 'v0.3'));
  assert.ok(data.tasks.every((task) => task.statusName === 'Accepted'));
  assert.equal(data.endpoint, 'https://rpc.test');
  assert.deepEqual(data.warnings, []);
  assert.equal(client.calls.length, 2);

  const [headerBatch, taskBatch] = client.calls;
  assert.deepEqual(
    headerBatch.map((call) => call.method),
    ['eth_chainId', 'eth_call', 'eth_call', 'eth_call', 'eth_getBlockByNumber'],
  );
  assert.ok(
    taskBatch.every((call) => call.params[1] === `0x${fixture.blockNumber.toString(16)}`),
    'getTask calls are pinned to the header block',
  );
  assert.deepEqual(
    taskBatch.map((call) => call.params[0].data),
    [
      '0x1d65e77e0000000000000000000000000000000000000000000000000000000000000001',
      '0x1d65e77e0000000000000000000000000000000000000000000000000000000000000002',
      '0x1d65e77e0000000000000000000000000000000000000000000000000000000000000003',
      '0x1d65e77e0000000000000000000000000000000000000000000000000000000000000004',
    ],
  );
});

test('fetchBoard refuses data from a chain other than Base mainnet', async () => {
  const client = stubClient(() => {
    const head = liveHead();
    head[0] = '0x1';
    return head;
  });
  await assert.rejects(
    () => fetchBoard(client, { contractAddress: CONTRACT, chainId: 8453 }),
    (error) => {
      assert.ok(error instanceof BoardError);
      assert.match(error.message, /on chain 1, not Base mainnet \(8453\)/);
      return true;
    },
  );
});

test('fetchBoard reports the wrong chain even when calls return empty data (no code)', async () => {
  const client = stubClient(() => ['0x1', '0x', '0x', '0x', null]);
  await assert.rejects(
    () => fetchBoard(client, { contractAddress: CONTRACT, chainId: 8453 }),
    (error) => {
      assert.ok(error instanceof BoardError);
      assert.match(error.message, /on chain 1, not Base mainnet \(8453\)/);
      return true;
    },
  );
});

test('fetchBoard caps the task count and reports the truncation', async () => {
  const client = stubClient((batch) => {
    if (batch.length === 5) return liveHead();
    return batch.map((call) => {
      const id = Number(BigInt(`0x${call.params[0].data.slice(10)}`));
      return fixture.taskRaw[id - 1];
    });
  });
  const data = await fetchBoard(client, { contractAddress: CONTRACT, chainId: 8453, maxTasks: 2 });
  assert.deepEqual(data.tasks.map((task) => task.id), [1, 2]);
  assert.equal(data.warnings.length, 1);
  assert.match(data.warnings[0], /first 2 of 4 tasks/);
  assert.equal(client.calls[1].length, 2);
});

test('fetchBoard handles nextTaskId == 1 (no tasks) without a second RPC call', async () => {
  const client = stubClient(() => {
    const head = liveHead();
    head[2] = `0x${'1'.padStart(64, '0')}`;
    return head;
  });
  const data = await fetchBoard(client, { contractAddress: CONTRACT, chainId: 8453 });
  assert.deepEqual(data.tasks, []);
  assert.equal(data.nextTaskId, 1);
  assert.equal(client.calls.length, 1);
});

test('fetchBoard fails clearly when a getTask result cannot be decoded', async () => {
  const client = stubClient((batch) => {
    if (batch.length === 5) return liveHead();
    return batch.map(() => `0x${'ab'.repeat(32)}`);
  });
  await assert.rejects(
    () => fetchBoard(client, { contractAddress: CONTRACT, chainId: 8453 }),
    (error) => {
      assert.ok(error instanceof BoardError);
      assert.match(error.message, /Could not decode task #1/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// TaskPosted enrichment (synthetic chain)
// ---------------------------------------------------------------------------

const LATEST = { number: 5000, timestamp: 2000 };

// A toy chain where blocks are exactly 5 per second: timestamp = 1000 + n/5.
const linearBlock = (n) => ({
  number: `0x${n.toString(16)}`,
  timestamp: `0x${(1000 + n / 5).toString(16)}`,
});

function enrichmentHandler({ logsFor, blockFor = linearBlock }) {
  return (batch) =>
    batch.map((call) => {
      if (call.method === 'eth_getBlockByNumber') {
        return blockFor(Number(BigInt(call.params[0])));
      }
      if (call.method === 'eth_getLogs') {
        const id = Number(BigInt(call.params[0].topics[1]));
        return logsFor(id, call);
      }
      throw new Error(`unexpected method ${call.method}`);
    });
}

function closedTask(overrides = {}) {
  return makeTask({
    id: 1,
    poster: POSTER,
    amount: 0n,
    deadline: 1700,
    postedAt: 1500,
    submittedAt: 1600,
    status: 5,
    statusName: 'Accepted',
    specHash: `0x${'ab'.repeat(32)}`,
    ...overrides,
  });
}

test('enrichPostedAmounts recovers posted amounts from verified TaskPosted logs', async () => {
  const task1 = closedTask({ id: 1, postedAt: 1500, deadline: 1700, specHash: `0x${'ab'.repeat(32)}` });
  const task2 = closedTask({
    id: 2,
    postedAt: 1600,
    deadline: 1750,
    specHash: `0x${'cd'.repeat(32)}`,
  });
  const tx1 = `0x${'11'.repeat(32)}`;
  const tx2 = `0x${'22'.repeat(32)}`;
  const logs = new Map([
    [1, [taskPostedLogV03(task1, 1_000_000n, { blockNumber: 2500, transactionHash: tx1 })]],
    [2, [taskPostedLogV03(task2, 5_000_000n, { blockNumber: 3000, transactionHash: tx2 })]],
  ]);
  const client = stubClient(enrichmentHandler({ logsFor: (id) => logs.get(id) ?? [] }));

  const out = await enrichPostedAmounts(client, {
    contractAddress: CONTRACT,
    tasks: [task1, task2],
    latestBlock: LATEST,
    radius: 12,
  });

  assert.equal(out.verified.size, 2);
  assert.equal(out.unavailable.size, 0);
  assert.equal(out.verified.get(1).postedAmount, 1_000_000n);
  assert.equal(out.verified.get(1).transactionHash, tx1);
  assert.equal(out.verified.get(1).blockNumber, 2500);
  assert.equal(out.verified.get(2).postedAmount, 5_000_000n);
  assert.equal(out.verified.get(2).transactionHash, tx2);

  // Request shape: 1 anchor block, 1 refine batch (2 guesses), 1 getLogs batch.
  assert.equal(client.calls.length, 3);
  assert.equal(client.calls[0].length, 1);
  assert.equal(Number(BigInt(client.calls[0][0].params[0])), 4000);
  assert.deepEqual(
    client.calls[1].map((call) => Number(BigInt(call.params[0]))),
    [2500, 3000],
  );
  const logBatch = client.calls[2];
  assert.equal(logBatch.length, 2);
  for (const [index, id] of [1, 2].entries()) {
    const filter = logBatch[index].params[0];
    assert.equal(logBatch[index].method, 'eth_getLogs');
    assert.equal(filter.address, CONTRACT);
    assert.equal(filter.topics[0], TASK_POSTED_TOPIC_V03);
    assert.equal(Number(BigInt(filter.topics[1])), id);
    const expectedBlock = id === 1 ? 2500 : 3000;
    assert.equal(Number(BigInt(filter.fromBlock)), expectedBlock - 12);
    assert.equal(Number(BigInt(filter.toBlock)), expectedBlock + 12);
  }
});

test('a TaskPosted log that does not match getTask is rejected, not trusted', async () => {
  const task1 = closedTask({ id: 1 });
  const task2 = closedTask({ id: 2, postedAt: 1600 });
  const tampered = closedTask({ id: 1, specHash: `0x${'ff'.repeat(32)}` });
  const logs = new Map([[1, [taskPostedLogV03(tampered, 1_000_000n, { blockNumber: 2500 })]]]);
  const client = stubClient(enrichmentHandler({ logsFor: (id) => logs.get(id) ?? [] }));

  const out = await enrichPostedAmounts(client, {
    contractAddress: CONTRACT,
    tasks: [task1, task2],
    latestBlock: LATEST,
  });

  assert.equal(out.verified.size, 0);
  assert.match(out.unavailable.get(1), /does not match getTask \(specHash\)/);
  assert.match(out.unavailable.get(2), /no TaskPosted log with this task id/);
});

test('enrichPostedAmounts marks tasks unavailable when eth_getLogs fails', async () => {
  const task1 = closedTask({ id: 1 });
  const client = stubClient((batch) => {
    if (batch[0].method === 'eth_getLogs') throw new Error('getLogs not supported');
    return enrichmentHandler({ logsFor: () => [] })(batch);
  });
  const out = await enrichPostedAmounts(client, {
    contractAddress: CONTRACT,
    tasks: [task1],
    latestBlock: LATEST,
  });
  assert.equal(out.verified.size, 0);
  assert.equal(out.unavailable.size, 1);
  assert.match(out.unavailable.get(1), /TaskPosted log lookup failed: getLogs not supported/);
});

test('enrichPostedAmounts uses the v0.4 TaskPosted event and decodes its extra fields', async () => {
  const task = closedTask({
    id: 7,
    layout: 'v0.4-13',
    wordCount: 13,
    taskArbiter: '0x3333333333333333333333333333333333333333',
    bounty: true,
    postedAt: 1500,
    specHash: `0x${'ef'.repeat(32)}`,
  });
  const log = taskPostedLogV04(task, 7_000_000n, {
    blockNumber: 2500,
    transactionHash: `0x${'33'.repeat(32)}`,
  });
  const client = stubClient(enrichmentHandler({ logsFor: (id) => (id === 7 ? [log] : []) }));

  const out = await enrichPostedAmounts(client, {
    contractAddress: CONTRACT,
    tasks: [task],
    latestBlock: LATEST,
  });

  assert.equal(out.verified.size, 1);
  assert.equal(out.verified.get(7).postedAmount, 7_000_000n);
  const filter = client.calls[2][0].params[0];
  assert.equal(filter.topics[0], TASK_POSTED_TOPIC_V04);
  assert.equal(Number(BigInt(filter.topics[1])), 7);
});

test('enrichPostedAmounts skips open tasks (getTask amount is already the escrowed amount)', async () => {
  const open = makeTask({ id: 1, amount: 5_000_000n, status: 1, statusName: 'Open' });
  const client = stubClient(() => {
    throw new Error('should not be called');
  });
  const out = await enrichPostedAmounts(client, {
    contractAddress: CONTRACT,
    tasks: [open],
    latestBlock: LATEST,
  });
  assert.equal(out.verified.size, 0);
  assert.equal(out.unavailable.size, 0);
  assert.equal(client.calls.length, 0);
});

test('block estimation refines a rough initial guess until the timestamp matches', async () => {
  // Toy chain: 5 blocks/s after block 4000 (so the measured rate is 5), but
  // 4 blocks/s before it. postedAt 1425 is at block 2500, while the naive
  // 5-blocks/s estimate from the latest block starts at 2125.
  const blockFor = (n) => ({
    number: `0x${n.toString(16)}`,
    timestamp: `0x${(
      n >= 4000 ? 1800 + Math.floor((n - 4000) / 5) : 1800 - Math.floor((4000 - n) / 4)
    ).toString(16)}`,
  });
  const task = closedTask({ id: 1, postedAt: 1425 });
  const log = taskPostedLogV03(task, 1_000_000n, { blockNumber: 2500 });
  // Make sure the toy chain really needs refinement.
  assert.notEqual(blockFor(2125).timestamp, `0x${(1425).toString(16)}`);
  assert.equal(blockFor(2500).timestamp, `0x${(1425).toString(16)}`);

  const client = stubClient(
    enrichmentHandler({ blockFor, logsFor: (id, call) => (id === 1 ? [log] : []) }),
  );
  const out = await enrichPostedAmounts(client, {
    contractAddress: CONTRACT,
    tasks: [task],
    latestBlock: LATEST,
    maxRefineRounds: 8,
  });
  assert.equal(out.verified.size, 1);
  assert.equal(out.verified.get(1).postedAmount, 1_000_000n);
  assert.ok(client.calls.length > 3, 'refinement took extra block-header rounds');
  const filter = client.calls.at(-1)[0].params[0];
  assert.equal(Number(BigInt(filter.fromBlock)), 2500 - 12);
});

test('decoding fixture tasks and live logs without going through fetchBoard', () => {
  // Guards the fixture itself: the four live task tuples decode as Accepted.
  const tasks = fixture.taskRaw.map((raw, index) => ({
    ...decodeTaskResult(raw),
    id: index + 1,
  }));
  assert.deepEqual(
    tasks.map((task) => task.statusName),
    ['Accepted', 'Accepted', 'Accepted', 'Accepted'],
  );
  assert.ok(tasks.every((task) => task.amount === 0n));
  // And encodeTaskV03 round-trips the first fixture task.
  const roundTrip = decodeTaskResult(encodeTaskV03(tasks[0]));
  assert.deepEqual(roundTrip, decodeTaskResult(fixture.taskRaw[0]));
});
