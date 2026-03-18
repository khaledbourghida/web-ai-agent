// index.js
import 'dotenv/config'
import express from "express";
import { WebSocketServer } from "ws";
import { v4 as uuidv4 } from "uuid";
import { getBrowserForSession, closeBrowserForSession } from "./browser.js";
import { runAgent } from "./agent.js";

const app = express();
app.use(express.static("client"));

const server = app.listen(3001, () => {
  console.log("AI Agent server → http://localhost:3001");
});

const wss = new WebSocketServer({ server });

wss.on("connection", (ws) => {
  // Each connection = anonymous session with a random ID
  const sessionId = uuidv4();
  let stopRequested = false;

  console.log(`Session started: ${sessionId}`);

  // Tell the client its session ID so it can display it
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

    // ── RUN ───────────────────────────────────────────────────────────────
    if (msg.type === "run") {
      stopRequested = false;
      try {
        const { page } = await getBrowserForSession(sessionId);

        await runAgent(
          page,
          msg.prompt,
          (log) => ws.send(JSON.stringify({ type: "log", message: log })),
          () => stopRequested,
          msg.appContext || "",
          sessionId           // passed to agent for log shipping
        );

        const url = page.url();
        ws.send(JSON.stringify({ type: "url_changed", url }));
        ws.send(JSON.stringify({ type: "done" }));
      } catch (err) {
        ws.send(JSON.stringify({ type: "error", message: `Agent error: ${err.message}` }));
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
  });

  ws.on("close", async () => {
    console.log(`Session ended: ${sessionId}`);
    await closeBrowserForSession(sessionId);
  });
});