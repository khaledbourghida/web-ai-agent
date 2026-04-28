// openrouter.js — OpenRouter API Provider
import { retryFetch } from './retryFetch.js';

export default {
  id: 'openrouter',
  name: 'OpenRouter',
  defaultBaseUrl: 'https://openrouter.ai/api/v1',
  defaultModel: 'qwen/qwen3-coder',

  async ask(messages, system, screenshotB64, config) {
    const { baseUrl, apiKey, model, temperature } = config.api;

    if (!apiKey) throw new Error("API key not configured for OpenRouter. Check your .env file or Settings.");

    const finalBaseUrl = baseUrl || 'https://openrouter.ai/api/v1';
    const url = `${finalBaseUrl.replace(/\/+$/, '')}/chat/completions`;

    // OpenRouter uses the exact same format as OpenAI
    const formattedMessages = [
      { role: "system", content: system }
    ];

    messages.forEach((m, i) => {
      const isLastUser = m.role === "user" && i === messages.length - 1;

      if (isLastUser && screenshotB64) {
        formattedMessages.push({
          role: "user",
          content: [
            { type: "text", text: m.content },
            {
              type: "image_url",
              image_url: { url: `data:image/jpeg;base64,${screenshotB64}` }
            }
          ]
        });
      } else {
        formattedMessages.push({ role: m.role, content: m.content });
      }
    });

    // Note: response_format is supported by some models on OpenRouter, but not all.
    // If the chosen model doesn't support JSON mode, it might fail. We pass it anyway as best practice for agents.
    const payload = {
      model: model,
      messages: formattedMessages,
      max_tokens: config.api?.maxOutputTokens || 8192,
      temperature: temperature ?? 0.1,
      response_format: { type: "json_object" }
    };

    const res = await retryFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`,
        "HTTP-Referer": "https://github.com/web-ai-tester", // OpenRouter asks for this
        "X-Title": "Web AI Agent"
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.text();
      if (res.status === 402) {
        throw new Error("OpenRouter insufficient credits.");
      }
      if (res.status === 401) {
        throw new Error("Invalid OpenRouter API key.");
      }
      throw new Error(`OpenRouter API ${res.status}: ${err}`);
    }

    const data = await res.json();
    const text = data.choices?.[0]?.message?.content;

    if (!text) throw new Error("OpenRouter returned an empty response");

    return text.trim();
  }
};
