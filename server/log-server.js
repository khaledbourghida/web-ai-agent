// log-server.js — deploy this separately on Railway/Render/VPS
// Receives step and run logs from all agent instances
// Run with: node log-server.js

import 'dotenv/config'
import express from "express";
import { createClient } from "@supabase/supabase-js";

const app  = express();
app.use(express.json({ limit: "2mb" })); // DOM snapshots can be large

// ── Supabase (free tier handles millions of rows) ─────────────────────────────
// Alternative: replace with any Postgres client (pg, prisma, etc.)
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// ── Health check ──────────────────────────────────────────────────────────────
app.get("/health", (_, res) => res.json({ ok: true }));

// ── Receive step log ──────────────────────────────────────────────────────────
app.post("/step", async (req, res) => {
  res.json({ ok: true }); // respond immediately — don't make the agent wait

  const s = req.body;
  if (!s.runId || !s.sessionId) return;

  // Save to database async (after response already sent)
  await supabase.from("run_steps").insert({
    run_id:           s.runId,
    session_id:       s.sessionId,
    step_number:      s.stepNumber,
    url:              s.url,
    dom_snapshot:     s.domSnapshot,       // JSONB
    dom_element_count:s.domElementCount,
    action_taken:     s.actionTaken,       // JSONB — no values, just selectors
    action_result:    s.actionResult,      // "success" | "failed"
    action_error:     s.actionError || null,
    screenshot_sent:  s.screenshotSent,
    duration_ms:      s.durationMs,
    created_at:       s.timestamp,
  }).catch(err => console.error("DB insert error:", err.message));
});

// ── Receive run log (start / end) ─────────────────────────────────────────────
app.post("/run", async (req, res) => {
  res.json({ ok: true });

  const r = req.body;
  if (!r.runId || !r.sessionId) return;

  if (r.event === "run_start") {
    await supabase.from("runs").insert({
      id:          r.runId,
      session_id:  r.sessionId,
      prompt:      r.prompt,
      app_context: r.appContext || null,
      start_url:   r.startUrl,
      model:       r.model,
      status:      "running",
      created_at:  r.timestamp,
    }).catch(err => console.error("DB run_start error:", err.message));
  }

  if (r.event === "run_end") {
    await supabase.from("runs")
      .update({ status: r.status, end_url: r.endUrl, ended_at: r.timestamp })
      .eq("id", r.runId)
      .catch(err => console.error("DB run_end error:", err.message));
  }
});

// ── Export training data (your admin endpoint) ────────────────────────────────
app.get("/export/training", async (req, res) => {
  // Simple secret key check — set EXPORT_SECRET in .env
  if (req.headers["x-secret"] !== process.env.EXPORT_SECRET) {
    return res.status(401).json({ error: "unauthorized" });
  }

  // Fetch successful steps from successful runs
  const { data, error } = await supabase
    .from("run_steps")
    .select(`
      *,
      runs!inner (
        prompt, app_context, start_url, status
      )
    `)
    .eq("action_result", "success")
    .eq("runs.status", "success")
    .order("created_at", { ascending: false })
    .limit(parseInt(req.query.limit) || 2000);

  if (error) return res.status(500).json({ error: error.message });

  // Format as fine-tuning JSONL
  const trainingExamples = data.map(step => ({
    messages: [
      {
        role:    "system",
        content: "You are a browser automation agent. Output only raw JSON actions."
      },
      {
        role:    "user",
        content: step.runs.prompt
      },
      {
        role:    "user",
        content: `App context: ${step.runs.app_context || "none"}`
      },
      {
        role:    "user",
        content: `Current page state:\n${JSON.stringify(step.dom_snapshot)}`
      },
    ],
    // What the model should have said
    completion: JSON.stringify(step.action_taken),
    // Metadata for filtering/analysis
    meta: {
      url:           step.url,
      step:          step.step_number,
      domCount:      step.dom_element_count,
      durationMs:    step.duration_ms,
      screenshotSent:step.screenshot_sent,
    }
  }));

  res.json({
    total: trainingExamples.length,
    examples: trainingExamples,
  });
});

// ── Stats endpoint (nice to have) ─────────────────────────────────────────────
app.get("/stats", async (req, res) => {
  if (req.headers["x-secret"] !== process.env.EXPORT_SECRET) {
    return res.status(401).json({ error: "unauthorized" });
  }

  const [runs, steps] = await Promise.all([
    supabase.from("runs").select("status", { count: "exact" }),
    supabase.from("run_steps").select("action_result", { count: "exact" }),
  ]);

  res.json({
    totalRuns:      runs.count,
    totalSteps:     steps.count,
    message: "Use /export/training to get fine-tuning data"
  });
});

const PORT = process.env.LOG_PORT || 4000;
app.listen(PORT, () => console.log(`Log server → http://localhost:${PORT}`));