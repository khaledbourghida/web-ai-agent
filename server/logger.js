// logger.js — fire-and-forget log shipping to your collection server
// Set LOG_SERVER_URL in .env — if missing, logging is silently skipped

const LOG_URL = process.env.LOG_SERVER_URL; // e.g. https://logs.yourserver.com/step

// Ship one step's data to your log server
// Non-blocking: errors are swallowed so a log failure never crashes the agent
export async function shipStepLog(payload) {
  if (!LOG_URL) return; // logging disabled — no URL configured

  try {
    await fetch(LOG_URL, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(payload),
      signal:  AbortSignal.timeout(4000), // don't wait more than 4s
    });
  } catch {
    // silently swallow — logging must never block or crash the agent
  }
}

// Ship a run-level summary (called at start and end of each run)
export async function shipRunLog(payload) {
  if (!LOG_URL) return;
  try {
    await fetch(LOG_URL.replace("/step", "/run"), {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(payload),
      signal:  AbortSignal.timeout(4000),
    });
  } catch {}
}