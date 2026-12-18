import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RpcClient,
  RpcEndpointError,
  RpcUnavailableError,
  isRetryableHttpStatus,
  isRetryableJsonRpcError,
  parseRetryAfter,
} from '../js/rpc.js';

const A = 'https://rpc-a.example';
const B = 'https://rpc-b.example';

function jsonResponse(payload, init = {}) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

function batchOk(calls, tag = 'ok') {
  return jsonResponse(
    calls.map((call, index) => ({ jsonrpc: '2.0', id: index + 1, result: `${tag}:${call.method}` })),
  );
}

/** A fetch stub that delegates each request to `handler(url, body, requestIndex)`. */
function scriptedFetch(handler) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, body, init });
    return handler(url, body, requests.length, init);
  };
  fetchImpl.requests = requests;
  return fetchImpl;
}

function makeClient(fetchImpl, overrides = {}) {
  const sleeps = [];
  const client = new RpcClient({
    endpoints: [A, B],
    maxAttemptsPerEndpoint: 2,
    retryDelaysMs: [600, 1500],
    maxRetryAfterMs: 5000,
    totalBudgetMs: 30000,
    timeoutMs: 2000,
    fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => 0,
    ...overrides,
  });
  client.sleeps = sleeps;
  return client;
}

const SIMPLE_CALLS = [
  { method: 'eth_chainId', params: [] },
  { method: 'eth_blockNumber', params: [] },
];

test('sendBatch posts one JSON-RPC batch and returns results in request order', async () => {
  const fetchImpl = scriptedFetch((url, body) => {
    assert.equal(url, A);
    assert.deepEqual(
      body.map((item) => item.method),
      ['eth_chainId', 'eth_blockNumber'],
    );
    assert.deepEqual(body.map((item) => item.id), [1, 2]);
    assert.equal(body[0].jsonrpc, '2.0');
    // Deliberately answer out of order.
    return jsonResponse([
      { jsonrpc: '2.0', id: 2, result: '0x2' },
      { jsonrpc: '2.0', id: 1, result: '0x2105' },
    ]);
  });
  const client = makeClient(fetchImpl);
  const out = await client.sendBatch(SIMPLE_CALLS);
  assert.deepEqual(out.results, ['0x2105', '0x2']);
  assert.equal(out.endpoint, A);
  assert.equal(out.usedFallback, false);
  assert.equal(out.attempts.length, 0);
  assert.equal(fetchImpl.requests.length, 1, 'one HTTP request for a two-call batch');
  assert.equal(fetchImpl.requests[0].init.method, 'POST');
  assert.equal(fetchImpl.requests[0].init.credentials, 'omit');
  assert.equal(fetchImpl.requests[0].init.cache, 'no-store');
  assert.equal(fetchImpl.requests[0].init.headers['content-type'], 'application/json');
});

test('429 with Retry-After is retried on the same endpoint after honouring the header', async () => {
  const fetchImpl = scriptedFetch((url, body, index) => {
    if (index === 1) {
      return new Response('{"error":"rate limited"}', {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '2' },
      });
    }
    return batchOk(body, 'second');
  });
  const client = makeClient(fetchImpl);
  const out = await client.sendBatch(SIMPLE_CALLS);
  assert.equal(out.endpoint, A);
  assert.equal(out.usedFallback, false);
  assert.deepEqual(client.sleeps, [2000], 'Retry-After (2s) beats the 600ms backoff');
  assert.equal(fetchImpl.requests.length, 2);
  assert.equal(out.attempts.length, 1);
  assert.equal(out.attempts[0].code, 429);
  assert.equal(out.attempts[0].retryable, true);
  assert.equal(out.results[0], 'second:eth_chainId');
});

test('an absurd Retry-After is not waited out: fall back to the next endpoint immediately', async () => {
  const fetchImpl = scriptedFetch((url, body, index) => {
    if (url === A) {
      return new Response('slow down', {
        status: 429,
        headers: { 'retry-after': '120' },
      });
    }
    return batchOk(body, 'fallback');
  });
  const client = makeClient(fetchImpl);
  const out = await client.sendBatch(SIMPLE_CALLS);
  assert.equal(out.endpoint, B);
  assert.equal(out.usedFallback, true);
  assert.deepEqual(client.sleeps, [], 'no 120s sleep');
  assert.deepEqual(
    fetchImpl.requests.map((request) => request.url),
    [A, B],
    'endpoint A got exactly one attempt',
  );
});

test('a persistent 429 is retried once, then the fallback endpoint serves the batch', async () => {
  const fetchImpl = scriptedFetch((url, body) => {
    if (url === A) return new Response('rate limited', { status: 429 });
    return batchOk(body, 'fallback');
  });
  const client = makeClient(fetchImpl);
  const out = await client.sendBatch(SIMPLE_CALLS);
  assert.equal(out.endpoint, B);
  assert.equal(out.usedFallback, true);
  assert.deepEqual(client.sleeps, [600]);
  assert.deepEqual(
    fetchImpl.requests.map((request) => request.url),
    [A, A, B],
  );
  assert.deepEqual(
    out.attempts.map((attempt) => [attempt.endpoint, attempt.attempt, attempt.code]),
    [
      [A, 1, 429],
      [A, 2, 429],
    ],
  );
});

test('JSON-RPC rate-limit errors inside an HTTP 200 batch are retried and fall back', async () => {
  const fetchImpl = scriptedFetch((url, body) => {
    if (url === A) {
      return jsonResponse([
        { jsonrpc: '2.0', id: 1, error: { code: -32011, message: 'request limit reached' } },
      ]);
    }
    return batchOk(body, 'fallback');
  });
  const client = makeClient(fetchImpl);
  const out = await client.sendBatch(SIMPLE_CALLS);
  assert.equal(out.endpoint, B);
  assert.equal(fetchImpl.requests.length, 3);
  assert.deepEqual(client.sleeps, [600]);
  assert.equal(out.attempts[0].code, -32011);
  assert.equal(out.results[0], 'fallback:eth_chainId');
});

test('a non-retryable JSON-RPC error skips straight to the fallback endpoint', async () => {
  const fetchImpl = scriptedFetch((url, body) => {
    if (url === A) {
      return jsonResponse([
        {
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32602, message: 'Block range too large: maximum 10000 blocks' },
        },
      ]);
    }
    return batchOk(body, 'fallback');
  });
  const client = makeClient(fetchImpl);
  const out = await client.sendBatch(SIMPLE_CALLS);
  assert.equal(out.endpoint, B);
  assert.deepEqual(
    fetchImpl.requests.map((request) => request.url),
    [A, B],
    'no retry on the same endpoint for a non-retryable error',
  );
  assert.deepEqual(client.sleeps, []);
});

test('all endpoints failing raises RpcUnavailableError with per-attempt details', async () => {
  const fetchImpl = scriptedFetch(() => new Response('upstream down', { status: 503 }));
  const client = makeClient(fetchImpl);
  await assert.rejects(
    () => client.sendBatch(SIMPLE_CALLS),
    (error) => {
      assert.ok(error instanceof RpcUnavailableError);
      assert.match(error.message, /All 2 Base RPC endpoints failed/);
      assert.equal(error.attempts.length, 4); // 2 endpoints x 2 attempts
      assert.ok(error.attempts.every((attempt) => attempt.retryable === true));
      assert.ok(error.attempts.some((attempt) => attempt.endpoint === B));
      return true;
    },
  );
  assert.deepEqual(
    fetchImpl.requests.map((request) => request.url),
    [A, A, B, B],
  );
  assert.deepEqual(client.sleeps, [600, 600]);
});

test('a malformed batch response is retried and ends in a clear error', async () => {
  const fetchImpl = scriptedFetch(() => jsonResponse([]));
  const client = makeClient(fetchImpl);
  await assert.rejects(
    () => client.sendBatch(SIMPLE_CALLS),
    (error) => {
      assert.ok(error instanceof RpcUnavailableError);
      assert.match(error.message, /missing id 1/);
      return true;
    },
  );
  assert.equal(fetchImpl.requests.length, 4);
});

test('request timeouts abort and count as retryable failures', async () => {
  const fetchImpl = scriptedFetch((url, body, index, init) => {
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
  });
  const client = makeClient(fetchImpl, {
    timeoutMs: 15,
    maxAttemptsPerEndpoint: 1,
    retryDelaysMs: [1],
  });
  await assert.rejects(
    () => client.sendBatch(SIMPLE_CALLS),
    (error) => {
      assert.ok(error instanceof RpcUnavailableError);
      assert.equal(error.attempts.length, 2);
      assert.ok(error.attempts.every((attempt) => attempt.kind === 'timeout'));
      assert.match(error.message, /timed out/);
      return true;
    },
  );
});

test('the last working endpoint is remembered for the next batch', async () => {
  const fetchImpl = scriptedFetch((url, body) => {
    if (url === A) return jsonResponse([{ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'unordered' } }]);
    return batchOk(body, 'fallback');
  });
  const client = makeClient(fetchImpl);
  await client.sendBatch(SIMPLE_CALLS);
  assert.equal(client.preferredIndex, 1);
  assert.equal(client.activeEndpoint, B);

  await client.sendBatch(SIMPLE_CALLS);
  assert.deepEqual(
    fetchImpl.requests.map((request) => request.url),
    [A, B, B],
    'second batch starts from the endpoint that worked',
  );
});

test('onAttempt is called before each try and never breaks the request when it throws', async () => {
  const events = [];
  const fetchImpl = scriptedFetch((url, body) => batchOk(body));
  const client = makeClient(fetchImpl, {
    onAttempt: ({ endpoint, attempt }) => {
      events.push([endpoint, attempt]);
      throw new Error('UI hint failed');
    },
  });
  const out = await client.sendBatch(SIMPLE_CALLS);
  assert.equal(out.endpoint, A);
  assert.deepEqual(events, [[A, 1]]);
});

test('retry/rate-limit predicates cover the statuses and codes we rely on', () => {
  assert.equal(isRetryableHttpStatus(429), true);
  assert.equal(isRetryableHttpStatus(503), true);
  assert.equal(isRetryableHttpStatus(500), true);
  assert.equal(isRetryableHttpStatus(408), true);
  assert.equal(isRetryableHttpStatus(400), false);
  assert.equal(isRetryableHttpStatus(404), false);

  assert.equal(isRetryableJsonRpcError({ code: -32005, message: 'Rate limit exceeded' }), true);
  assert.equal(isRetryableJsonRpcError({ code: -32011, message: 'request limit reached' }), true);
  assert.equal(isRetryableJsonRpcError({ code: -32029, message: 'Too Many Requests' }), true);
  assert.equal(isRetryableJsonRpcError({ code: -32602, message: 'Block range too large' }), false);
  assert.equal(isRetryableJsonRpcError({ code: -32000, message: 'The method eth_getLogs is not supported.' }), false);
  assert.equal(isRetryableJsonRpcError(null), false);
});

test('parseRetryAfter handles delta-seconds and HTTP dates', () => {
  const now = Date.UTC(2026, 0, 1, 0, 0, 0);
  assert.equal(parseRetryAfter('2', now), 2000);
  assert.equal(parseRetryAfter('0.5', now), 500);
  assert.equal(parseRetryAfter('0', now), 0);
  assert.equal(parseRetryAfter(new Date(now + 5000).toUTCString(), now), 5000);
  assert.equal(parseRetryAfter(new Date(now - 5000).toUTCString(), now), 0);
  assert.equal(parseRetryAfter('not-a-date', now), null);
  assert.equal(parseRetryAfter(null, now), null);
  assert.equal(parseRetryAfter('', now), null);
});

test('RpcClient requires endpoints and a fetch implementation', () => {
  assert.throws(() => new RpcClient({ endpoints: [] }), /at least one endpoint/);
  assert.throws(
    () => new RpcClient({ endpoints: [A], fetchImpl: null }),
    /fetch implementation/,
  );
  assert.equal(new RpcEndpointError('x').retryable, false);
});
