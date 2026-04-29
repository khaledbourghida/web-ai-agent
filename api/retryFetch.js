// retryFetch.js — Shared fetch wrapper with exponential backoff for LLM providers
//
// Retries on:
//   • HTTP 429 (rate limit)
//   • HTTP 5xx (server errors: 500, 502, 503, 504)
// Passes through all other errors immediately.

const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;

export async function retryFetch(url, options = {}, retryOpts = {}) {
  const maxRetries = retryOpts.maxRetries ?? MAX_RETRIES;
  const baseDelay = retryOpts.baseDelay ?? BASE_DELAY_MS;
  const onRetry = retryOpts.onRetry || null;

  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, options);

      if (res.ok || !isRetryable(res.status)) {
        return res;
      }

      if (attempt === maxRetries) {
        return res;
      }

      const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
      const delay = retryAfter || baseDelay * Math.pow(2, attempt);

      if (onRetry) onRetry(attempt + 1, res.status, delay);
      await sleep(delay);

    } catch (err) {

      lastError = err;

      if (attempt === maxRetries) {
        throw err;
      }

      const delay = baseDelay * Math.pow(2, attempt);
      if (onRetry) onRetry(attempt + 1, 0, delay);
      await sleep(delay);
    }
  }

  throw lastError || new Error('retryFetch: exhausted retries');
}

function isRetryable(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

function parseRetryAfter(header) {
  if (!header) return null;
  const seconds = parseFloat(header);
  if (!isNaN(seconds) && seconds > 0 && seconds < 120) {
    return seconds * 1000;
  }
  return null;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
