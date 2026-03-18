// actions.js — 3-tier fallback for every action (Fix 3)

async function robustClick(page, selector) {
  // Tier 1: normal Playwright click
  try {
    await page.click(selector, { timeout: 5000 });
    return;
  } catch {}

  // Tier 2: force click — bypasses pointer-events, overlays, animations
  try {
    await page.click(selector, { force: true, timeout: 3000 });
    return;
  } catch {}

  // Tier 3: JavaScript dispatch — works on literally any element
  await page.evaluate((sel) => {
    let el = null;
    // try CSS selector first
    try { el = document.querySelector(sel); } catch {}
    // try text= selector manually
    if (!el && sel.startsWith("text=")) {
      const txt = sel.slice(5).trim();
      el = [...document.querySelectorAll("button, a, [role='button'], [role='option'], [cmdk-item]")]
        .find(e => e.innerText?.trim() === txt);
    }
    if (!el) throw new Error(`Element not found: ${sel}`);
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("mouseup",   { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("click",     { bubbles: true, cancelable: true }));
    el.focus?.();
  }, selector);
}

async function robustFill(page, selector, value) {
  // Tier 1: standard fill
  try {
    await page.fill(selector, value, { timeout: 5000 });
    return;
  } catch {}

  // Tier 2: click then type (works on custom inputs)
  try {
    await page.click(selector, { force: true, timeout: 3000 });
    await page.keyboard.selectAll?.() || await page.keyboard.press("Control+a");
    await page.keyboard.type(value, { delay: 30 });
    return;
  } catch {}

  // Tier 3: set value via JS + fire events (works on React/Vue controlled inputs)
  await page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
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
        await page.selectOption(action.selector, action.value, { timeout: 3000 });
      } catch {
        // custom select: click trigger, wait, click matching option
        await robustClick(page, action.selector);
        await page.waitForTimeout(300);
        await page.evaluate((val) => {
          const opt = [...document.querySelectorAll("[role='option'], [cmdk-item], li")]
            .find(el => el.innerText?.trim() === val);
          if (opt) {
            opt.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          }
        }, action.value);
      }
      break;

    case "pressKey":
      await page.keyboard.press(action.key);
      break;

    case "hover":
      await page.hover(action.selector);
      break;

    case "scroll":
      await page.evaluate(({ sel, x, y }) => {
        const el = sel ? document.querySelector(sel) : window;
        el?.scrollBy({ left: x || 0, top: y || 0, behavior: "smooth" });
      }, { sel: action.selector, x: action.x, y: action.y });
      break;
  }
}