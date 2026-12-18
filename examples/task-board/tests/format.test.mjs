import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  amountDisplay,
  basescanAddressUrl,
  basescanReadContractUrl,
  basescanTxUrl,
  countTasks,
  filterTasks,
  formatRelative,
  formatUsdc,
  formatUtc,
  formatUsdcWithUnit,
  isZeroAddress,
  shortenAddress,
  shortenHex,
  sortTasks,
  statusGroup,
} from '../js/format.js';
import { makeTask } from './builders.mjs';

test('formatUsdc renders 6-decimal USDC amounts exactly', () => {
  assert.equal(formatUsdc(0n), '0');
  assert.equal(formatUsdc(1n), '0.000001');
  assert.equal(formatUsdc(123n), '0.000123');
  assert.equal(formatUsdc(1_000_000n), '1');
  assert.equal(formatUsdc(5_000_000n), '5');
  assert.equal(formatUsdc(5_500_000n), '5.5');
  assert.equal(formatUsdc(1_234_567n), '1.234567');
  assert.equal(formatUsdc(1_000_000_000n), '1,000');
  assert.equal(formatUsdc(1_234_567_890_000n), '1,234,567.89');
  assert.equal(formatUsdc('2500000'), '2.5');
  assert.equal(formatUsdcWithUnit(15_000_000n), '15 USDC');
});

test('formatUtc renders an explicit UTC timestamp', () => {
  assert.equal(formatUtc(1796370513), '2026-12-04 07:48:33 UTC');
  assert.equal(formatUtc(1796374112), '2026-12-04 08:48:32 UTC');
  assert.equal(formatUtc(null), '—');
  assert.equal(formatUtc(undefined), '—');
});

test('formatRelative covers past, future and just-now with a fixed clock', () => {
  const now = 1797580000;
  assert.equal(formatRelative(1796370513, now), '14 days ago');
  assert.equal(formatRelative(now - 20, now), 'just now');
  assert.equal(formatRelative(now + 30, now), 'in a few seconds');
  assert.equal(formatRelative(now + 90, now), 'in 2 minutes');
  assert.equal(formatRelative(now + 5, now), 'in a few seconds');
  assert.equal(formatRelative(now + 7200, now), 'in 2 hours');
  assert.equal(formatRelative(now + 3 * 86400, now), 'in 3 days');
  assert.equal(formatRelative(now, now), 'in a few seconds');
});

test('status buckets, counts, filtering and ordering', () => {
  const tasks = [
    makeTask({ id: 1, status: 5, statusName: 'Accepted' }),
    makeTask({ id: 2, status: 1, statusName: 'Open' }),
    makeTask({ id: 3, status: 3, statusName: 'Submitted' }),
    makeTask({ id: 4, status: 8, statusName: 'Cancelled' }),
    makeTask({ id: 5, status: 1, statusName: 'Open' }),
    makeTask({ id: 6, status: 4, statusName: 'Disputed' }),
  ];

  assert.equal(statusGroup('Open'), 'open');
  assert.equal(statusGroup('Assigned'), 'active');
  assert.equal(statusGroup('Submitted'), 'active');
  assert.equal(statusGroup('Disputed'), 'active');
  assert.equal(statusGroup('Accepted'), 'closed');
  assert.equal(statusGroup('Refunded'), 'closed');
  assert.equal(statusGroup('None'), 'none');

  const counts = countTasks(tasks);
  assert.equal(counts.all, 6);
  assert.equal(counts.open, 2);
  assert.equal(counts.active, 2);
  assert.equal(counts.closed, 2);
  assert.equal(counts.byStatus.Open, 2);
  assert.equal(counts.byStatus['Accepted'], 1);

  const ordered = sortTasks(tasks);
  assert.deepEqual(
    ordered.map((t) => t.id),
    [2, 5, 3, 6, 1, 4],
    'open first, then active, then closed; ascending id within a bucket',
  );

  assert.deepEqual(
    filterTasks(tasks, 'Open').map((t) => t.id),
    [2, 5],
  );
  assert.equal(filterTasks(tasks, 'All').length, 6);
  assert.equal(filterTasks(tasks, null).length, 6);
  assert.equal(filterTasks(tasks, 'Resolved').length, 0);
  // filterTasks returns a copy, so callers cannot mutate the source array.
  const copy = filterTasks(tasks, 'All');
  copy.pop();
  assert.equal(tasks.length, 6);
});

test('amountDisplay distinguishes live escrow from verified posted amounts', () => {
  // A closed task: getTask amount is zero, TaskPosted log says 5 USDC.
  const closed = makeTask({ status: 5, statusName: 'Accepted', amount: 0n });
  assert.deepEqual(amountDisplay(closed, { postedAmount: 5_000_000n }), {
    value: '5',
    caption: 'posted · settled · 0 in escrow',
  });

  // An open task: getTask amount is the funded amount.
  const open = makeTask({ status: 1, statusName: 'Open', amount: 25_000_000n });
  assert.deepEqual(amountDisplay(open, null), { value: '25', caption: 'in escrow' });

  // Closed task, but the log could not be verified: be honest.
  const unknown = amountDisplay(makeTask({ amount: 0n }), null, { pending: false });
  assert.equal(unknown.value, '0');
  assert.match(unknown.caption, /posted amount unknown/);

  const checking = amountDisplay(makeTask({ amount: 0n }), null, { pending: true });
  assert.match(checking.caption, /checking posted amount/);

  // Refunded and cancelled use the right verb.
  assert.match(
    amountDisplay(makeTask({ status: 6, statusName: 'Refunded', amount: 0n }), {
      postedAmount: 2_000_000n,
    }).caption,
    /posted · refunded · 0 in escrow/,
  );
  assert.match(
    amountDisplay(makeTask({ status: 8, statusName: 'Cancelled', amount: 0n }), {
      postedAmount: 1_000_000n,
    }).caption,
    /posted · cancelled · 0 in escrow/,
  );

  // If both are known and differ, show the escrow amount plus the posted one.
  const partial = amountDisplay(makeTask({ amount: 2_000_000n }), {
    postedAmount: 5_000_000n,
  });
  assert.equal(partial.value, '2');
  assert.match(partial.caption, /in escrow · posted 5 USDC/);
});

test('address, explorer and shortening helpers', () => {
  assert.equal(
    shortenAddress('0x6a156bb17046cb941b79ac7691b242163f98a472'),
    '0x6a15…a472',
  );
  assert.equal(shortenHex('0x1234567890abcdef', 6, 4), '0x1234…cdef');
  assert.equal(shortenHex('0xabc', 6, 4), '0xabc');
  assert.equal(isZeroAddress('0x0000000000000000000000000000000000000000'), true);
  assert.equal(isZeroAddress('0x0000000000000000000000000000000000000001'), false);

  assert.equal(
    basescanAddressUrl('0x6a156bb17046cb941b79ac7691b242163f98a472'),
    'https://basescan.org/address/0x6a156bb17046cb941b79ac7691b242163f98a472',
  );
  assert.equal(
    basescanReadContractUrl('0xabc'),
    'https://basescan.org/address/0xabc#readContract',
  );
  assert.equal(basescanTxUrl('0xdead'), 'https://basescan.org/tx/0xdead');
});
