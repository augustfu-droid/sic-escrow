import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  AbiDecodeError,
  FUNCTION_SELECTORS,
  STATUS_NAMES,
  TASK_POSTED_TOPIC_V03,
  TASK_POSTED_TOPIC_V04,
  decodeAbiString,
  decodeTaskPostedLog,
  decodeTaskResult,
  decodeUint256,
  encodeGetTask,
  layoutMatchesVersion,
  matchPostedLogToTask,
} from '../js/abi.js';
import {
  ZERO_ADDRESS,
  ZERO_HASH,
  addressWord,
  encodeTaskV03,
  encodeTaskV04_13,
  encodeTaskV04_15,
  hex32,
  makeTask,
  taskPostedLogV03,
  taskPostedLogV04,
  word,
} from './builders.mjs';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/live-v03.json', import.meta.url), 'utf8'),
);
const logsFixture = JSON.parse(
  readFileSync(new URL('./fixtures/posted-logs-v03.json', import.meta.url), 'utf8'),
);

test('function selectors are the known SICEscrow selectors', () => {
  assert.equal(FUNCTION_SELECTORS.VERSION, '0xffa1ad74');
  assert.equal(FUNCTION_SELECTORS.NEXT_TASK_ID, '0xfdc3d8d7');
  assert.equal(FUNCTION_SELECTORS.GET_TASK, '0x1d65e77e');
  assert.equal(FUNCTION_SELECTORS.TOTAL_ESCROWED, '0xf9168231');
  assert.equal(encodeGetTask(1), `0x1d65e77e${word(1)}`);
  assert.equal(encodeGetTask(5).length, 10 + 64);
  assert.equal(encodeGetTask(5).endsWith('05'), true);
  assert.throws(() => encodeGetTask(-1), RangeError);
});

test('decodes the captured live VERSION / nextTaskId / totalEscrowed', () => {
  assert.equal(decodeAbiString(fixture.versionRaw), 'SICEscrow-0.3.0');
  assert.equal(decodeUint256(fixture.nextTaskIdRaw), 5n);
  assert.equal(decodeUint256(fixture.totalEscrowedRaw), 0n);
  assert.equal(fixture.chainId, 8453);
});

test('decodes all four captured live v0.3 tasks (11-word layout)', () => {
  assert.equal(fixture.taskRaw.length, 4);
  const tasks = fixture.taskRaw.map((raw) => decodeTaskResult(raw));

  for (const task of tasks) {
    assert.equal(task.layout, 'v0.3');
    assert.equal(task.wordCount, 11);
    assert.equal(task.poster, '0xbfca846b085c94c490488d036735ce903da2faaa');
    assert.equal(task.status, 5);
    assert.equal(task.statusName, 'Accepted');
    assert.equal(task.amount, 0n); // settled: escrow amount is zeroed
    assert.equal(task.feeBpsSnapshot, 50);
    assert.equal(task.taskArbiter, null);
    assert.equal(task.bounty, null);
    assert.equal(task.disputedAt, null);
    assert.equal(task.workerGross, null);
  }

  assert.equal(tasks[0].worker, '0xbea03ee7f9fbea92b5443f3deedec2fb7e0c4615');
  assert.equal(tasks[1].worker, '0x93be7f04de2fd79379f910f598d13e16e5d8e867');
  assert.equal(tasks[2].worker, '0x1088eb47b6fb18160c68be204c1e628c3fd4e8f1');
  assert.equal(tasks[3].worker, '0x1088eb47b6fb18160c68be204c1e628c3fd4e8f1');
  assert.equal(tasks[0].deadline, 1796374112);
  assert.equal(tasks[0].postedAt, 1796370513);
  assert.equal(tasks[0].specHash, '0xa57b7da32ca17fc41f9008b3dcc3e4ca6901201b8dcae5f2e38c439a12caf2ae');
  assert.equal(tasks[3].deadline, 1797694408);
  assert.equal(tasks[0].resultHash.startsWith('0x1450'), true);
  assert.equal(tasks[0].disputeReasonHash, ZERO_HASH);
  assert.equal(layoutMatchesVersion('v0.3', 'SICEscrow-0.3.0'), true);
  assert.equal(layoutMatchesVersion('v0.3', 'SICEscrow-0.4.0-draft'), false);
});

test('decodes the 13-word v0.4 draft Task layout', () => {
  const task = makeTask({
    id: 7,
    worker: '0x2222222222222222222222222222222222222222',
    amount: 15_000_000n,
    deadline: 1_800_000_000,
    postedAt: 1_790_000_000,
    submittedAt: 1_795_000_000,
    feeBpsSnapshot: 50,
    status: 2,
    statusName: 'Assigned',
    specHash: `0x${'12'.repeat(32)}`,
    resultHash: ZERO_HASH,
    taskArbiter: '0x3333333333333333333333333333333333333333',
    bounty: true,
    layout: 'v0.4-13',
    wordCount: 13,
  });

  const decoded = decodeTaskResult(encodeTaskV04_13(task));
  assert.equal(decoded.layout, 'v0.4-13');
  assert.equal(decoded.wordCount, 13);
  assert.equal(decoded.poster, task.poster);
  assert.equal(decoded.worker, task.worker);
  assert.equal(decoded.taskArbiter, '0x3333333333333333333333333333333333333333');
  assert.equal(decoded.amount, 15_000_000n);
  assert.equal(decoded.deadline, 1_800_000_000);
  assert.equal(decoded.postedAt, 1_790_000_000);
  assert.equal(decoded.submittedAt, 1_795_000_000);
  assert.equal(decoded.feeBpsSnapshot, 50);
  assert.equal(decoded.status, 2);
  assert.equal(decoded.statusName, 'Assigned');
  assert.equal(decoded.bounty, true);
  assert.equal(decoded.specHash, `0x${'12'.repeat(32)}`);
  assert.equal(decoded.disputeReasonHash, ZERO_HASH);
  assert.equal(decoded.disputedAt, null);
  assert.equal(decoded.workerGross, null);
  assert.equal(layoutMatchesVersion(decoded.layout, 'SICEscrow-0.4.0-draft'), true);
  assert.equal(layoutMatchesVersion(decoded.layout, 'SICEscrow-0.3.0'), false);
});

test('decodes the current 15-word v0.4 draft Task layout', () => {
  const task = makeTask({
    id: 9,
    worker: '0x2222222222222222222222222222222222222222',
    amount: 20_000_000n,
    deadline: 1_800_000_000,
    postedAt: 1_790_000_000,
    submittedAt: 1_795_000_000,
    feeBpsSnapshot: 25,
    status: 4,
    statusName: 'Disputed',
    specHash: `0x${'34'.repeat(32)}`,
    resultHash: `0x${'56'.repeat(32)}`,
    disputeReasonHash: `0x${'78'.repeat(32)}`,
    taskArbiter: '0x4444444444444444444444444444444444444444',
    bounty: false,
    disputedAt: 1_796_000_000,
    workerGross: 19_500_000n,
    layout: 'v0.4-15',
    wordCount: 15,
  });

  const decoded = decodeTaskResult(encodeTaskV04_15(task));
  assert.equal(decoded.layout, 'v0.4-15');
  assert.equal(decoded.wordCount, 15);
  assert.equal(decoded.taskArbiter, '0x4444444444444444444444444444444444444444');
  assert.equal(decoded.bounty, false);
  assert.equal(decoded.disputedAt, 1_796_000_000);
  assert.equal(decoded.workerGross, 19_500_000n);
  assert.equal(decoded.status, 4);
  assert.equal(decoded.statusName, 'Disputed');
  assert.equal(decoded.disputeReasonHash, `0x${'78'.repeat(32)}`);
  assert.equal(layoutMatchesVersion(decoded.layout, 'SICEscrow-0.4.0-draft'), true);
});

test('rejects unknown layouts and malformed words', () => {
  const twelveWords = `0x${'00'.repeat(12 * 32)}`;
  assert.throws(() => decodeTaskResult(twelveWords), (error) => {
    assert.ok(error instanceof AbiDecodeError);
    assert.match(error.message, /Unsupported getTask result: 12 ABI words/);
    return true;
  });
  assert.throws(() => decodeTaskResult('0x1234'), AbiDecodeError);

  const task = makeTask();
  const valid = encodeTaskV03(task);
  // Corrupt the high bytes of the poster address word.
  const brokenAddress = `0x${'ff'.repeat(12)}${valid.slice(2 + 24)}`;
  assert.throws(() => decodeTaskResult(brokenAddress), /cleanly padded address/);

  const badStatus = `0x${[
    addressWord(task.poster),
    addressWord(task.worker),
    word(task.amount),
    word(task.deadline),
    word(task.postedAt),
    word(task.submittedAt),
    word(task.feeBpsSnapshot),
    word(99),
    hex32(task.specHash),
    hex32(task.resultHash),
    hex32(task.disputeReasonHash),
  ].join('')}`;
  assert.throws(() => decodeTaskResult(badStatus), /Unknown task status 99/);
});

test('decodes the live TaskPosted v0.3 logs and matches them to getTask', () => {
  assert.equal(TASK_POSTED_TOPIC_V03, `0x${'07de8ee6900cae3cc430b65d983b76e725019e9352ace666ad09cfbafe5c0c96'}`);
  assert.equal(TASK_POSTED_TOPIC_V04, `0x${'1fdbd8725cf90e4390898169c3c15a5af694f65420b381515a25c08e7efba41c'}`);

  const tasks = fixture.taskRaw.map((raw, index) => ({
    ...decodeTaskResult(raw),
    id: index + 1,
  }));

  const expectedAmounts = { 1: 1_000_000n, 2: 5_000_000n, 3: 5_000_000n, 4: 5_000_000n };
  for (const id of [1, 2, 3, 4]) {
    const logs = logsFixture.logs[String(id)];
    assert.equal(logs.length, 1, `one TaskPosted log recorded for task ${id}`);
    const decoded = decodeTaskPostedLog(logs[0]);
    assert.equal(decoded.variant, 'v0.3');
    assert.equal(decoded.taskId, BigInt(id));
    assert.equal(decoded.poster, '0xbfca846b085c94c490488d036735ce903da2faaa');
    assert.equal(decoded.amount, expectedAmounts[id]);
    assert.equal(decoded.deadline, tasks[id - 1].deadline);
    assert.equal(decoded.specHash, tasks[id - 1].specHash);
    assert.equal(decoded.feeBpsSnapshot, 50);

    const match = matchPostedLogToTask(decoded, tasks[id - 1]);
    assert.deepEqual(match, { ok: true, mismatches: [] });
    assert.equal(logsFixture.contract, '0x6a156bb17046cb941b79ac7691b242163f98a472');
  }

  // The fixture really is from the chain: posting txs are recorded too.
  assert.equal(
    decodeTaskPostedLog(logsFixture.logs['1'][0]).amount,
    1_000_000n,
    'task 1 was funded with 1 USDC, tasks 2-4 with 5 USDC each',
  );
  assert.match(logsFixture.logs['4'][0].transactionHash, /^0x[0-9a-f]{64}$/);
});

test('a tampered TaskPosted log does not match getTask', () => {
  const task = { ...makeTask({ id: 3 }), worker: ZERO_ADDRESS };
  const log = taskPostedLogV03(task, 5_000_000n);
  const decoded = decodeTaskPostedLog(log);
  assert.deepEqual(matchPostedLogToTask(decoded, task), { ok: true, mismatches: [] });

  const changedSpec = { ...task, specHash: `0x${'99'.repeat(32)}` };
  const mismatch = matchPostedLogToTask(decoded, changedSpec);
  assert.equal(mismatch.ok, false);
  assert.deepEqual(mismatch.mismatches, ['specHash']);

  const changedPoster = { ...task, poster: '0x9999999999999999999999999999999999999999' };
  assert.deepEqual(matchPostedLogToTask(decoded, changedPoster).mismatches, ['poster']);
});

test('decodes a synthetic v0.4 TaskPosted log', () => {
  const task = makeTask({
    id: 42,
    worker: '0x2222222222222222222222222222222222222222',
    amount: 7_000_000n,
    deadline: 1_800_000_000,
    status: 1,
    statusName: 'Open',
    taskArbiter: '0x3333333333333333333333333333333333333333',
    bounty: true,
    layout: 'v0.4-13',
    wordCount: 13,
  });
  const log = taskPostedLogV04(task, 7_000_000n, { blockNumber: 123 });
  const decoded = decodeTaskPostedLog(log);
  assert.equal(decoded.variant, 'v0.4');
  assert.equal(decoded.taskId, 42n);
  assert.equal(decoded.amount, 7_000_000n);
  assert.equal(decoded.taskArbiter, task.taskArbiter);
  assert.equal(decoded.bounty, true);
  assert.equal(decoded.deadline, task.deadline);
  assert.equal(decoded.specHash, task.specHash);
  assert.equal(matchPostedLogToTask(decoded, task).ok, true);

  assert.throws(
    () => decodeTaskPostedLog({ ...log, topics: [TASK_POSTED_TOPIC_V03, ...log.topics.slice(1)] }),
    /v0.3 TaskPosted has 4 data words, got 6/,
  );
  assert.throws(
    () => decodeTaskPostedLog({ ...log, topics: [`0x${'00'.repeat(32)}`, ...log.topics.slice(1)] }),
    /Unknown TaskPosted event signature/,
  );
});

test('decodeAbiString handles offsets and invalid UTF-8', () => {
  const text = 'SICEscrow-0.3.0';
  const bytes = Buffer.from(text, 'utf8').toString('hex');
  const payload = `0x${word(32)}${word(text.length)}${bytes.padEnd(64 * Math.ceil(bytes.length / 64), '0')}`;
  assert.equal(decodeAbiString(payload), text);
  assert.equal(decodeAbiString(fixture.versionRaw), 'SICEscrow-0.3.0');

  assert.throws(() => decodeAbiString('0x'), AbiDecodeError);
  assert.throws(
    () => decodeAbiString(`0x${word(32)}${word(4)}${'fffe'.padEnd(64, '0')}`),
    /not valid UTF-8/,
  );
});

test('status names match the SICEscrow enum', () => {
  assert.deepEqual([...STATUS_NAMES], [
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
});
