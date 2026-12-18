/**
 * Pure formatting / filtering helpers for the SIC task board.
 * Kept DOM-free so they can be unit-tested with `node --test`.
 */

export const USDC_DECIMALS = 6;

const GROUP_RANK = { open: 0, active: 1, closed: 2, none: 3 };

/** Name of the broad bucket a status belongs to. */
export function statusGroup(statusName) {
  switch (statusName) {
    case 'Open':
      return 'open';
    case 'Assigned':
    case 'Submitted':
    case 'Disputed':
      return 'active';
    case 'Accepted':
    case 'Refunded':
    case 'Resolved':
    case 'Cancelled':
      return 'closed';
    default:
      return 'none';
  }
}

export function groupLabel(group) {
  switch (group) {
    case 'open':
      return 'Open';
    case 'active':
      return 'In progress';
    case 'closed':
      return 'Completed';
    default:
      return 'Other';
  }
}

export function isZeroAddress(address) {
  return typeof address === 'string' && /^0x0{40}$/i.test(address);
}

/** Group digits in the integer part: 1234567 -> "1,234,567". */
function groupDigits(text) {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Format a raw 6-decimal USDC amount (bigint or numeric string) for display.
 * 1_000_000n -> "1", 5_500_000n -> "5.5", 1_234_567n -> "1.234567".
 * Trailing fractional zeros are trimmed; at most 6 decimals are shown.
 */
export function formatUsdc(amount) {
  const raw = BigInt(amount);
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const base = 10n ** BigInt(USDC_DECIMALS);
  const whole = abs / base;
  const fraction = abs % base;
  let text = groupDigits(whole.toString());
  if (fraction !== 0n) {
    const frac = fraction.toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '');
    text += `.${frac}`;
  }
  return negative ? `-${text}` : text;
}

/** "1 USDC", "5 USDC", "0.5 USDC"; used in prose/ARIA labels. */
export function formatUsdcWithUnit(amount) {
  return `${formatUsdc(amount)} USDC`;
}

/** Epoch seconds -> "2026-12-04 07:48:33 UTC". */
export function formatUtc(epochSeconds) {
  if (epochSeconds == null || !Number.isFinite(Number(epochSeconds))) return '—';
  const date = new Date(Number(epochSeconds) * 1000);
  if (Number.isNaN(date.getTime())) return '—';
  const iso = date.toISOString(); // 2026-12-04T07:48:33.000Z
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

/** ISO timestamp for a <time datetime="..."> attribute. */
export function isoUtc(epochSeconds) {
  const date = new Date(Number(epochSeconds) * 1000);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const RELATIVE_UNITS = [
  ['year', 365 * 24 * 60 * 60],
  ['month', 30 * 24 * 60 * 60],
  ['day', 24 * 60 * 60],
  ['hour', 60 * 60],
  ['minute', 60],
  ['second', 1],
];

/**
 * Human relative time: "in 2 hours", "3 days ago", "just now".
 * `nowSeconds` is injectable so tests are deterministic.
 */
export function formatRelative(epochSeconds, nowSeconds = Date.now() / 1000) {
  const target = Number(epochSeconds);
  const now = Number(nowSeconds);
  if (!Number.isFinite(target) || !Number.isFinite(now)) return '';
  const delta = target - now;
  const abs = Math.abs(delta);
  if (abs < 45) return delta >= 0 ? 'in a few seconds' : 'just now';
  for (const [unit, unitSeconds] of RELATIVE_UNITS) {
    if (abs >= unitSeconds || unit === 'second') {
      const value = Math.max(1, Math.round(abs / unitSeconds));
      const label = `${value} ${unit}${value === 1 ? '' : 's'}`;
      return delta >= 0 ? `in ${label}` : `${label} ago`;
    }
  }
  return '';
}

/** Shorten an address or hash with an ellipsis, keeping both ends. */
export function shortenHex(value, head = 6, tail = 4) {
  const text = String(value ?? '');
  if (text.length <= head + tail + 1) return text;
  return `${text.slice(0, head)}…${text.slice(-tail)}`;
}

export function shortenAddress(address) {
  return shortenHex(address, 6, 4);
}

export function basescanAddressUrl(address) {
  return `https://basescan.org/address/${address}`;
}

export function basescanReadContractUrl(address) {
  return `https://basescan.org/address/${address}#readContract`;
}

export function basescanTxUrl(hash) {
  return `https://basescan.org/tx/${hash}`;
}

/** Counts by status name plus broad buckets. */
export function countTasks(tasks) {
  const byStatus = {};
  const counts = { all: tasks.length, open: 0, active: 0, closed: 0, none: 0 };
  for (const task of tasks) {
    byStatus[task.statusName] = (byStatus[task.statusName] ?? 0) + 1;
    const group = statusGroup(task.statusName);
    counts[group] = (counts[group] ?? 0) + 1;
  }
  return { ...counts, byStatus };
}

/**
 * Filter by exact status name; 'All' (or null/undefined/'') returns everything.
 * The returned array is a copy, so callers can sort it freely.
 */
export function filterTasks(tasks, status = 'All') {
  if (!status || status === 'All' || status === 'all') return [...tasks];
  return tasks.filter((task) => task.statusName === status);
}

/**
 * Board order: open first, then in-progress (Assigned/Submitted/Disputed),
 * then closed; ascending task id inside each bucket. This keeps actionable
 * tasks at the top and makes the open/closed distinction obvious.
 */
export function sortTasks(tasks) {
  return [...tasks].sort((a, b) => {
    const rank = GROUP_RANK[statusGroup(a.statusName)] - GROUP_RANK[statusGroup(b.statusName)];
    if (rank !== 0) return rank;
    return Number(a.id) - Number(b.id);
  });
}

/**
 * What to show in the "Amount" cell.
 *
 * getTask's amount is the USDC still held for the task. SICEscrow zeroes it
 * when a task settles, so for closed tasks the original posted amount is
 * recovered from the verified TaskPosted log (if available) and labelled as
 * such. When that log is not verified we say "posted amount unknown" rather
 * than guessing. `posted` is { postedAmount: bigint } | null/undefined.
 */
export function amountDisplay(task, posted = null, options = {}) {
  const { pending = false } = options;
  const onchain = BigInt(task.amount);
  const postedAmount =
    posted && posted.postedAmount != null ? BigInt(posted.postedAmount) : null;

  if (onchain > 0n) {
    return {
      value: formatUsdc(onchain),
      caption:
        postedAmount != null && postedAmount !== onchain
          ? `in escrow · posted ${formatUsdc(postedAmount)} USDC`
          : 'in escrow',
    };
  }

  if (postedAmount != null && postedAmount > 0n) {
    const verb =
      {
        Accepted: 'settled',
        Resolved: 'settled',
        Refunded: 'refunded',
        Cancelled: 'cancelled',
      }[task.statusName] ?? 'posted';
    return {
      value: formatUsdc(postedAmount),
      caption: `posted · ${verb} · 0 in escrow`,
    };
  }

  return {
    value: '0',
    caption: pending
      ? 'in escrow now · checking posted amount…'
      : 'in escrow now · posted amount unknown',
  };
}
