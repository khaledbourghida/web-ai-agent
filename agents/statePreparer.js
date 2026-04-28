// statePreparer.js — Guesses what to click to open the target modal based on the prompt
import { executeAction } from '../server/actions.js';
import { askLLM } from '../server/llmClient.js';

export async function runStatePreparer(input, config, onLog) {
  const { userPrompt, domSnapshot, page } = input;

  // 1. Prepare prompt
  const elementsText = domSnapshot.elements
    .filter(el => el.tag === 'button' || el.tag === 'a' || el.role === 'button')
    .map(el => `${el.selector} | ${el.text || el.label || el.ariaLabel || ''}`)
    .join('\n');

  const prompt = `You are a web automation assistant.
The user wants to test: "${userPrompt}"
To do this, we might need to open a modal or form first (e.g., clicking an "Add Product" or "New Client" button).
Based on the current page's buttons:
${elementsText}

If a button clearly matches the goal (e.g., "Add", "Create", "New"), return its exact selector.
If no action is needed (the form is already visible), return "null".
Return ONLY the selector string or "null", nothing else.`;

  const messages = [{ role: 'user', content: prompt }];
  const system = 'You are a selector extractor. Return only the exact selector string or "null". No markdown, no quotes.';

  onLog(`◈ State Preparer: asking AI what to click to prepare state…`);
  let raw;
  try {
    raw = await askLLM(messages, system, null, config, onLog);
  } catch (err) {
    onLog(`⚠ State Preparer AI call failed: ${err.message}`);
    return null;
  }

  const selector = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!selector || selector.toLowerCase() === 'null') {
    onLog(`◈ State Preparer: no preparation needed.`);
    return null;
  }

  // 3. Click it
  onLog(`◈ State Preparer: clicking ${selector} to reveal target state`);
  try {
    // We use the same executeAction as browserExecutor
    await executeAction(page, { action: 'click', selector });
    await page.waitForTimeout(1500); // Wait for modal animation/API
    onLog(`✓ State Preparer: clicked successfully`);
    return selector;
  } catch (err) {
    onLog(`⚠ State Preparer: failed to click ${selector}: ${err.message}`);
    return null;
  }
}
