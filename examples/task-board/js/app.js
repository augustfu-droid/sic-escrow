/**
 * SIC Task Board — browser entry point.
 *
 * Read-only: loads the board from a public Base RPC and renders it. No wallet,
 * no backend, no cookies, no analytics, no third-party scripts.
 */

import {
  BASESCAN_BASE_URL,
  BLOCKS_PER_SECOND_FALLBACK,
  CHAIN_ID,
  CHAIN_NAME,
  CONTRACT_ADDRESS,
  DEFAULT_RPC_URLS,
  DEMO_QUERY_PARAM,
  GET_TASK_BATCH_SIZE,
  MAX_ATTEMPTS_PER_ENDPOINT,
  MAX_RETRY_AFTER_MS,
  MAX_TASKS,
  POSTED_LOG_BLOCK_RADIUS,
  REQUEST_TIMEOUT_MS,
  RETRY_DELAYS_MS,
  RPC_QUERY_PARAM,
  TOTAL_BUDGET_MS,
} from '../config.js';
import { STATUS_NAMES } from './abi.js';
import { BoardError, enrichPostedAmounts, fetchBoard } from './board.js';
import { buildDemoBoard, buildDemoPosted } from './demo.js';
import { RpcClient } from './rpc.js';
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
  isZeroAddress,
  isoUtc,
  shortenHex,
  sortTasks,
  statusGroup,
} from './format.js';

const $ = (id) => document.getElementById(id);
const slug = (text) => String(text).toLowerCase();
const ZERO_HASH = `0x${'0'.repeat(64)}`;
const isZeroHash = (hash) => typeof hash === 'string' && /^0x0{64}$/i.test(hash);

/** Tiny DOM builder. Text children become text nodes, so data is never HTML. */
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2), value);
    } else node.setAttribute(key, value === true ? '' : String(value));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const dom = {
  contractLink: $('contractLink'),
  versionValue: $('versionValue'),
  nextTaskId: $('nextTaskId'),
  totalEscrowed: $('totalEscrowed'),
  rpcUsed: $('rpcUsed'),
  lastRead: $('lastRead'),
  syncPill: $('syncPill'),
  syncText: $('syncText'),
  refreshButton: $('refreshButton'),
  demoBanner: $('demoBanner'),
  errorPanel: $('errorPanel'),
  errorTitle: $('errorTitle'),
  errorMessage: $('errorMessage'),
  errorAttempts: $('errorAttempts'),
  retryButton: $('retryButton'),
  statTotal: $('statTotal'),
  statOpen: $('statOpen'),
  statActive: $('statActive'),
  statClosed: $('statClosed'),
  statEscrowed: $('statEscrowed'),
  statusFilters: $('statusFilters'),
  visibleCount: $('visibleCount'),
  taskList: $('taskList'),
  emptyState: $('emptyState'),
  emptyText: $('emptyText'),
  showAllButton: $('showAllButton'),
  enrichmentNote: $('enrichmentNote'),
};

const params = new URLSearchParams(window.location.search);

const state = {
  demo: params.get(DEMO_QUERY_PARAM) === '1',
  rpcUrls: [],
  client: null,
  fetching: false,
  phase: 'loading',
  data: null,
  error: null,
  filter: 'All',
  posted: { verified: new Map(), unavailable: new Map() },
  enrichment: 'idle',
  loadSeq: 0,
};

function hostOf(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return String(endpoint ?? '');
  }
}

function setSync(stateName, text) {
  dom.syncPill.dataset.state = stateName;
  dom.syncText.textContent = text;
}

function resolveRpcUrls() {
  const urls = [];
  const override = params.get(RPC_QUERY_PARAM);
  if (override) {
    for (const raw of override.split(',')) {
      const candidate = raw.trim();
      if (!candidate) continue;
      try {
        const url = new URL(candidate);
        if (url.protocol === 'https:' || url.protocol === 'http:') {
          urls.push(url.href.replace(/\/$/, ''));
        }
      } catch {
        /* ignore malformed ?rpc= entries */
      }
    }
  }
  for (const url of DEFAULT_RPC_URLS) {
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function load() {
  if (state.fetching) return;
  state.fetching = true;
  state.loadSeq += 1;
  const seq = state.loadSeq;
  state.error = null;
  hideError();

  setSync('loading', state.demo ? 'Loading sample data…' : 'Loading contract…');
  dom.refreshButton.disabled = true;
  dom.refreshButton.textContent = state.demo ? 'Loading…' : 'Reading…';
  if (!state.data) dom.taskList.setAttribute('aria-busy', 'true');

  try {
    let data;
    if (state.demo) {
      data = buildDemoBoard();
    } else {
      data = await fetchBoard(state.client, {
        contractAddress: CONTRACT_ADDRESS,
        chainId: CHAIN_ID,
        maxTasks: MAX_TASKS,
        batchSize: GET_TASK_BATCH_SIZE,
      });
    }
    if (seq !== state.loadSeq) return;

    state.data = data;
    state.filter = 'All';
    state.phase = 'ready';
    state.fetching = false;
    state.error = null;

    if (state.demo) {
      state.posted = buildDemoPosted();
      state.enrichment = 'done';
    } else {
      state.posted = { verified: new Map(), unavailable: new Map() };
      state.enrichment = 'pending';
    }

    renderAll();
    setSync(
      state.demo ? 'demo' : 'ready',
      state.demo
        ? 'Sample data · not live'
        : `Live · block #${data.latestBlock.number.toLocaleString('en-US')}`,
    );
    dom.refreshButton.disabled = false;
    dom.refreshButton.textContent = state.demo ? 'Reload sample' : 'Refresh';

    if (!state.demo) startEnrichment(data, seq);
  } catch (error) {
    if (seq !== state.loadSeq) return;
    state.fetching = false;
    state.phase = 'error';
    state.error = error;
    renderError(error);
    setSync('error', 'RPC error');
    dom.refreshButton.disabled = false;
    dom.refreshButton.textContent = 'Retry';
    dom.taskList.setAttribute('aria-busy', 'false');
    dom.visibleCount.textContent = '';
    if (!state.data) renderFilters();
  }
}

async function startEnrichment(data, seq) {
  try {
    const result = await enrichPostedAmounts(state.client, {
      contractAddress: CONTRACT_ADDRESS,
      tasks: data.tasks,
      latestBlock: data.latestBlock,
      radius: POSTED_LOG_BLOCK_RADIUS,
      blocksPerSecondFallback: BLOCKS_PER_SECOND_FALLBACK,
    });
    if (seq !== state.loadSeq || state.data !== data) return;
    state.posted = { verified: result.verified, unavailable: result.unavailable };
    state.enrichment = 'done';
  } catch (error) {
    if (seq !== state.loadSeq || state.data !== data) return;
    state.enrichment = 'error';
    state.enrichmentError = error;
  }
  renderTasks();
  renderEnrichmentNote();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderAll() {
  if (!state.data) return;
  renderHeader();
  renderStats();
  renderFilters();
  renderTasks();
  renderEnrichmentNote();
}

function renderHeader() {
  const data = state.data;
  dom.contractLink.href = basescanAddressUrl(CONTRACT_ADDRESS);
  dom.contractLink.textContent = shortenHex(CONTRACT_ADDRESS, 8, 4);
  dom.contractLink.title = CONTRACT_ADDRESS;
  dom.versionValue.textContent = data.version ?? '—';
  dom.nextTaskId.textContent = String(data.nextTaskId ?? '—');
  dom.totalEscrowed.textContent = `${formatUsdc(data.totalEscrowed ?? 0n)} USDC`;
  dom.rpcUsed.textContent = data.endpoint ? hostOf(data.endpoint) : 'sample data';
  dom.rpcUsed.title = data.endpoint ?? 'Local sample fixture (not live)';
  dom.lastRead.textContent = formatUtc(Math.floor((data.fetchedAt ?? Date.now()) / 1000));
  dom.lastRead.title = `${CHAIN_NAME} · chain ${data.chainId ?? CHAIN_ID}`;
  dom.demoBanner.hidden = !state.demo;
}

function renderStats() {
  const counts = countTasks(state.data.tasks);
  dom.statTotal.textContent = String(counts.all);
  dom.statOpen.textContent = String(counts.open);
  dom.statActive.textContent = String(counts.active);
  dom.statClosed.textContent = String(counts.closed);
  dom.statEscrowed.textContent = formatUsdc(state.data.totalEscrowed ?? 0n);
  dom.statOpen.classList.toggle('has-open', counts.open > 0);
}

function filterOptions() {
  return ['All', ...STATUS_NAMES.slice(1)];
}

function renderFilters() {
  const tasks = state.data?.tasks ?? [];
  const counts = countTasks(tasks);
  const chips = filterOptions().map((name) => {
    const group = name === 'All' ? null : statusGroup(name);
    const count = name === 'All' ? counts.all : (counts.byStatus[name] ?? 0);
    const active = state.filter === name;
    return el(
      'button',
      {
        type: 'button',
        class: `filter-chip${active ? ' is-active' : ''}${count === 0 ? ' is-empty' : ''}`,
        dataset: { status: name },
        'aria-pressed': active ? 'true' : 'false',
        'aria-label': `${name}: ${count} task${count === 1 ? '' : 's'}`,
      },
      [
        group
          ? el('span', { class: `filter-dot dot-${group}`, 'aria-hidden': 'true' })
          : null,
        el('span', { class: 'filter-name' }, name),
        el('span', { class: 'filter-count', 'aria-hidden': 'true' }, String(count)),
      ],
    );
  });
  dom.statusFilters.replaceChildren(...chips);
}

function updateFilterState() {
  for (const chip of dom.statusFilters.querySelectorAll('button[data-status]')) {
    const active = chip.dataset.status === state.filter;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function setFilter(status) {
  state.filter = status;
  updateFilterState();
  renderTasks();
  dom.statusFilters.querySelector(`button[data-status="${status}"]`)?.focus();
}

function partyRow(label, address, emptyText) {
  let value;
  if (!address || isZeroAddress(address)) {
    value = el('span', { class: 'addr-empty' }, emptyText);
  } else {
    value = el(
      'a',
      {
        class: 'mono addr',
        href: basescanAddressUrl(address),
        target: '_blank',
        rel: 'noopener noreferrer',
        title: address,
      },
      address,
    );
  }
  return el('div', { class: 'party' }, [el('dt', { class: 'field-label' }, label), el('dd', {}, value)]);
}

function detailRow(label, value) {
  const content =
    value instanceof Node ? value : el('span', { class: 'detail-value' }, value ?? '—');
  return [el('dt', {}, label), el('dd', {}, content)];
}

function buildTaskCard(task, nowSeconds) {
  const group = statusGroup(task.statusName);
  const posted = state.posted.verified.get(task.id) ?? null;
  const amount = amountDisplay(task, posted, { pending: state.enrichment === 'pending' });

  const card = el(
    'article',
    {
      class: `task-card state-${group}`,
      'aria-labelledby': `task-${task.id}-title`,
      dataset: { taskId: String(task.id), status: task.statusName, group },
    },
    [],
  );

  const scanLink = el(
    'a',
    {
      class: 'scan-link',
      href: basescanReadContractUrl(CONTRACT_ADDRESS),
      target: '_blank',
      rel: 'noopener noreferrer',
      'aria-label': `Task #${task.id} on BaseScan`,
      title: 'Open the SICEscrow contract on BaseScan (read contract)',
    },
    ['BaseScan ', el('span', { class: 'ext-arrow', 'aria-hidden': 'true' }, '↗')],
  );

  card.append(
    el('header', { class: 'task-head' }, [
      el(
        'h2',
        { class: 'task-title', id: `task-${task.id}-title`, 'aria-label': `Task ${task.id}` },
        [el('span', { class: 'task-index', 'aria-hidden': 'true' }, '#'), String(task.id)],
      ),
      el(
        'span',
        {
          class: 'status-badge',
          dataset: { group, status: slug(task.statusName) },
        },
        [el('span', { class: 'status-dot', 'aria-hidden': 'true' }), task.statusName],
      ),
      scanLink,
    ]),
  );

  card.append(
    el('div', { class: 'task-key-facts' }, [
      el('div', { class: 'amount-block' }, [
        el('span', { class: 'field-label' }, 'Amount'),
        el('p', { class: 'amount-line' }, [
          el('span', { class: 'amount-value' }, amount.value),
          el('span', { class: 'amount-unit' }, 'USDC'),
        ]),
        el('p', { class: 'amount-caption' }, amount.caption),
      ]),
      el('div', { class: 'deadline-block' }, [
        el('span', { class: 'field-label' }, 'Deadline'),
        el(
          'p',
          { class: 'deadline-utc' },
          el('time', { datetime: isoUtc(task.deadline), title: isoUtc(task.deadline) }, formatUtc(task.deadline)),
        ),
        el('p', { class: 'deadline-relative' }, formatRelative(task.deadline, nowSeconds)),
      ]),
    ]),
  );

  card.append(
    el('dl', { class: 'parties' }, [
      partyRow('Poster', task.poster, '—'),
      partyRow('Worker', task.worker, 'Not assigned yet'),
    ]),
  );

  card.append(
    el('div', { class: 'spec-row' }, [
      el('span', { class: 'field-label' }, 'specHash'),
      el('code', { class: 'hash-full', title: task.specHash }, task.specHash),
    ]),
  );

  const extraRows = [
    detailRow('Posted at', formatUtc(task.postedAt)),
    detailRow('Submitted at', task.submittedAt > 0 ? formatUtc(task.submittedAt) : '—'),
    detailRow(
      'Fee snapshot',
      `${task.feeBpsSnapshot} bps (${(task.feeBpsSnapshot / 100).toFixed(2)}%)`,
    ),
    detailRow('Result hash', isZeroHash(task.resultHash) ? '—' : task.resultHash),
    detailRow(
      'Dispute reason hash',
      isZeroHash(task.disputeReasonHash) ? '—' : task.disputeReasonHash,
    ),
    detailRow('ABI layout', `${task.layout} · ${task.wordCount} words`),
  ];
  if (task.taskArbiter) {
    extraRows.push(
      detailRow(
        'Task arbiter',
        el(
          'a',
          {
            class: 'mono addr detail-link',
            href: basescanAddressUrl(task.taskArbiter),
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          task.taskArbiter,
        ),
      ),
    );
  }
  if (task.disputedAt) extraRows.push(detailRow('Disputed at', formatUtc(task.disputedAt)));
  if (task.bounty !== null && task.bounty !== undefined) {
    extraRows.push(detailRow('Bounty task', task.bounty ? 'yes' : 'no'));
  }
  if (task.workerGross != null) {
    extraRows.push(detailRow('Worker gross', `${formatUsdc(task.workerGross)} USDC`));
  }

  card.append(
    el('details', { class: 'task-more' }, [
      el('summary', {}, 'More on-chain fields'),
      el('dl', { class: 'detail-grid' }, extraRows.flat()),
    ]),
  );

  const footItems = [];
  if (posted?.transactionHash) {
    footItems.push(
      el(
        'a',
        {
          class: 'tx-link mono',
          href: basescanTxUrl(posted.transactionHash),
          target: '_blank',
          rel: 'noopener noreferrer',
          title: posted.transactionHash,
        },
        `Posting tx ${shortenHex(posted.transactionHash, 10, 6)} ↗`,
      ),
    );
  }
  if (posted) {
    footItems.push(
      el(
        'span',
        {
          class: 'verified-tag',
          title:
            'TaskPosted log matched getTask: taskId, poster, deadline, specHash, feeBpsSnapshot',
        },
        '✓ posted amount verified',
      ),
    );
  } else if (BigInt(task.amount) === 0n && state.enrichment === 'done') {
    footItems.push(el('span', { class: 'unknown-tag' }, 'posted amount unknown'));
  }
  if (footItems.length > 0) card.append(el('footer', { class: 'task-foot' }, footItems));

  return card;
}

function renderTasks() {
  const data = state.data;
  if (!data) return;

  const nowSeconds = Date.now() / 1000;
  const filtered = sortTasks(filterTasks(data.tasks, state.filter));

  dom.taskList.replaceChildren(...filtered.map((task) => buildTaskCard(task, nowSeconds)));
  dom.taskList.setAttribute('aria-busy', 'false');

  dom.visibleCount.textContent =
    state.filter === 'All'
      ? `Showing all ${data.tasks.length} task${data.tasks.length === 1 ? '' : 's'}`
      : `Showing ${filtered.length} of ${data.tasks.length} · ${state.filter}`;

  const isEmpty = filtered.length === 0;
  dom.emptyState.hidden = !isEmpty;
  if (isEmpty) {
    dom.emptyText.textContent =
      data.tasks.length === 0
        ? 'No tasks have been posted to this contract yet.'
        : `No tasks with status “${state.filter}” right now.`;
  }
  dom.showAllButton.hidden = state.filter === 'All' || data.tasks.length === 0;
}

function renderEnrichmentNote() {
  const data = state.data;
  if (!data) {
    dom.enrichmentNote.textContent = '';
    return;
  }
  if (state.demo) {
    dom.enrichmentNote.textContent =
      'Sample data — not live. The open, in-progress and completed cards are local fixture rows for previewing the UI.';
    return;
  }
  if (state.enrichment === 'pending') {
    dom.enrichmentNote.textContent = 'Recovering original posted amounts from TaskPosted logs…';
    return;
  }
  if (state.enrichment === 'error') {
    dom.enrichmentNote.textContent =
      'TaskPosted log lookup failed; closed tasks show 0 USDC on-chain and mark the posted amount unknown.';
    return;
  }
  const closedZero = data.tasks.filter((t) => BigInt(t.amount) === 0n && t.postedAt > 0).length;
  if (closedZero === 0) {
    dom.enrichmentNote.textContent = 'All amounts shown are current getTask() escrow amounts.';
    return;
  }
  const verified = state.posted.verified.size;
  const extra = verified < closedZero ? ' Others are marked posted amount unknown.' : '';
  dom.enrichmentNote.textContent =
    `Posted amounts verified against TaskPosted logs for ${verified} of ${closedZero} closed task` +
    `${closedZero === 1 ? '' : 's'}.${extra}`;
}

function renderError(error) {
  dom.errorPanel.hidden = false;
  dom.errorTitle.textContent =
    error instanceof BoardError ? 'Could not read SICEscrow' : 'Could not reach a Base RPC';
  dom.errorMessage.textContent = error?.message ?? 'Unknown error.';

  const attempts = Array.isArray(error?.attempts) ? error.attempts : [];
  dom.errorAttempts.replaceChildren(
    ...attempts.map((attempt) =>
      el('li', {}, [
        el('span', { class: 'attempt-endpoint mono' }, hostOf(attempt.endpoint)),
        ` — attempt ${attempt.attempt}: ${attempt.message}`,
      ]),
    ),
  );
  dom.errorAttempts.hidden = attempts.length === 0;
}

function hideError() {
  dom.errorPanel.hidden = true;
  dom.errorMessage.textContent = '';
  dom.errorAttempts.replaceChildren();
  dom.errorAttempts.hidden = true;
}

// ---------------------------------------------------------------------------
// Events & start-up
// ---------------------------------------------------------------------------

dom.refreshButton.addEventListener('click', () => load());
dom.retryButton.addEventListener('click', () => load());
dom.showAllButton.addEventListener('click', () => setFilter('All'));

dom.statusFilters.addEventListener('click', (event) => {
  const chip = event.target.closest?.('button[data-status]');
  if (!chip) return;
  setFilter(chip.dataset.status);
});

window.addEventListener('online', () => {
  if (state.phase === 'error') load();
});

function boot() {
  state.rpcUrls = resolveRpcUrls();
  dom.contractLink.href = basescanAddressUrl(CONTRACT_ADDRESS);
  dom.contractLink.textContent = shortenHex(CONTRACT_ADDRESS, 8, 4);
  dom.contractLink.title = CONTRACT_ADDRESS;

  if (state.demo) {
    dom.demoBanner.hidden = false;
    dom.rpcUsed.textContent = 'sample data';
  } else {
    state.client = new RpcClient({
      endpoints: state.rpcUrls,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxAttemptsPerEndpoint: MAX_ATTEMPTS_PER_ENDPOINT,
      retryDelaysMs: RETRY_DELAYS_MS,
      maxRetryAfterMs: MAX_RETRY_AFTER_MS,
      totalBudgetMs: TOTAL_BUDGET_MS,
      onAttempt: ({ endpoint, attempt }) => {
        if (!state.fetching) return;
        const suffix = attempt > 1 ? ` · retry ${attempt}` : '';
        setSync('loading', `Trying ${hostOf(endpoint)}${suffix}…`);
      },
    });
  }

  renderFilters();
  load();
}

boot();

// Keep a small read-only handle for debugging in the console; nothing writes.
window.__sicTaskBoard = Object.freeze({
  contract: CONTRACT_ADDRESS,
  chainId: CHAIN_ID,
  baseScan: BASESCAN_BASE_URL,
  statusNames: STATUS_NAMES,
  groupOf: statusGroup,
  get state() {
    return state;
  },
});
