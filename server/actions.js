// actions.js — 3-tier fallback for every action
// Updated: uses Playwright's native getByText/getByRole for text= selectors
// instead of custom page.evaluate which fails on partial/case matches.

const DEFAULT_TIMEOUTS = {
  navigation: 15000,
  action: 5000,
  fallback: 3000,
  networkIdle: 5000,
};

function resolveLocator(page, selector) {
  if (selector.startsWith('text=')) {
    const text = selector.slice(5).trim();
    return page.getByText(text, { exact: false }).first();
  }
  if (selector.startsWith('button:has-text(')) {
    const match = selector.match(/button:has-text\(['"](.+?)['"]\)/);
    if (match) {
      return page.getByRole('button', { name: match[1] }).first();
    }
  }
  return page.locator(selector).first();
}

async function robustClick(page, selector, timeouts) {
  const t = { ...DEFAULT_TIMEOUTS, ...timeouts };
  const loc = resolveLocator(page, selector);

  try {
    await loc.click({ timeout: t.action });
    return;
  } catch {}

  try {
    await loc.click({ force: true, timeout: t.fallback });
    return;
  } catch {}

  if (selector.startsWith('text=')) {
    const text = selector.slice(5).trim();
    try {
      await page.getByRole('button', { name: text }).first().click({ timeout: t.fallback });
      return;
    } catch {}

    try {
      await page.getByRole('link', { name: text }).first().click({ timeout: t.fallback });
      return;
    } catch {}
  }

  await page.evaluate((sel) => {
    let el = null;

    try { el = document.querySelector(sel); } catch {}

    if (!el && sel.startsWith("text=")) {
      const txt = sel.slice(5).trim().toLowerCase();
      el = [...document.querySelectorAll("button, a, [role='button'], [role='option'], [cmdk-item], span, div")]
        .find(e => e.innerText?.trim().toLowerCase().includes(txt));
    }
    if (!el) throw new Error(`Element not found: ${sel}`);
    el.scrollIntoView({ block: 'center' });
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("mouseup",   { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("click",     { bubbles: true, cancelable: true }));
    el.focus?.();
  }, selector);
}

async function robustFill(page, selector, value, timeouts) {
  const t = { ...DEFAULT_TIMEOUTS, ...timeouts };
  const loc = resolveLocator(page, selector);

  if (selector.startsWith('text=')) {
    const text = selector.slice(5).trim();
    try {
      await page.getByLabel(text, { exact: false }).first().fill(value, { timeout: t.action });
      return;
    } catch {}
    try {
      await page.getByPlaceholder(text, { exact: false }).first().fill(value, { timeout: t.fallback });
      return;
    } catch {}
    try {
      await page.getByRole('textbox', { name: text }).first().fill(value, { timeout: t.fallback });
      return;
    } catch {}
  }

  try {
    await loc.fill(value, { timeout: t.action });
    return;
  } catch {}

  try {
    await loc.click({ force: true, timeout: t.fallback });
    await page.keyboard.press("Control+a");
    await page.keyboard.type(value, { delay: 30 });
    return;
  } catch {}

  await page.evaluate(({ sel, val }) => {
    let el = null;
    try { el = document.querySelector(sel); } catch {}

    if (!el && sel.startsWith("text=")) {
      const txt = sel.slice(5).trim().toLowerCase();
      el = [...document.querySelectorAll("input, textarea, select")]
        .find(e => {
          const placeholder = (e.placeholder || '').toLowerCase();
          const ariaLabel = (e.getAttribute('aria-label') || '').toLowerCase();
          const name = (e.name || '').toLowerCase();
          return placeholder.includes(txt) || ariaLabel.includes(txt) || name.includes(txt);
        });
    }
    if (!el) throw new Error(`Input not found: ${sel}`);
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
                                || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    nativeInputValueSetter?.call(el, val);
    el.dispatchEvent(new Event("input",  { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, { sel: selector, val: value });
}

export async function executeAction(page, action, timeouts = {}) {
  const t = { ...DEFAULT_TIMEOUTS, ...timeouts };

  switch (action.action) {

    case "click":
      await robustClick(page, action.selector, t);
      break;

    case "fill":
      await robustFill(page, action.selector, action.value, t);
      break;

    case "navigate":
      await page.goto(action.url, { waitUntil: "domcontentloaded", timeout: t.navigation });
      break;

    case "wait":
      await page.waitForTimeout(action.ms || 500);
      break;

    case "select":
      try {
        const selLoc = resolveLocator(page, action.selector);
        await selLoc.selectOption(action.value, { timeout: t.fallback });
      } catch {
        await robustClick(page, action.selector, t);
        await page.waitForTimeout(300);

        try {
          await page.getByRole('option', { name: action.value }).first().click({ timeout: t.fallback });
        } catch {
          await page.evaluate((val) => {
            const opt = [...document.querySelectorAll("[role='option'], [cmdk-item], li")]
              .find(el => el.innerText?.trim() === val);
            if (opt) {
              opt.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            }
          }, action.value);
        }
      }
      break;

    case "pressKey":
      await page.keyboard.press(action.key);
      break;

    case "hover":
      try {
        const hoverLoc = resolveLocator(page, action.selector);
        await hoverLoc.hover({ timeout: t.action });
      } catch {
        await page.hover(action.selector);
      }
      break;

    case "scroll":
      await page.evaluate(({ sel, x, y }) => {
        const el = sel ? document.querySelector(sel) : window;
        el?.scrollBy({ left: x || 0, top: y || 0, behavior: "smooth" });
      }, { sel: action.selector, x: action.x, y: action.y });
      break;
  }
}