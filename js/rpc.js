/**
 * Tiny JSON-RPC client tuned for public Base endpoints.
 *
 * - JSON-RPC batching: one HTTP request per batch.
 * - Endpoint fallback: each configured endpoint is tried in turn, with a
 *   remembered preferred endpoint so a fallback is not re-probed every call.
 * - Retry with backoff for rate limits, 5xx, network errors and timeouts,
 *   honouring Retry-After up to a cap (if the server asks for longer than the
 *   cap we move on to the next endpoint instead of stalling the page).
 * - An overall deadline so a dead network results in a clear error, not a
 *   spinner forever.
 * - No credentials, cookies, or tracking. `credentials: 'omit'`.
 */

export class RpcError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RpcError';
  }
}

export class RpcEndpointError extends RpcError {
  constructor(message, options = {}) {
    super(message);
    this.name = 'RpcEndpointError';
    this.retryable = Boolean(options.retryable);
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.code = options.code ?? null;
    this.kind = options.kind ?? 'rpc';
  }
}

export class RpcUnavailableError extends RpcError {
  constructor(message, attempts = []) {
    super(message);
    this.name = 'RpcUnavailableError';
    this.attempts = attempts;
  }
}

export const RETRYABLE_RPC_CODES = new Set([429, -32005, -32011, -32029]);

export function isRetryableHttpStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export function isRetryableJsonRpcError(error) {
  if (!error || typeof error !== 'object') return false;
  if (RETRYABLE_RPC_CODES.has(Number(error.code))) return true;
  return /rate.?limit|too many requests|request limit|throttl|temporar|timeout|timed out|try again|overload|busy/i.test(
    String(error.message ?? ''),
  );
}

/**
 * Parse an HTTP Retry-After header into milliseconds from `nowMs`.
 * Accepts delta-seconds and HTTP-date values. Returns null when unusable.
 */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value == null) return null;
  const text = String(value).trim();
  if (text === '') return null;
  if (/^\d+(\.\d+)?$/.test(text)) {
    return Math.max(0, Math.round(Number(text) * 1000));
  }
  const at = Date.parse(text);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - nowMs);
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// In browsers `fetch` must be called with `window` as its receiver; calling a
// detached `fetch` through `this.fetchImpl(...)` throws "Illegal invocation".
const defaultFetch = (input, init) => globalThis.fetch(input, init);

export class RpcClient {
  constructor(options = {}) {
    const {
      endpoints,
      timeoutMs = 9000,
      maxAttemptsPerEndpoint = 2,
      retryDelaysMs = [600, 1500],
      maxRetryAfterMs = 5000,
      totalBudgetMs = 30000,
      fetchImpl = defaultFetch,
      sleep = defaultSleep,
      now = () => Date.now(),
      headers = {},
      onAttempt = null,
    } = options;

    if (!Array.isArray(endpoints) || endpoints.length === 0) {
      throw new TypeError('RpcClient needs at least one endpoint URL');
    }
    if (typeof fetchImpl !== 'function') {
      throw new TypeError('RpcClient needs a fetch implementation');
    }

    this.endpoints = [...new Set(endpoints)];
    this.timeoutMs = timeoutMs;
    this.maxAttemptsPerEndpoint = Math.max(1, maxAttemptsPerEndpoint);
    this.retryDelaysMs = retryDelaysMs;
    this.maxRetryAfterMs = maxRetryAfterMs;
    this.totalBudgetMs = totalBudgetMs;
    this.fetchImpl = fetchImpl;
    this.sleep = sleep;
    this.now = now;
    this.headers = headers;
    this.onAttempt = typeof onAttempt === 'function' ? onAttempt : null;
    this.preferredIndex = 0;
    this.activeEndpoint = null;
  }

  /**
   * Send one JSON-RPC batch. `calls` is an array of { method, params }.
   * Resolves to { results, endpoint, attempts, usedFallback } where `results`
   * is in the same order as `calls`.
   */
  async sendBatch(calls) {
    if (!Array.isArray(calls) || calls.length === 0) {
      throw new TypeError('sendBatch needs a non-empty array of calls');
    }
    const deadline = this.now() + this.totalBudgetMs;
    const attempts = [];
    const count = this.endpoints.length;

    for (let offset = 0; offset < count; offset += 1) {
      const index = (this.preferredIndex + offset) % count;
      const endpoint = this.endpoints[index];
      let attempt = 0;

      while (attempt < this.maxAttemptsPerEndpoint) {
        attempt += 1;
        const remaining = deadline - this.now();
        if (remaining <= 0) break;

        if (this.onAttempt) {
          try {
            this.onAttempt({ endpoint, attempt });
          } catch {
            /* UI hint must never break RPC work */
          }
        }

        try {
          const results = await this._postOnce(
            endpoint,
            calls,
            Math.min(this.timeoutMs, remaining),
          );
          this.preferredIndex = index;
          this.activeEndpoint = endpoint;
          return {
            results,
            endpoint,
            attempts,
            usedFallback: index !== 0,
          };
        } catch (error) {
          const failure =
            error instanceof RpcEndpointError
              ? error
              : new RpcEndpointError(String(error?.message ?? error), { retryable: true });
          attempts.push({
            endpoint,
            attempt,
            retryable: failure.retryable,
            code: failure.code,
            kind: failure.kind,
            message: failure.message,
          });

          if (!failure.retryable) break; // this endpoint cannot serve us: next one
          if (attempt >= this.maxAttemptsPerEndpoint) break;

          let delay =
            this.retryDelaysMs[Math.min(attempt - 1, this.retryDelaysMs.length - 1)] ?? 0;
          if (failure.retryAfterMs != null) {
            // If the server wants a long cooldown, don't block the page on it.
            if (failure.retryAfterMs > this.maxRetryAfterMs) break;
            delay = Math.max(delay, failure.retryAfterMs);
          }
          if (this.now() + delay >= deadline) break;
          await this.sleep(delay);
        }
      }
    }

    const lastByEndpoint = new Map();
    for (const item of attempts) lastByEndpoint.set(item.endpoint, item);
    const detail = [...lastByEndpoint.entries()]
      .map(([endpoint, item]) => `${endpoint}: ${item.message}`)
      .join(' | ');
    throw new RpcUnavailableError(
      `All ${count} Base RPC endpoint${count === 1 ? '' : 's'} failed` +
        (detail ? ` (${detail})` : '') +
        '. Check your connection and try again.',
      attempts,
    );
  }

  /** Convenience wrapper for a single call. */
  async call(method, params = []) {
    const { results, endpoint, attempts } = await this.sendBatch([{ method, params }]);
    return { result: results[0], endpoint, attempts };
  }

  async _postOnce(endpoint, calls, timeoutMs) {
    const payload = calls.map((call, index) => ({
      jsonrpc: '2.0',
      id: index + 1,
      method: call.method,
      params: call.params ?? [],
    }));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...this.headers },
        body: JSON.stringify(payload),
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') {
        throw new RpcEndpointError(`request timed out after ${Math.round(timeoutMs)} ms`, {
          retryable: true,
          kind: 'timeout',
        });
      }
      throw new RpcEndpointError(`network error: ${error?.message ?? error}`, {
        retryable: true,
        kind: 'network',
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 160);
      } catch {
        /* ignore body read failures */
      }
      throw new RpcEndpointError(
        `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
        {
          retryable: isRetryableHttpStatus(response.status),
          retryAfterMs: parseRetryAfter(response.headers?.get?.('retry-after'), this.now()),
          code: response.status,
          kind: 'http',
        },
      );
    }

    let body;
    try {
      body = await response.json();
    } catch {
      throw new RpcEndpointError('RPC returned a non-JSON response', {
        retryable: true,
        kind: 'parse',
      });
    }

    if (!Array.isArray(body)) {
      const rpcError = body?.error;
      if (rpcError) {
        throw new RpcEndpointError(
          `RPC error ${rpcError.code ?? '?'}: ${rpcError.message ?? 'unknown error'}`,
          {
            retryable: isRetryableJsonRpcError(rpcError),
            retryAfterMs: parseRetryAfter(response.headers?.get?.('retry-after'), this.now()),
            code: rpcError.code ?? null,
            kind: 'jsonrpc',
          },
        );
      }
      throw new RpcEndpointError('Unexpected JSON-RPC response (not a batch array)', {
        retryable: true,
        kind: 'parse',
      });
    }

    const byId = new Map();
    for (const item of body) {
      if (item && typeof item === 'object' && item.id != null) {
        const id = Number(item.id);
        if (Number.isFinite(id)) byId.set(id, item);
      }
    }

    const results = new Array(calls.length);
    for (let index = 0; index < calls.length; index += 1) {
      const item = byId.get(index + 1);
      if (!item) {
        throw new RpcEndpointError(`RPC response is missing id ${index + 1}`, {
          retryable: true,
          kind: 'parse',
        });
      }
      if (item.error) {
        throw new RpcEndpointError(
          `RPC error ${item.error.code ?? '?'}: ${item.error.message ?? 'unknown error'}`,
          {
            retryable: isRetryableJsonRpcError(item.error),
            code: item.error.code ?? null,
            kind: 'jsonrpc',
          },
        );
      }
      if (!('result' in item)) {
        throw new RpcEndpointError(`RPC response for id ${index + 1} has no result`, {
          retryable: true,
          kind: 'parse',
        });
      }
      results[index] = item.result;
    }
    return results;
  }
}
