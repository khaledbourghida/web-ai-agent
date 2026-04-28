// browser.js
import { chromium } from "playwright";

// Per-session browser map — no shared global state
const sessions = new Map();

export async function getBrowserForSession(sessionId) {
  if (!sessions.has(sessionId)) {
    const browser = await chromium.launch({ headless: false });
    const page    = await browser.newPage();
    sessions.set(sessionId, { browser, page });
  }
  return sessions.get(sessionId);
}

export async function closeBrowserForSession(sessionId) {
  const s = sessions.get(sessionId);
  if (s) {
    await s.browser.close().catch(() => {});
    sessions.delete(sessionId);
  }
}

// ── DOM snapshot — viewport only ─────────────────────────────────────────────
export async function getPageContext(page) {
  return await page.evaluate(() => {
    function getSelector(el) {
      if (el.dataset.testid)             return `[data-testid="${el.dataset.testid}"]`;
      if (el.id)                         return `#${el.id}`;
      if (el.getAttribute("aria-label")) return `[aria-label="${el.getAttribute("aria-label")}"]`;
      if (el.name)                       return `${el.tagName.toLowerCase()}[name="${el.name}"]`;
      if (el.className && typeof el.className === "string") {
        const cls = el.className.trim().split(/\s+/)
          .filter(c => c && !c.match(/^(active|open|focused|hover|disabled|selected|visible|hidden)$/i));
        if (cls.length) {
          const sel = el.tagName.toLowerCase() + "." + cls.slice(0, 3).join(".");
          try { if (document.querySelectorAll(sel).length === 1) return sel; } catch(e) {}
        }
      }
      const text = el.innerText?.trim().slice(0, 40);
      if (text && (el.tagName === "BUTTON" || el.tagName === "A")) return `text=${text}`;
      const siblings = Array.from(el.parentElement?.children || []).filter(c => c.tagName === el.tagName);
      const idx = siblings.indexOf(el) + 1;
      const parentSel = el.parentElement?.id
        ? `#${el.parentElement.id}`
        : el.parentElement?.tagName?.toLowerCase() || "body";
      return `${parentSel} > ${el.tagName.toLowerCase()}:nth-child(${idx})`;
    }

    const seen     = new Set();
    const elements = [];
    const vw       = window.innerWidth;
    const vh       = window.innerHeight;

    const query = [
      'button','input','select','textarea',
      '[role="button"]','[role="combobox"]','[role="listbox"]',
      '[role="option"]','[role="menuitem"]','[role="tab"]',
      '[role="checkbox"]','[role="radio"]','[role="switch"]',
      '[cmdk-item]','a[href]'
    ].join(", ");

    document.querySelectorAll(query).forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      if (rect.bottom < 0 || rect.top  > vh)     return;
      if (rect.right  < 0 || rect.left > vw)     return;
      if (window.getComputedStyle(el).visibility === "hidden") return;
      if (window.getComputedStyle(el).display    === "none")   return;

      const selector = getSelector(el);
      if (seen.has(selector)) return;
      seen.add(selector);

      const entry = {
        tag:          el.tagName.toLowerCase(),
        selector,
        text:         el.innerText?.trim().slice(0, 60) || el.value || el.placeholder || null,
        role:         el.getAttribute("role") || el.tagName.toLowerCase(),
        ariaLabel:    el.getAttribute("aria-label")    || null,
        ariaSelected: el.getAttribute("aria-selected") || null,
        ariaExpanded: el.getAttribute("aria-expanded") || null,
        ariaChecked:  el.getAttribute("aria-checked")  || null,
        ariaDisabled: el.getAttribute("aria-disabled") || null,
        value:        el.value || el.getAttribute("aria-valuenow") || null,
        disabled:     el.disabled || el.getAttribute("aria-disabled") === "true" || false,
        placeholder:  el.placeholder || null,
      };

      if (el.id) {
        const lbl = document.querySelector(`label[for="${el.id}"]`);
        if (lbl) entry.label = lbl.innerText.trim().slice(0, 50);
      }
      const parentLabel = el.closest("label");
      if (parentLabel && !entry.label) entry.label = parentLabel.innerText.trim().slice(0, 50);

      elements.push(entry);
    });

    return { url: location.href, title: document.title, elements };
  });
}

// ── Screenshot as base64 JPEG ─────────────────────────────────────────────────
export async function getScreenshot(page) {
  const buffer = await page.screenshot({ type: "jpeg", quality: 55, fullPage: false });
  return buffer.toString("base64");
}

// ── Parallel snapshot ─────────────────────────────────────────────────────────
export async function getPageSnapshot(page) {
  const [pageContext, screenshot] = await Promise.all([
    getPageContext(page),
    getScreenshot(page).catch(() => null),
  ]);
  return { pageContext, screenshot };
}

// ── Orphaned Chromium cleanup ─────────────────────────────────────────────────
// On process exit (crash, SIGINT, SIGTERM), close all active browser sessions
// to prevent zombie Chromium processes.

async function cleanupAllSessions() {
  const entries = [...sessions.entries()];
  if (entries.length === 0) return;
  console.log(`[browser] Cleaning up ${entries.length} browser session(s)…`);
  await Promise.allSettled(
    entries.map(([id, s]) => {
      sessions.delete(id);
      return s.browser.close().catch(() => {});
    })
  );
}

// Graceful shutdown signals
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await cleanupAllSessions();
    process.exit(0);
  });
}

// beforeExit fires when the event loop empties (not on signals)
process.on('beforeExit', async () => {
  await cleanupAllSessions();
});

// Last resort — uncaught exceptions / unhandled rejections
process.on('uncaughtException', async (err) => {
  console.error('[browser] Uncaught exception — cleaning up browsers:', err.message);
  await cleanupAllSessions();
  process.exit(1);
});

process.on('unhandledRejection', async (reason) => {
  console.error('[browser] Unhandled rejection — cleaning up browsers:', reason);
  await cleanupAllSessions();
  process.exit(1);
});