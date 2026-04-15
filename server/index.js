// index.js — Express + WebSocket server (non-Electron fallback)
import 'dotenv/config';
import express from "express";
import { WebSocketServer } from "ws";
import { v4 as uuidv4 } from "uuid";
import { getBrowserForSession, closeBrowserForSession, getPageContext } from "./browser.js";
import { runPipeline } from "../agents/coordinator.js";
import { loadSettings, saveSettings, getAvailableProviders } from "./settings.js";

const app = express();
app.use(express.static("client"));

const server = app.listen(3001, () => {
  console.log("AI Agent server → http://localhost:3001");
});

const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  const sessionId = uuidv4();
  let stopRequested = false;

  console.log(`Session started: ${sessionId}`);
  ws.send(JSON.stringify({ type: "session_id", sessionId }));

  ws.on("message", async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    // ── NAVIGATE ──────────────────────────────────────────────────────────
    if (msg.type === "navigate") {
      try {
        const { page } = await getBrowserForSession(sessionId);
        await page.goto(msg.url, { waitUntil: "domcontentloaded", timeout: 15000 });
        const url = page.url();
        ws.send(JSON.stringify({ type: "url_changed", url }));
        ws.send(JSON.stringify({ type: "log", message: `✅ Loaded: ${url}` }));
      } catch (err) {
        ws.send(JSON.stringify({ type: "error", message: `Navigation failed: ${err.message}` }));
      }
    }

    // ── RUN PIPELINE ──────────────────────────────────────────────────────
    if (msg.type === "run") {
      stopRequested = false;
      try {
        const { page } = await getBrowserForSession(sessionId);
        const settings = await loadSettings();
        const domSnapshot = await getPageContext(page);

        const result = await runPipeline({
          userPrompt: msg.prompt,
          filePaths: msg.selectedFiles || [],
          workspaceRoot: msg.workspaceRoot || null,
          domSnapshot,
          page,
          config: settings,
          ws,
        });

        const url = page.url();
        ws.send(JSON.stringify({ type: "url_changed", url }));
        ws.send(JSON.stringify({ type: "done", result: { success: result.success } }));
      } catch (err) {
        ws.send(JSON.stringify({ type: "error", message: `Pipeline error: ${err.message}` }));
      }
    }

    // ── STOP ──────────────────────────────────────────────────────────────
    if (msg.type === "stop") {
      stopRequested = true;
    }

    // ── CLOSE ─────────────────────────────────────────────────────────────
    if (msg.type === "close") {
      await closeBrowserForSession(sessionId);
      ws.send(JSON.stringify({ type: "browser_closed" }));
    }

    if (msg.type === "get_settings") {
      try {
        const settings = await loadSettings();
        const providers = await getAvailableProviders();
        ws.send(JSON.stringify({ type: "settings", settings, providers }));
      } catch (err) {
        ws.send(JSON.stringify({ type: "settings_error", message: err.message }));
      }
    }

    if (msg.type === "save_settings") {
      try {
        const saved = await saveSettings(msg.settings);
        const providers = await getAvailableProviders();
        ws.send(JSON.stringify({ type: "settings_saved", settings: saved, providers }));
      } catch (err) {
        ws.send(JSON.stringify({ type: "settings_error", message: err.message }));
      }
    }
  });

  ws.on("close", async () => {
    console.log(`Session ended: ${sessionId}`);
    await closeBrowserForSession(sessionId);
  });
});