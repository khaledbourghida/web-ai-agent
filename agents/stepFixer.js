// stepFixer.js — Deterministic step repair agent
//
// When a step fails during execution, this agent:
//   1. Takes a fresh DOM snapshot of the current page state
//   2. Analyzes the failed step's target and action type
//   3. Searches the live DOM for the best matching element
//   4. Returns a corrected step with a working selector
//
// No AI calls — purely deterministic matching for speed.

import { getPageContext } from '../server/browser.js';

// ─────────────────────────────────────────────────────────────────────────────
// Text similarity scoring
// ─────────────────────────────────────────────────────────────────────────────

function normalize(str) {
  return (str || '').toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Simple word-overlap similarity score between two strings.
 * Returns 0-1 where 1 is a perfect match.
 */
function similarity(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.9;

  const wordsA = na.split(/\s+/);
  const wordsB = nb.split(/\s+/);
  const overlap = wordsA.filter(w => wordsB.some(wb => wb.includes(w) || w.includes(wb)));
  return overlap.length / Math.max(wordsA.length, wordsB.length);
}

// ─────────────────────────────────────────────────────────────────────────────
// DOM element matching strategies
// ─────────────────────────────────────────────────────────────────────────────

/**
 * For click actions: find buttons, links, or clickable elements
 * matching the target label in the live DOM.
 */
function findClickTarget(target, domElements) {
  const candidates = [];

  for (const el of domElements) {
    let score = 0;
    const text = normalize(el.text);
    const aria = normalize(el.ariaLabel);
    const tag = el.tag;

    // Text match (most important for click targets)
    const textSim = similarity(target, el.text || '');
    if (textSim > 0.5) score += textSim * 10;

    // Aria-label match
    const ariaSim = similarity(target, el.ariaLabel || '');
    if (ariaSim > 0.5) score += ariaSim * 8;

    // Boost for interactive elements
    if (['button', 'a'].includes(tag)) score += 2;
    if (el.role === 'button' || el.role === 'link') score += 2;

    // Penalty for disabled elements
    if (el.disabled) score -= 5;

    if (score > 2) {
      candidates.push({ el, score, reason: textSim > ariaSim ? 'text' : 'aria-label' });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

/**
 * For fill actions: find inputs, textareas, selects
 * matching the target label by placeholder, aria-label, name, or nearby label.
 */
function findFillTarget(target, domElements) {
  const candidates = [];
  const targetNorm = normalize(target);

  for (const el of domElements) {
    let score = 0;
    const tag = el.tag;

    // Only consider fillable elements
    if (!['input', 'textarea', 'select'].includes(tag) &&
        !['textbox', 'combobox', 'listbox', 'searchbox', 'spinbutton'].includes(el.role)) {
      continue;
    }

    // Placeholder match (very common for form fields)
    const phSim = similarity(target, el.placeholder || '');
    if (phSim > 0.4) score += phSim * 10;

    // Aria-label match
    const ariaSim = similarity(target, el.ariaLabel || '');
    if (ariaSim > 0.4) score += ariaSim * 9;

    // Name attribute match
    if (el.name) {
      const nameSim = similarity(target, el.name);
      if (nameSim > 0.4) score += nameSim * 7;
    }

    // ID match (sometimes IDs contain field names)
    if (el.id) {
      const idSim = similarity(target, el.id.replace(/[-_]/g, ' '));
      if (idSim > 0.3) score += idSim * 5;
    }

    // Text content match (for select elements that show current value)
    const textSim = similarity(target, el.text || '');
    if (textSim > 0.5) score += textSim * 6;

    // Penalty for disabled or hidden
    if (el.disabled) score -= 5;

    if (score > 2) {
      candidates.push({ el, score, reason: phSim > ariaSim ? 'placeholder' : 'aria-label' });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

/**
 * For select actions: find select/combobox elements.
 */
function findSelectTarget(target, domElements) {
  // Same as fill but prefer select-like elements
  const candidates = [];

  for (const el of domElements) {
    let score = 0;

    if (!['select'].includes(el.tag) &&
        !['combobox', 'listbox'].includes(el.role)) {
      // Also consider buttons that trigger dropdowns
      if (el.ariaExpanded !== null) {
        score += 2; // expandable = likely a dropdown trigger
      } else {
        continue;
      }
    }

    const ariaSim = similarity(target, el.ariaLabel || '');
    if (ariaSim > 0.3) score += ariaSim * 9;

    const textSim = similarity(target, el.text || '');
    if (textSim > 0.3) score += textSim * 7;

    const phSim = similarity(target, el.placeholder || '');
    if (phSim > 0.3) score += phSim * 8;

    if (el.disabled) score -= 5;

    if (score > 1) {
      candidates.push({ el, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Attempts to fix a failed step by analyzing the current DOM.
 *
 * @param {object}   input
 * @param {object}   input.failedStep   — the step that failed { action, target, value, ... }
 * @param {string}   input.error        — error message from the failure
 * @param {object}   input.scenario     — the full scenario for context
 * @param {object}   input.page         — Playwright page object
 * @param {function} onLog              — (string) => void
 * @returns {Promise<{ correctedStep: object|null, explanation: string, shouldSkip: boolean }>}
 */
export async function runStepFixer(input, onLog) {
  const { failedStep, error, page } = input;

  onLog(`◈ Step Fixer: analyzing failure → "${failedStep.action}" on "${failedStep.target}"`);
  onLog(`   Error: ${error.slice(0, 120)}`);

  // Stage 1 — Take fresh DOM snapshot
  let domSnapshot;
  try {
    domSnapshot = await getPageContext(page);
  } catch (err) {
    onLog(`⚠ Step Fixer: could not capture DOM — ${err.message}`);
    return { correctedStep: null, explanation: 'DOM capture failed', shouldSkip: true };
  }

  const elements = domSnapshot?.elements || [];
  onLog(`◈ Step Fixer: ${elements.length} elements visible on ${page.url()}`);

  if (elements.length === 0) {
    return { correctedStep: null, explanation: 'No elements on page', shouldSkip: true };
  }

  // Stage 2 — Find matching element based on action type
  let match = null;

  switch (failedStep.action) {
    case 'click':
      match = findClickTarget(failedStep.target, elements);
      break;
    case 'fill':
    case 'clear':
      match = findFillTarget(failedStep.target, elements);
      break;
    case 'select':
      match = findSelectTarget(failedStep.target, elements);
      break;
    default:
      onLog(`⚠ Step Fixer: cannot fix action type "${failedStep.action}"`);
      return { correctedStep: null, explanation: `Unknown action: ${failedStep.action}`, shouldSkip: true };
  }

  // Stage 3 — Build corrected step
  if (!match) {
    // Log what IS visible to help debug
    const visibleButtons = elements
      .filter(e => ['button', 'a'].includes(e.tag) || e.role === 'button')
      .map(e => `"${e.text || e.ariaLabel || e.selector}"`)
      .slice(0, 8);
    const visibleInputs = elements
      .filter(e => ['input', 'textarea', 'select'].includes(e.tag))
      .map(e => `"${e.placeholder || e.ariaLabel || e.name || e.selector}"`)
      .slice(0, 8);

    onLog(`⚠ Step Fixer: no match found for "${failedStep.target}"`);
    if (visibleButtons.length) onLog(`   Visible buttons: ${visibleButtons.join(', ')}`);
    if (visibleInputs.length) onLog(`   Visible inputs: ${visibleInputs.join(', ')}`);

    return { correctedStep: null, explanation: 'No matching element in current DOM', shouldSkip: false };
  }

  const correctedStep = {
    ...failedStep,
    selector: match.el.selector,
    _originalTarget: failedStep.target,
    _fixedBy: 'stepFixer',
    _matchReason: match.reason,
    _matchScore: match.score.toFixed(1),
  };

  onLog(`✓ Step Fixer: found match → "${match.el.text || match.el.ariaLabel || match.el.selector}" (${match.reason}, score: ${match.score.toFixed(1)})`);

  return {
    correctedStep,
    explanation: `Matched "${failedStep.target}" to "${match.el.selector}" via ${match.reason}`,
    shouldSkip: false,
  };
}
