// gemini.js — Google Gemini API Provider via @google/genai SDK
import { GoogleGenAI } from "@google/genai";

export default {
  id: 'gemini',
  name: 'Google Gemini',
  defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  defaultModel: 'gemini-2.0-flash',

  async ask(messages, system, screenshotB64, config) {
    const { apiKey, model } = config.api;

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

    try {
      // Call the model using the new syntax
      const response = await ai.models.generateContent({
        model: model || this.defaultModel,
        contents: contents,
        config: {
          systemInstruction: system,
          temperature: 0.1,
          responseMimeType: "application/json",
          maxOutputTokens: config.api?.maxOutputTokens || 8192,
        }
      });

      if (!response.text) {
        throw new Error("Gemini returned an empty response.");
      }

      return response.text.trim();
    } catch (err) {
      if (err.message?.includes("API key not valid")) {
        throw new Error("Invalid Gemini API key.");
      }
      throw new Error(`Gemini API error: ${err.message}`);
    }
  }
};
