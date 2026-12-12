'use strict';
// Outbound HTTP for provider adapters: timeouts, safe retries (GET only), and secret redaction in errors.
class ProviderError extends Error {
  constructor(provider, message, { status = 0, retryable = false, body = null } = {}) {
    super(`${provider}: ${message}`); this.provider = provider; this.status = status; this.retryable = retryable; this.body = body;
  }
}
function redact(s) { return String(s).replace(/(FLWSECK[_-][A-Za-z0-9_-]+|sk_(live|test)_[A-Za-z0-9]+|whsec_[A-Za-z0-9]+|Bearer\s+\S+)/g, '[redacted]'); }

function client(provider, { baseUrl, headers, fetchImpl = globalThis.fetch, timeoutMs = 15_000 }) {
  return async function call(method, path, body, { retries = method === 'GET' ? 2 : 0 } = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetchImpl(baseUrl + path, {
          method, headers: { 'content-type': 'application/json', accept: 'application/json', ...headers() },
          body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs)
        });
        const text = await res.text();
        let json; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 300) }; }
        if (res.status >= 500 || res.status === 429) throw new ProviderError(provider, `HTTP ${res.status}`, { status: res.status, retryable: true, body: json });
        if (res.status >= 400) throw new ProviderError(provider, redact(json.message || json.error || `HTTP ${res.status}`), { status: res.status, retryable: false, body: json });
        return json;
      } catch (e) {
        lastErr = e instanceof ProviderError ? e : new ProviderError(provider, redact(e.message || 'network error'), { retryable: true });
        if (!lastErr.retryable || attempt === retries) throw lastErr;
        await new Promise(r => setTimeout(r, 300 * 2 ** attempt));
      }
    }
    throw lastErr;
  };
}
module.exports = { client, ProviderError, redact };
