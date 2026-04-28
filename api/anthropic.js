// anthropic.js — Anthropic API Provider via Fetch
import { retryFetch } from './retryFetch.js';

export default {
  id: 'anthropic',
  name: 'Anthropic (Claude)',
  defaultBaseUrl: 'https://api.anthropic.com/v1',
  defaultModel: 'claude-3-5-sonnet-latest',

  async ask(messages, system, screenshotB64, config) {
    const { baseUrl, apiKey, model, temperature } = config.api;

    if (!apiKey) throw new Error("API key not configured for Anthropic. Check your .env file or Settings.");

    const finalBaseUrl = baseUrl || 'https://api.anthropic.com/v1';
    const url = `${finalBaseUrl.replace(/\/+$/, '')}/messages`;

    // Anthropic payload format
    const formattedMessages = messages.map((m, i) => {
      const role = m.role === "assistant" ? "assistant" : "user";
      const isLastUser = m.role === "user" && i === messages.length - 1;

      if (isLastUser && screenshotB64) {
        return {
          role,
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: "image/jpeg",
                data: screenshotB64
              }
            },
            { type: "text", text: m.content }
          ]
        };
      }

      return { role, content: m.content };
    });

    const res = await retryFetch(url, {
      method: "POST",
      headers: { 
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true" // Needed if originating directly from Browser context in some Electron setups, though we are in Node
      },
      body: JSON.stringify({
        model: model,
        system: system, // Anthropic puts system prompt at root level
        messages: formattedMessages,
        max_tokens: config.api?.maxOutputTokens || 8192,
        temperature: temperature ?? 0.1
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      if (res.status === 429) {
        throw new Error("Anthropic API rate limit reached or out of credits.");
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error("Invalid Anthropic API key.");
      }
      throw new Error(`Anthropic API ${res.status}: ${err}`);
    }

    const data = await res.json();
    
    // Extact text block
    const textBlock = data.content?.find(c => c.type === "text");
    const text = textBlock?.text;
    
    if (!text) throw new Error("Anthropic returned an empty response");

    return text.trim();
  }
};
