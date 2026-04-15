// selectorExpert.js — Maps source-level knowledge to live DOM selectors
//
// Input:  appMap (from codeAnalyst) + live DOM snapshot (from browser.js)
// Output: verified selector dictionary — only selectors confirmed in live DOM
//
// Pipeline:
//   1. extractCandidates()    — pull all selectors from the appMap
//   2. verifyAgainstDOM()     — check each candidate exists in live DOM elements
//   3. buildResolutionPrompt()— ask AI to resolve unmatched candidates
//   4. callAI()               — AI maps unmatched labels to DOM elements
//   5. mergeAndReturn()       — combine verified + AI-resolved into final dict

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — Extract selector candidates from the appMap
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Walks the appMap and produces a flat list of { label, selector, source }
 * entries that need to be verified against the live DOM.
 */
function extractCandidates(appMap) {
  const candidates = [];

  if (!appMap?.components) return candidates;

  for (const comp of appMap.components) {
    // Fields (inputs, textareas, selects)
    if (comp.fields?.length) {
      for (const field of comp.fields) {
        candidates.push({
          label: field.label,
          selector: field.selector || null,
          type: field.type || 'input',
          source: `${comp.name || comp.file} → field`,
        });
      }
    }

    // Actions (buttons, links)
    if (comp.actions?.length) {
      for (const action of comp.actions) {
        candidates.push({
          label: action.label,
          selector: action.selector || null,
          type: 'action',
          source: `${comp.name || comp.file} → action`,
        });
      }
    }
  }

  return candidates;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 2 — Verify candidates against the live DOM snapshot
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Checks each candidate selector against the live DOM elements array.
 * Returns { verified, unmatched } arrays.
 *
 * A candidate is "verified" if its selector appears in the DOM snapshot's
 * elements (exact match on the selector string), or if a text= selector
 * matches an element's text content.
 */
function verifyAgainstDOM(candidates, domSnapshot) {
  const domElements = domSnapshot?.elements || [];
  const domSelectors = new Set(domElements.map(el => el.selector));

  // Build a text lookup: lowercase trimmed text → element
  const textLookup = new Map();
  for (const el of domElements) {
    if (el.text) {
      textLookup.set(el.text.toLowerCase().trim(), el);
    }
    if (el.ariaLabel) {
      textLookup.set(el.ariaLabel.toLowerCase().trim(), el);
    }
    if (el.label) {
      textLookup.set(el.label.toLowerCase().trim(), el);
    }
    if (el.placeholder) {
      textLookup.set(el.placeholder.toLowerCase().trim(), el);
    }
  }

  const verified = [];
  const unmatched = [];

  for (const candidate of candidates) {
    let matched = false;

    // Direct selector match
    if (candidate.selector && domSelectors.has(candidate.selector)) {
      verified.push({
        label: candidate.label,
        selector: candidate.selector,
        confidence: 'exact',
        source: candidate.source,
      });
      matched = true;
    }

    // text= selector match
    if (!matched && candidate.selector?.startsWith('text=')) {
      const searchText = candidate.selector.slice(5).trim().toLowerCase();
      const found = textLookup.get(searchText);
      if (found) {
        verified.push({
          label: candidate.label,
          selector: found.selector, // use the DOM's actual selector (more reliable)
          confidence: 'text-match',
          source: candidate.source,
        });
        matched = true;
      }
    }

    // Label-based fuzzy match (no selector from source, but label matches DOM text)
    if (!matched && candidate.label) {
      const searchLabel = candidate.label.toLowerCase().trim();
      const found = textLookup.get(searchLabel);
      if (found) {
        verified.push({
          label: candidate.label,
          selector: found.selector,
          confidence: 'label-match',
          source: candidate.source,
        });
        matched = true;
      }
    }

    if (!matched) {
      unmatched.push(candidate);
    }
  }

  return { verified, unmatched };
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 3 — Build AI resolution prompt for unmatched candidates
// ─────────────────────────────────────────────────────────────────────────────

function buildResolutionPrompt(unmatched, domSnapshot, appMap) {
  const domElements = domSnapshot?.elements || [];

  // Serialize DOM elements concisely
  const domBlock = domElements.map(el => {
    const parts = [`<${el.tag}>`];
    parts.push(`sel="${el.selector}"`);
    if (el.text) parts.push(`text="${el.text}"`);
    if (el.ariaLabel) parts.push(`aria="${el.ariaLabel}"`);
    if (el.placeholder) parts.push(`ph="${el.placeholder}"`);
    if (el.label) parts.push(`label="${el.label}"`);
    if (el.role && el.role !== el.tag) parts.push(`role="${el.role}"`);
    if (el.value) parts.push(`val="${el.value}"`);
    return parts.join(' ');
  }).join('\n');

  // Serialize unmatched candidates
  const unmatchedBlock = unmatched.map(c => {
    const parts = [`- "${c.label}"`];
    if (c.selector) parts.push(`(source selector: ${c.selector})`);
    parts.push(`[${c.type}]`);
    parts.push(`from: ${c.source}`);
    return parts.join(' ');
  }).join('\n');

  // Include custom patterns from appMap if available
  const patternsBlock = appMap?.customPatterns?.length
    ? `\nCustom UI patterns to be aware of:\n${appMap.customPatterns.map(p => `  • ${p}`).join('\n')}`
    : '';

  return `You are a DOM selector expert for browser test automation.

Below are UI elements that were found in the source code but could NOT be automatically matched to the live DOM. Your job is to find the correct live DOM selector for each one.

=== UNMATCHED ELEMENTS ===
${unmatchedBlock}

=== LIVE DOM ELEMENTS (currently visible) ===
${domBlock}
${patternsBlock}

Rules:
1. ONLY use selectors that appear exactly in the LIVE DOM ELEMENTS list above.
2. If an element truly does not exist on the current page (e.g. it's on a different route), mark it as "not_on_page".
3. Never invent selectors. Never guess. Only match to what you can see.
4. Prefer specific selectors: #id > [data-testid] > [aria-label] > [name] > text= > class
5. For buttons, you may use a text= selector if the button text uniquely matches.

Return a JSON array of objects:
[
  { "label": "Save button", "selector": "#save-btn", "confidence": "high" },
  { "label": "Price field", "selector": "input[name=\\"price\\"]", "confidence": "medium" },
  { "label": "Dashboard link", "selector": "not_on_page", "confidence": "n/a" }
]

confidence must be one of: "high", "medium", "low", "not_on_page"
Return ONLY the JSON array. No markdown, no explanation.`;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 4 — AI call
// ─────────────────────────────────────────────────────────────────────────────

async function callAI(prompt, config) {
  const providerId = config.api?.provider || 'gemini';
  let adapter;
  try {
    adapter = (await import(`../api/${providerId}.js`)).default;
  } catch {
    throw new Error(`API provider '${providerId}' not found. Check settings.`);
  }

  const messages = [{ role: 'user', content: prompt }];
  const system = 'You are a DOM selector matching expert. Return only valid JSON. No markdown, no explanation.';

  return await adapter.ask(messages, system, null, config);
}

function parseAIResponse(raw) {
  let clean = raw.trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  const match = clean.match(/\[[\s\S]*\]/);
  if (match) clean = match[0];
  return JSON.parse(clean);
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 5 — Merge verified + AI-resolved into final dictionary
// ─────────────────────────────────────────────────────────────────────────────

function mergeAndReturn(verified, aiResolved, pageUrl) {
  const selectors = {};
  const unresolved = [];

  // Add all deterministically verified selectors
  for (const v of verified) {
    selectors[v.label] = v.selector;
  }

  // Add AI-resolved selectors (skip not_on_page and low confidence)
  if (aiResolved?.length) {
    for (const r of aiResolved) {
      if (r.selector === 'not_on_page') {
        // Track but don't include — element exists in source but not this page
        continue;
      }
      if (r.confidence === 'low') {
        unresolved.push(`${r.label} (low confidence: ${r.selector})`);
        continue;
      }
      // high or medium confidence → include
      selectors[r.label] = r.selector;
    }
  }

  return {
    selectors,
    unresolved,
    pageUrl: pageUrl || '',
    stats: {
      total: Object.keys(selectors).length,
      verified: verified.length,
      aiResolved: (aiResolved || []).filter(r => r.selector !== 'not_on_page' && r.confidence !== 'low').length,
      unresolvedCount: unresolved.length,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object} input
 * @param {object} input.appMap       — from codeAnalyst
 * @param {object} input.domSnapshot  — from getPageContext(page)
 * @param {string} [input.screenshot] — optional base64 screenshot
 * @param {object} config             — settings object (api provider, keys, etc.)
 * @param {function} onLog            — (string) => void
 * @returns {Promise<{ selectors: object, unresolved: string[], pageUrl: string, stats: object }>}
 */
export async function runSelectorExpert(input, config, onLog) {
  const { appMap, domSnapshot } = input;

  if (!appMap) {
    onLog('⚠ Selector Expert: no appMap provided — skipping');
    return { selectors: {}, unresolved: [], pageUrl: '', stats: { total: 0, verified: 0, aiResolved: 0, unresolvedCount: 0 } };
  }

  if (!domSnapshot?.elements?.length) {
    onLog('⚠ Selector Expert: no DOM snapshot provided — skipping');
    return { selectors: {}, unresolved: [], pageUrl: domSnapshot?.url || '', stats: { total: 0, verified: 0, aiResolved: 0, unresolvedCount: 0 } };
  }

  onLog(`◈ Selector Expert: starting — ${domSnapshot.elements.length} DOM elements on ${domSnapshot.url}`);

  // Stage 1 — Extract candidates from appMap
  const candidates = extractCandidates(appMap);
  onLog(`◈ Selector Expert: ${candidates.length} selector candidates from source`);

  if (candidates.length === 0) {
    onLog('⚠ Selector Expert: no candidates found in appMap');
    return { selectors: {}, unresolved: [], pageUrl: domSnapshot.url, stats: { total: 0, verified: 0, aiResolved: 0, unresolvedCount: 0 } };
  }

  // Stage 2 — Verify against live DOM
  const { verified, unmatched } = verifyAgainstDOM(candidates, domSnapshot);
  onLog(`◈ Selector Expert: ${verified.length} verified, ${unmatched.length} unmatched`);

  // Stage 3+4 — AI resolves unmatched (only if there are any)
  let aiResolved = [];
  if (unmatched.length > 0) {
    onLog(`◈ Selector Expert: asking AI to resolve ${unmatched.length} unmatched selectors…`);
    const prompt = buildResolutionPrompt(unmatched, domSnapshot, appMap);

    try {
      const raw = await callAI(prompt, config);
      aiResolved = parseAIResponse(raw);
      const resolvedCount = aiResolved.filter(r => r.selector !== 'not_on_page').length;
      onLog(`◈ Selector Expert: AI resolved ${resolvedCount}/${unmatched.length}`);
    } catch (err) {
      onLog(`⚠ Selector Expert: AI resolution failed — ${err.message}`);
      // Continue with just the verified selectors
    }
  }

  // Stage 5 — Merge
  const result = mergeAndReturn(verified, aiResolved, domSnapshot.url);

  onLog(`✅ Selector Expert: ${result.stats.total} selectors ready (${result.stats.verified} verified + ${result.stats.aiResolved} AI-resolved)`);
  if (result.unresolved.length > 0) {
    onLog(`⚠ Selector Expert: ${result.unresolved.length} unresolved: ${result.unresolved.join(', ')}`);
  }

  return result;
}
