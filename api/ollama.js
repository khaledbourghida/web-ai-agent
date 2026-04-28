// ollama.js — Ollama Local Model Provider
// Uses the OpenAI-compatible endpoint at /v1/chat/completions
import { retryFetch } from './retryFetch.js';

export default {
  id: 'ollama',
  name: 'Ollama (Local)',
  defaultBaseUrl: 'http://localhost:11434',
  defaultModel: 'gemma4:e4b',

  async ask(messages, system, screenshotB64, config) {
    const { baseUrl, model, temperature } = config.api;
    const host = (baseUrl || 'http://localhost:11434').replace(/\/+$/, '');

    // Ollama exposes an OpenAI-compatible endpoint
    const url = `${host}/v1/chat/completions`;

    const formattedMessages = [
      { role: 'system', content: system }
    ];

    messages.forEach((m, i) => {
      const isLastUser = m.role === 'user' && i === messages.length - 1;

      if (isLastUser && screenshotB64) {
        // Ollama vision models accept images in OpenAI format
        formattedMessages.push({
          role: 'user',
          content: [
            { type: 'text', text: m.content },
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${screenshotB64}` }
            }
          ]
        });
      } else {
        formattedMessages.push({ role: m.role, content: m.content });
      }
    });

    const payload = {
      model: model || 'qwen2.5:7b',
      messages: formattedMessages,
      temperature: temperature ?? 0.1,
      stream: false,
    };

    // Only add response_format for models that support it
    // Some Ollama models (qwen2.5, llama3.1) support JSON mode
    if (config.api?.maxOutputTokens) {
      payload.max_tokens = config.api.maxOutputTokens;
    }

    // Add JSON format hint — Ollama supports this for compatible models
    payload.format = 'json';

    let res;
    try {
      res = await retryFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(120000), // 2 min timeout for local inference
      });
    } catch (err) {
      if (err.name === 'TimeoutError') {
        throw new Error(`Ollama timeout — model "${model}" took too long. Is Ollama running at ${host}?`);
      }
      if (err.code === 'ECONNREFUSED' || err.cause?.code === 'ECONNREFUSED') {
        throw new Error(`Cannot connect to Ollama at ${host}. Is Ollama running? Try: ollama serve`);
      }
      throw new Error(`Ollama connection error: ${err.message}`);
    }

    if (!res.ok) {
      const err = await res.text();
      if (res.status === 404) {
        throw new Error(`Ollama model "${model}" not found. Pull it first: ollama pull ${model}`);
      }
      throw new Error(`Ollama API ${res.status}: ${err}`);
    }

    const data = await res.json();
    const text = data.choices?.[0]?.message?.content;

    if (!text) throw new Error('Ollama returned an empty response');

    return text.trim();
  }
};
