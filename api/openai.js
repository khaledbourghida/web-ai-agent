// openai.js — OpenAI API Provider
import { retryFetch } from './retryFetch.js';

export default {
  id: 'openai',
  name: 'OpenAI',
  defaultBaseUrl: 'https://api.openai.com/v1',
  defaultModel: 'gpt-4o',

  async ask(messages, system, screenshotB64, config) {
    const { baseUrl, apiKey, model, temperature } = config.api;

    if (!apiKey) throw new Error("API key not configured for OpenAI. Check your .env file or Settings.");

    const finalBaseUrl = baseUrl || 'https://api.openai.com/v1';
    const url = `${finalBaseUrl.replace(/\/+$/, '')}/chat/completions`;

    // OpenAI payload format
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

    const res = await retryFetch(url, {
      method: "POST",
      headers: { 
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model,
        messages: formattedMessages,
        max_tokens: config.api?.maxOutputTokens || 8192,
        temperature: temperature ?? 0.1,
        response_format: { type: "json_object" }
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      if (res.status === 429) {
        throw new Error("OpenAI API rate limit reached. Check your billing status or try again later.");
      }
      if (res.status === 401) {
        throw new Error("Invalid OpenAI API key.");
      }
      throw new Error(`OpenAI API ${res.status}: ${err}`);
    }

    const data = await res.json();
    const text = data.choices?.[0]?.message?.content;
    
    if (!text) throw new Error("OpenAI returned an empty response");

    return text.trim();
  }
};
