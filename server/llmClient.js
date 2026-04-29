
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { getCachedLLM, setCachedLLM, hashPrompt } from './cache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.join(__dirname, '..', 'api');

const KNOWN_PROVIDERS = new Set(
  fs.readdirSync(API_DIR)
    .filter(f => f.endsWith('.js') && f !== 'retryFetch.js')
    .map(f => f.replace('.js', ''))
);

export function validateProviderConfig(config, agentName = 'global') {
  const providerId = config.api?.provider || 'gemini';
  const apiKey = config.api?.apiKey || '';

  if (!KNOWN_PROVIDERS.has(providerId) && providerId !== 'ollama') {
    console.warn(
      `⚠ [${agentName}] Unknown API provider "${providerId}". ` +
      `Available: ${[...KNOWN_PROVIDERS, 'ollama'].join(', ')}. ` +
      `Falling back to "gemini".`
    );
    return { valid: false, reason: `Unknown provider "${providerId}"` };
  }

  if (providerId !== 'ollama' && !apiKey) {
    console.warn(
      `⚠ [${agentName}] No API key configured for "${providerId}". ` +
      `Set it in Settings or via environment variables. ` +
      `LLM calls for this agent will fail.`
    );
    return { valid: false, reason: `No API key for "${providerId}"` };
  }

  return { valid: true };
}

export async function askLLM(messages, system, screenshotB64, config, onLog) {
  const providerId = config.api?.provider || 'gemini';
  const model = config.api?.model || 'default';

  const promptPayload = JSON.stringify({ messages, system, hasScreenshot: !!screenshotB64 });
  const cacheKey = hashPrompt(providerId, model, promptPayload);

  const cached = getCachedLLM(cacheKey);
  if (cached) {
    if (onLog) onLog(`     🧠 Cache hit for LLM response (${providerId}/${model})`);
    return cached;
  }

  if (!KNOWN_PROVIDERS.has(providerId) && providerId !== 'ollama') {
    throw new Error(
      `API provider "${providerId}" not found. ` +
      `Available providers: ${[...KNOWN_PROVIDERS, 'ollama'].join(', ')}. ` +
      `Check your settings.json or the Settings page.`
    );
  }

  let adapter;
  try {
    adapter = (await import(`../api/${providerId}.js`)).default;
  } catch (err) {
    throw new Error(
      `Failed to load API provider "${providerId}": ${err.message}. ` +
      `Make sure the file "api/${providerId}.js" exists and exports a default adapter.`
    );
  }

  if (!config.api?.apiKey && providerId !== 'ollama') {
    throw new Error(
      `No API key configured for "${providerId}" (model: ${model}). ` +
      `Set the key in Settings → API Configuration, or via environment variables.`
    );
  }

  const response = await adapter.ask(messages, system, screenshotB64, config);

  const promptHash = cacheKey.slice(0, 16);
  setCachedLLM(cacheKey, providerId, model, promptHash, response);

  return response;
}
