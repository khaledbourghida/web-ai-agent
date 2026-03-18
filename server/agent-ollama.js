// agent.js — Ollama local models (qwen2.5:7b text + minicpm-v vision)
import { getPageContext, getScreenshot } from "./browser.js";
import { executeAction } from "./actions.js";

// ── Config ───────────────────────────────────────────────────────────────────
const OLLAMA_BASE   = process.env.OLLAMA_HOST || "http://localhost:11434";
const TEXT_MODEL    = process.env.OLLAMA_TEXT_MODEL   || "qwen2.5:7b";   // text + JSON
const VISION_MODEL  = process.env.OLLAMA_VISION_MODEL || "minicpm-v";    // screenshot analysis

// ── Ollama text call (qwen2.5:7b) ───────────────────────────────────────────
async function askOllama(messages, system) {
  const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: TEXT_MODEL,
      stream: false,
      options: {
        temperature: 0.1,      // low temp = more deterministic JSON
        num_predict: 400,
      },
      messages: [
        { role: "system", content: system },
        ...messages,
      ],
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Ollama text ${res.status}: ${err}`);
  }

  const data = await res.json();
  return data.message.content.trim();
}

// ── Ollama vision call (minicpm-v / llava) ───────────────────────────────────
// Used only to describe what's on screen — returns a text description
// that gets injected into the text model's context.
async function describeScreenshot(screenshotB64) {
  if (!screenshotB64) return null;

  try {
    const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: VISION_MODEL,
        stream: false,
        options: { temperature: 0.1, num_predict: 300 },
        messages: [
          {
            role: "user",
            content: "Describe this web page screenshot briefly. Focus on: visible buttons, open dropdowns or modals, form fields and their current values, any error messages or toasts. Be concise — max 5 sentences.",
            images: [screenshotB64],  // Ollama vision format
          },
        ],
      }),
    });

    if (!res.ok) return null;
    const data = await res.json();
    return data.message.content.trim();
  } catch {
    return null; // vision failure is non-fatal
  }
}

// ── Parse JSON safely ────────────────────────────────────────────────────────
function parseAction(text) {
  let clean = text.replace(/```json|```/gi, "").trim();
  const jsonMatch = clean.match(/\{[\s\S]*\}/);
  if (jsonMatch) clean = jsonMatch[0];
  return JSON.parse(clean);
}

// ── Main agent loop ──────────────────────────────────────────────────────────
export async function runAgent(page, userPrompt, onLog, isStopped = () => false, appContext = "") {
  const messages = [];

  const appSection = appContext?.trim()
    ? `\nApp-specific UI knowledge:\n${appContext.trim()}\n`
    : "";

  const system = `You are a browser automation agent.
CRITICAL: Your entire response must be a single raw JSON object. No text before, no text after, no markdown, no code fences. Just the JSON.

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
1. text= for buttons/links:  text=إضافة منتج
2. aria-label:               [aria-label="Submit"]
3. id:                       #product-name
4. name attribute:           input[name="price"]
5. unique class:             button.save-btn
NEVER use nth-of-type or index-based selectors.
${appSection}
Rules:
- ONE action per response. ONLY the JSON.
- If a dialog/modal appeared, interact with it before the main task.
- After clicking a dropdown trigger, wait — options appear in the next snapshot.
- ariaExpanded=true means dropdown is open — look for role=option elements.
- ariaSelected/ariaChecked show current state — use them to confirm success.
- Use "done" only when the entire task is fully complete.`;

  messages.push({ role: "user", content: userPrompt });

  // Check if vision model is available
  let visionAvailable = false;
  try {
    const check = await fetch(`${OLLAMA_BASE}/api/tags`);
    if (check.ok) {
      const tags = await check.json();
      visionAvailable = tags.models?.some(m => m.name.startsWith(VISION_MODEL.split(":")[0]));
    }
  } catch {}

  if (visionAvailable) {
    onLog(`◈ Vision model: ${VISION_MODEL} ✓`);
  } else {
    onLog(`◈ Vision model not found — running text-only (pull ${VISION_MODEL} for vision)`);
  }

  for (let step = 0; step < 60; step++) {
    if (isStopped()) {
      onLog("⏹ Agent stopped by user");
      break;
    }

    // 1. Fresh DOM snapshot every step
    let pageContext;
    try {
      pageContext = await getPageContext(page);
    } catch (err) {
      onLog(`❌ Snapshot failed: ${err.message}`);
      break;
    }

    // 2. Screenshot → vision model describes what it sees
    let visualDescription = null;
    if (visionAvailable) {
      try {
        const screenshot = await getScreenshot(page);
        visualDescription = await describeScreenshot(screenshot);
      } catch {
        // non-fatal
      }
    }

    // 3. Build the user message: DOM + visual description
    let userContent = `Current page state:\n${JSON.stringify(pageContext, null, 2)}`;
    if (visualDescription) {
      userContent += `\n\nVisual description of the page (from screenshot):\n${visualDescription}`;
    }

    messages.push({ role: "user", content: userContent });

    // ── Trim context: keep goal + last 6 messages ────────────────────────
    if (messages.length > 8) {
      const goal   = messages[0];
      const recent = messages.slice(-6);
      messages.length = 0;
      messages.push(goal, ...recent);
    }

    // 4. Ask qwen2.5 for the next action
    let text;
    try {
      text = await askOllama(messages, system);
    } catch (err) {
      onLog(`❌ Ollama error: ${err.message}`);
      onLog("   Make sure Ollama is running: ollama serve");
      break;
    }

    // 5. Parse JSON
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

    // 6. Done?
    if (action.action === "done") {
      onLog(`✅ ${action.message}`);
      break;
    }

    // 7. Execute with 3-tier fallback
    try {
      await executeAction(page, action);
    } catch (err) {
      onLog(`❌ Action failed: ${err.message}`);
      messages.push({
        role: "user",
        content: `Action failed: "${err.message}". Selector "${action.selector}" did not work. Try a completely different selector or approach.`,
      });
    }

    // 8. Wait for page to settle
    try {
      await page.waitForLoadState("networkidle", { timeout: 4000 });
    } catch {
      await page.waitForTimeout(400);
    }
  }
}