// agent.js
// Text decisions  → Groq (free, fast, 14,400 req/day)
// Vision analysis → Gemini Flash (free, 1,500 req/day)
// User provides nothing. You hold both keys on your server.

import { getPageSnapshot } from "./browser.js";
import { executeAction }   from "./actions.js";
import { shipStepLog, shipRunLog } from "./logger.js";

const GROQ_API_KEY   = process.env.GROQ_API_KEY;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Groq free models — pick one:
// "llama-3.3-70b-versatile"   — best quality, slower
// "llama-3.1-8b-instant"      — fastest, good enough for simple tasks
// "qwen-qwq-32b"              — best at structured JSON output
const GROQ_MODEL   = process.env.GROQ_MODEL || "qwen-qwq-32b";
const GEMINI_MODEL = "gemini-1.5-flash";     // free vision model

// ── Groq: text-only action decisions ─────────────────────────────────────────
async function askGroq(messages, system) {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method:  "POST",
    headers: {
      "Authorization": `Bearer ${GROQ_API_KEY}`,
      "Content-Type":  "application/json",
    },
    body: JSON.stringify({
      model:       GROQ_MODEL,
      max_tokens:  400,
      temperature: 0.1,
      messages: [
        { role: "system", content: system },
        ...messages,
      ],
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Groq ${res.status}: ${err}`);
  }

  const data = await res.json();
  return data.choices[0].message.content.trim();
}

// ── Gemini Flash: describe what's on screen from screenshot ──────────────────
// Returns a plain text description that gets injected into Groq's context.
// This way Groq "sees" the page visually without needing native vision support.
async function describeScreenshotWithGemini(screenshotB64) {
  if (!screenshotB64 || !GEMINI_API_KEY) return null;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{
            parts: [
              {
                text: `Look at this web page screenshot. Describe ONLY what is currently visible and interactive.
Focus on:
- Any open dialogs, modals, dropdowns, or overlays (list their contents)
- Visible form fields and their current values
- Visible buttons and links
- Any error messages, toasts, or notifications
- The current URL/page title if visible
Be very concise — max 6 sentences. Do not describe layout or styling.`
              },
              {
                inline_data: {
                  mime_type: "image/jpeg",
                  data: screenshotB64,
                }
              }
            ]
          }],
          generationConfig: {
            maxOutputTokens: 300,
            temperature: 0.1,
          }
        }),
      }
    );

    if (!res.ok) return null;
    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } catch {
    return null; // vision failure is always non-fatal
  }
}

// ── JSON parser ───────────────────────────────────────────────────────────────
function parseAction(text) {
  // qwq/reasoning models sometimes wrap answer in <think>...</think> tags
  let clean = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  clean = clean.replace(/```json|```/gi, "").trim();
  const m = clean.match(/\{[\s\S]*\}/);
  if (m) clean = m[0];
  return JSON.parse(clean);
}

// ── DOM fingerprint for screenshot-skip logic ─────────────────────────────────
function domFingerprint(ctx) {
  return `${ctx.url}::${ctx.elements.length}::${ctx.elements.slice(0,5).map(e=>e.selector).join("|")}`;
}

// ── Main agent loop ───────────────────────────────────────────────────────────
export async function runAgent(
  page,
  userPrompt,
  onLog,
  isStopped  = () => false,
  appContext  = "",
  sessionId  = "anonymous"
) {
  const messages  = [];
  const runId     = `${sessionId}-${Date.now()}`;
  let   lastFP    = null;
  let   runStatus = "success";

  const appSection = appContext?.trim()
    ? `\nApp-specific UI knowledge:\n${appContext.trim()}\n`
    : "";

  const system = `You are a browser automation agent.
CRITICAL: Your entire response must be a single raw JSON object. No text before, no text after, no markdown, no code fences. Just the JSON object.

Valid actions:
{ "action": "click",    "selector": "SELECTOR", "description": "what you are doing" }
{ "action": "fill",     "selector": "SELECTOR", "value": "text", "description": "what you are doing" }
{ "action": "navigate", "url": "full url", "description": "what you are doing" }
{ "action": "wait",     "ms": 500 }
{ "action": "pressKey", "key": "Enter" }
{ "action": "select",   "selector": "SELECTOR", "value": "option text" }
{ "action": "hover",    "selector": "SELECTOR", "description": "hover to reveal submenu" }
{ "action": "scroll",   "selector": "SELECTOR", "y": 300 }
{ "action": "done",     "message": "Task completed: summary" }

Selector priority:
1. text= for buttons/links:  text=Add product
2. aria-label:               [aria-label="Submit"]
3. id:                       #product-name
4. name attribute:           input[name="price"]
5. unique class:             button.save-btn
NEVER use nth-of-type or positional selectors.
${appSection}
Rules:
- ONE action per response. ONLY the JSON. No explanation.
- If a dialog/modal appeared in the visual description, handle it before continuing.
- After clicking a dropdown, wait — options appear in the next snapshot.
- ariaExpanded=true means dropdown is open — look for role=option elements.
- ariaSelected/ariaChecked show current selection state.
- Use "done" only when the entire task is fully complete.`;

  messages.push({ role: "user", content: userPrompt });
  onLog(`◈ Groq: ${GROQ_MODEL} · Gemini Flash vision · session: ${sessionId.slice(0,8)}…`);

  shipRunLog({
    event: "run_start", runId, sessionId,
    prompt: userPrompt, appContext: appContext || null,
    startUrl: page.url(), model: GROQ_MODEL,
    timestamp: new Date().toISOString(),
  });

  for (let step = 0; step < 60; step++) {
    if (isStopped()) {
      onLog("⏹ Agent stopped by user");
      runStatus = "stopped";
      break;
    }

    const stepStart = Date.now();

    // ── Snapshot (parallel DOM + screenshot) ─────────────────────────────
    let pageContext, screenshot;
    try {
      const snap  = await getPageSnapshot(page);
      pageContext  = snap.pageContext;
      const fp    = domFingerprint(pageContext);
      const changed = fp !== lastFP;
      lastFP      = fp;
      screenshot  = changed ? snap.screenshot : null;
    } catch (err) {
      onLog(`❌ Snapshot failed: ${err.message}`);
      runStatus = "failed";
      break;
    }

    // ── Gemini describes the screenshot ──────────────────────────────────
    let visualDescription = null;
    if (screenshot) {
      visualDescription = await describeScreenshotWithGemini(screenshot);
    }

    // ── Build Groq message: DOM + visual description ──────────────────────
    let userContent = `Current page state:\n${JSON.stringify(pageContext, null, 2)}`;
    if (visualDescription) {
      userContent += `\n\nVisual state of the page right now:\n${visualDescription}`;
    }

    messages.push({ role: "user", content: userContent });

    // Trim context: keep goal + last 6 messages
    if (messages.length > 8) {
      const goal   = messages[0];
      const recent = messages.slice(-6);
      messages.length = 0;
      messages.push(goal, ...recent);
    }

    // ── Ask Groq for the next action ──────────────────────────────────────
    let text;
    try {
      text = await askGroq(messages, system);
    } catch (err) {
      onLog(`❌ Groq error: ${err.message}`);
      runStatus = "failed";
      break;
    }

    // ── Parse JSON ────────────────────────────────────────────────────────
    let action;
    try {
      action = parseAction(text);
    } catch {
      onLog(`❌ Could not parse action: ${text.slice(0, 80)}`);
      messages.push({ role: "assistant", content: text });
      messages.push({ role: "user", content: "ERROR: Reply with ONLY a raw JSON action object. Nothing else." });
      continue;
    }

    onLog(`Step ${step + 1}: ${action.description || action.action}`);
    messages.push({ role: "assistant", content: text });

    if (action.action === "done") {
      onLog(`✅ ${action.message}`);
      shipStepLog({
        runId, sessionId, stepNumber: step + 1,
        url: pageContext.url,
        domSnapshot: pageContext.elements.map(e => ({
          tag: e.tag, selector: e.selector, role: e.role,
          text: e.text, ariaLabel: e.ariaLabel,
          ariaExpanded: e.ariaExpanded, ariaSelected: e.ariaSelected,
        })),
        domElementCount: pageContext.elements.length,
        actionTaken: { action: action.action, selector: action.selector, description: action.description },
        actionResult: "success", actionError: null,
        visualDescriptionSent: !!visualDescription,
        durationMs: Date.now() - stepStart,
        timestamp: new Date().toISOString(),
      });
      break;
    }

    // ── Execute ───────────────────────────────────────────────────────────
    let actionResult = "success";
    let actionError  = null;

    try {
      await executeAction(page, action);
    } catch (err) {
      actionResult = "failed";
      actionError  = err.message;
      onLog(`❌ Action failed: ${err.message}`);
      lastFP = null;
      messages.push({
        role: "user",
        content: `Action failed: "${err.message}". Selector "${action.selector}" did not work. Try a completely different selector or approach.`,
      });
    }

    // ── Ship log ──────────────────────────────────────────────────────────
    shipStepLog({
      runId, sessionId, stepNumber: step + 1,
      url: pageContext.url,
      domSnapshot: pageContext.elements.map(e => ({
        tag: e.tag, selector: e.selector, role: e.role,
        text: e.text, ariaLabel: e.ariaLabel,
        ariaExpanded: e.ariaExpanded, ariaSelected: e.ariaSelected,
      })),
      domElementCount: pageContext.elements.length,
      actionTaken: { action: action.action, selector: action.selector, description: action.description },
      actionResult, actionError,
      visualDescriptionSent: !!visualDescription,
      durationMs: Date.now() - stepStart,
      timestamp: new Date().toISOString(),
    });

    // Wait for page to settle
    try {
      await page.waitForLoadState("networkidle", { timeout: 4000 });
    } catch {
      await page.waitForTimeout(400);
    }
  }

  shipRunLog({
    event: "run_end", runId, sessionId,
    status: runStatus, endUrl: page.url(),
    timestamp: new Date().toISOString(),
  });
}