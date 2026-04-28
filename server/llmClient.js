import { getCachedLLM, setCachedLLM, hashPrompt } from './cache.js';

/**
 * Wraps an AI provider's ask method with the SQLite LLM cache.
 * Skips the network and returns the cached response if it exists.
 * 
 * @param {Array} messages 
 * @param {string} system 
 * @param {string|null} screenshotB64 
 * @param {object} config 
 * @param {function} onLog optional logger
 * @returns {Promise<string>}
 */
export async function askLLM(messages, system, screenshotB64, config, onLog) {
  const providerId = config.api?.provider || 'gemini';
  const model = config.api?.model || 'default';
  
  // Compute cache key
  const promptPayload = JSON.stringify({ messages, system, hasScreenshot: !!screenshotB64 });
  const cacheKey = hashPrompt(providerId, model, promptPayload);
  
  // Check cache
  const cached = getCachedLLM(cacheKey);
  if (cached) {
    if (onLog) onLog(`     🧠 Cache hit for LLM response (${providerId}/${model})`);
    return cached;
  }
  
  // Load provider dynamically
  let adapter;
  try {
    // Relative path works because llmClient is in server/, api is in api/
    adapter = (await import(`../api/${providerId}.js`)).default;
  } catch (err) {
    throw new Error(`API provider '${providerId}' not found. Check settings.`);
  }

  // Call API
  const response = await adapter.ask(messages, system, screenshotB64, config);
  
  // Save to cache
  const promptHash = cacheKey.slice(0, 16);
  setCachedLLM(cacheKey, providerId, model, promptHash, response);
  
  return response;
}
