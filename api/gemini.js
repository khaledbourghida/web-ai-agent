// gemini.js — Google Gemini API Provider via @google/genai SDK
import { GoogleGenAI } from "@google/genai";

export default {
  id: 'gemini',
  name: 'Google Gemini',
  defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  defaultModel: 'gemini-2.0-flash',

  async ask(messages, system, screenshotB64, config) {
    const { apiKey, model, temperature } = config.api;

    if (!apiKey) throw new Error("API key not configured for Gemini. Check your .env file or Settings.");

    // Initialize the official SDK
    const ai = new GoogleGenAI({ apiKey });

    // Format messages for the SDK
    const contents = messages.map((m, i) => {
      const role = m.role === "assistant" ? "model" : "user";
      const isLastUser = m.role === "user" && i === messages.length - 1;

      if (isLastUser && screenshotB64) {
        return {
          role,
          parts: [
            { text: m.content },
            { inlineData: { mimeType: "image/jpeg", data: screenshotB64 } }
          ]
        };
      }

      return { role, parts: [{ text: m.content }] };
    });

    const MAX_RETRIES = 3;
    const BASE_DELAY_MS = 1000;
    let lastError;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        // Call the model using the new syntax
        const response = await ai.models.generateContent({
          model: model || this.defaultModel,
          contents: contents,
          config: {
            systemInstruction: system,
            temperature: temperature ?? 0.1,
            responseMimeType: "application/json",
            maxOutputTokens: config.api?.maxOutputTokens || 8192,
          }
        });

        if (!response.text) {
          throw new Error("Gemini returned an empty response.");
        }

        return response.text.trim();
      } catch (err) {
        lastError = err;

        if (err.message?.includes("API key not valid")) {
          throw new Error("Invalid Gemini API key.");
        }

        // Retry on rate limit (429) or server errors (5xx)
        const isRetryable = err.status === 429
          || (err.status >= 500 && err.status <= 599)
          || err.message?.includes('429')
          || err.message?.includes('RESOURCE_EXHAUSTED');

        if (!isRetryable || attempt === MAX_RETRIES) {
          throw new Error(`Gemini API error: ${err.message}`);
        }

        const delay = BASE_DELAY_MS * Math.pow(2, attempt);
        await new Promise(r => setTimeout(r, delay));
      }
    }

    throw new Error(`Gemini API error: ${lastError?.message || 'unknown'}`);
  }
};
