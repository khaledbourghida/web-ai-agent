// selectorExpert.js — Maps source-level knowledge to live DOM selectors
//
// Input:  appMap (from codeAnalyst) + live DOM snapshot (from browser.js)
// Output: verified selector dictionary — only selectors confirmed in live DOM
//
// Pure deterministic matching — no AI calls.
// Unmatched selectors get text= fallback for scriptWriter.

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — Extract selector candidates from the appMap
// ─────────────────────────────────────────────────────────────────────────────

function extractCandidates(appMap) {
  const candidates = [];

  if (!appMap?.components) return candidates;

  for (const comp of appMap.components) {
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

function verifyAgainstDOM(candidates, domSnapshot) {
  const domElements = domSnapshot?.elements || [];
  const domSelectors = new Set(domElements.map(el => el.selector));

  // Build text lookup: lowercase trimmed text → element
  const textLookup = new Map();
  for (const el of domElements) {
    if (el.text) textLookup.set(el.text.toLowerCase().trim(), el);
    if (el.ariaLabel) textLookup.set(el.ariaLabel.toLowerCase().trim(), el);
    if (el.label) textLookup.set(el.label.toLowerCase().trim(), el);
    if (el.placeholder) textLookup.set(el.placeholder.toLowerCase().trim(), el);
    if (el.name) textLookup.set(el.name.toLowerCase().trim(), el);
  }

  // Also build partial text lookup for fuzzy matching
  const partialLookup = [];
  for (const el of domElements) {
    const texts = [el.text, el.ariaLabel, el.label, el.placeholder, el.name]
      .filter(Boolean)
      .map(t => t.toLowerCase().trim());
    if (texts.length) partialLookup.push({ el, texts });
  }

  const verified = [];
  const unmatched = [];

  for (const candidate of candidates) {
    let matched = false;

    // 1. Direct selector match
    if (candidate.selector && domSelectors.has(candidate.selector)) {
      verified.push({ label: candidate.label, selector: candidate.selector, confidence: 'exact' });
      matched = true;
    }

    // 2. text= selector match
    if (!matched && candidate.selector?.startsWith('text=')) {
      const searchText = candidate.selector.slice(5).trim().toLowerCase();
      const found = textLookup.get(searchText);
      if (found) {
        verified.push({ label: candidate.label, selector: found.selector, confidence: 'text-match' });
        matched = true;
      }
    }

    // 3. Exact label match
    if (!matched && candidate.label) {
      const searchLabel = candidate.label.toLowerCase().trim();
      const found = textLookup.get(searchLabel);
      if (found) {
        verified.push({ label: candidate.label, selector: found.selector, confidence: 'label-match' });
        matched = true;
      }
    }

    // 4. Partial label match (e.g. "Product Name" matches "Product Name *")
    if (!matched && candidate.label) {
      const searchLabel = candidate.label.toLowerCase().trim();
      const partial = partialLookup.find(({ texts }) =>
        texts.some(t => t.includes(searchLabel) || searchLabel.includes(t))
      );
      if (partial) {
        verified.push({ label: candidate.label, selector: partial.el.selector, confidence: 'partial-match' });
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
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure deterministic selector matching — no AI calls.
 * Unmatched selectors are left for scriptWriter to use text= fallback.
 */
export async function runSelectorExpert(input, config, onLog) {
  const { appMap, domSnapshot } = input;

  if (!appMap) {
    onLog('⚠ Selector Expert: no appMap — skipping');
    return { selectors: {}, unresolved: [], pageUrl: '', stats: { total: 0, verified: 0, unresolvedCount: 0 } };
  }

  if (!domSnapshot?.elements?.length) {
    onLog('⚠ Selector Expert: no DOM snapshot — skipping');
    return { selectors: {}, unresolved: [], pageUrl: domSnapshot?.url || '', stats: { total: 0, verified: 0, unresolvedCount: 0 } };
  }

  onLog(`◈ Selector Expert: ${domSnapshot.elements.length} DOM elements on ${domSnapshot.url}`);

  // Stage 1 — Extract candidates
  const candidates = extractCandidates(appMap);
  onLog(`◈ Selector Expert: ${candidates.length} selector candidates from source`);

  if (candidates.length === 0) {
    return { selectors: {}, unresolved: [], pageUrl: domSnapshot.url, stats: { total: 0, verified: 0, unresolvedCount: 0 } };
  }

  // Stage 2 — Verify against DOM (deterministic only)
  const { verified, unmatched } = verifyAgainstDOM(candidates, domSnapshot);

  // Build selector dict from verified entries
  const selectors = {};
  for (const v of verified) {
    selectors[v.label] = v.selector;
  }

  // Unmatched → let scriptWriter use text= fallback
  const unresolved = unmatched.map(c => c.label);

  onLog(`✅ Selector Expert: ${verified.length} verified, ${unmatched.length} unmatched (will use text= fallback)`);

  return {
    selectors,
    unresolved,
    pageUrl: domSnapshot.url || '',
    stats: {
      total: verified.length,
      verified: verified.length,
      unresolvedCount: unmatched.length,
    },
  };
}
