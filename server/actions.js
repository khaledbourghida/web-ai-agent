// actions.js — 3-tier fallback for every action
// Updated: uses Playwright's native getByText/getByRole for text= selectors
// instead of custom page.evaluate which fails on partial/case matches.

/**
 * Resolves a selector to a Playwright locator.
 * If the selector starts with "text=", uses Playwright's native getByText
 * which supports partial matching and is much more resilient.
 */
function resolveLocator(page, selector) {
  if (selector.startsWith('text=')) {
    const text = selector.slice(5).trim();
    // Try getByRole('button') first for button-like text targets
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

async function robustClick(page, selector) {
  const loc = resolveLocator(page, selector);

  // Tier 1: Playwright native click on locator
  try {
    await loc.click({ timeout: 5000 });
    return;
  } catch {}

  // Tier 2: force click — bypasses pointer-events, overlays, animations
  try {
    await loc.click({ force: true, timeout: 3000 });
    return;
  } catch {}

  // Tier 3: try getByRole for buttons if text-based selector
  if (selector.startsWith('text=')) {
    const text = selector.slice(5).trim();
    try {
      await page.getByRole('button', { name: text }).first().click({ timeout: 3000 });
      return;
    } catch {}
    // Try as a link
    try {
      await page.getByRole('link', { name: text }).first().click({ timeout: 3000 });
      return;
    } catch {}
  }

  // Tier 4: JavaScript dispatch — last resort
  await page.evaluate((sel) => {
    let el = null;
    // try CSS selector first
    try { el = document.querySelector(sel); } catch {}
    // try text= selector manually — partial, case-insensitive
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

async function robustFill(page, selector, value) {
  const loc = resolveLocator(page, selector);

  // Tier 1: for text= selectors, try label/placeholder FIRST (form fields!)
  if (selector.startsWith('text=')) {
    const text = selector.slice(5).trim();
    try {
      await page.getByLabel(text, { exact: false }).first().fill(value, { timeout: 5000 });
      return;
    } catch {}
    try {
      await page.getByPlaceholder(text, { exact: false }).first().fill(value, { timeout: 3000 });
      return;
    } catch {}
    try {
      await page.getByRole('textbox', { name: text }).first().fill(value, { timeout: 3000 });
      return;
    } catch {}
  }

  // Tier 2: standard fill on locator (works for CSS/id selectors)
  try {
    await loc.fill(value, { timeout: 5000 });
    return;
  } catch {}

  // Tier 3: click then type (works on custom inputs)
  try {
    await loc.click({ force: true, timeout: 3000 });
    await page.keyboard.press("Control+a");
    await page.keyboard.type(value, { delay: 30 });
    return;
  } catch {}

  // Tier 4: set value via JS + fire events (works on React/Vue controlled inputs)
  await page.evaluate(({ sel, val }) => {
    let el = null;
    try { el = document.querySelector(sel); } catch {}
    // text= fallback for inputs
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

export async function executeAction(page, action) {
  switch (action.action) {

    case "click":
      await robustClick(page, action.selector);
      break;

    case "fill":
      await robustFill(page, action.selector, action.value);
      break;

    case "navigate":
      await page.goto(action.url, { waitUntil: "domcontentloaded", timeout: 15000 });
      break;

    case "wait":
      await page.waitForTimeout(action.ms || 500);
      break;

    case "select":
      // try native select first, fall back to click-the-option
      try {
        const selLoc = resolveLocator(page, action.selector);
        await selLoc.selectOption(action.value, { timeout: 3000 });
      } catch {
        // custom select: click trigger, wait, click matching option
        await robustClick(page, action.selector);
        await page.waitForTimeout(300);
        // Try clicking the option by text
        try {
          await page.getByRole('option', { name: action.value }).first().click({ timeout: 3000 });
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
        await hoverLoc.hover({ timeout: 5000 });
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