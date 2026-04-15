// scriptWriter.js — Generates Playwright test scripts from scenarios + selectors
//
// Input:  selector dictionary (from selectorExpert) + scenarios (from scenarioWriter)
// Output: complete Playwright .spec.ts file contents, ready to execute
//
// Pipeline:
//   1. mapSelectorsToSteps()   — replace human labels in steps with verified selectors
//   2. buildScriptPrompt()     — craft AI prompt with mapped steps + Playwright API ref
//   3. callAI()                — AI writes complete Playwright test code
//   4. parseAndValidate()      — extract code blocks, validate syntax patterns
//   5. assembleOutput()        — structure final output for browserExecutor

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — Map selectors into scenario steps
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Walks each scenario's steps and resolves the human-readable "target"
 * field into a verified selector from the selector dictionary.
 * Steps where no selector is found get flagged for AI to handle.
 */
function mapSelectorsToSteps(scenarios, selectorDict) {
  return scenarios.map(scenario => {
    const mappedSteps = scenario.steps.map(step => {
      // Actions that don't need a selector
      if (['navigate', 'wait'].includes(step.action)) {
        return { ...step, resolvedSelector: null, selectorSource: 'n/a' };
      }

      const target = step.target;

      // Direct match in selector dictionary (exact label)
      if (selectorDict[target]) {
        return {
          ...step,
          resolvedSelector: selectorDict[target],
          selectorSource: 'verified',
        };
      }

      // Case-insensitive match
      const lowerTarget = target.toLowerCase().trim();
      const match = Object.entries(selectorDict).find(
        ([label]) => label.toLowerCase().trim() === lowerTarget
      );
      if (match) {
        return {
          ...step,
          resolvedSelector: match[1],
          selectorSource: 'verified',
        };
      }

      // Partial match (target contains or is contained by a dict key)
      const partial = Object.entries(selectorDict).find(([label]) => {
        const l = label.toLowerCase().trim();
        return l.includes(lowerTarget) || lowerTarget.includes(l);
      });
      if (partial) {
        return {
          ...step,
          resolvedSelector: partial[1],
          selectorSource: 'partial-match',
        };
      }

      // No match — leave for AI to use text= or best guess from context
      return {
        ...step,
        resolvedSelector: null,
        selectorSource: 'unresolved',
      };
    });

    return { ...scenario, steps: mappedSteps };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 2 — Build prompt for AI script generation
// ─────────────────────────────────────────────────────────────────────────────

function buildScriptPrompt(mappedScenarios, selectorDict, testSuite) {
  // Format selector dictionary for reference
  const selectorBlock = Object.entries(selectorDict)
    .map(([label, sel]) => `  "${label}": "${sel}"`)
    .join('\n');

  // Format scenarios with their mapped steps
  const scenarioBlocks = mappedScenarios.map(sc => {
    const stepsBlock = sc.steps.map(step => {
      const parts = [`    Step ${step.stepNumber}: ${step.action}`];
      if (step.resolvedSelector) {
        parts.push(`target="${step.resolvedSelector}" (${step.selectorSource})`);
      } else if (step.target) {
        parts.push(`target="${step.target}" (UNRESOLVED — use text= or best match)`);
      }
      if (step.value) parts.push(`value="${step.value}"`);
      if (step.expected) parts.push(`expect: ${step.expected}`);
      return parts.join(' | ');
    }).join('\n');

    return `  [${sc.id}] ${sc.name} (${sc.category}, ${sc.priority})
    Preconditions: ${(sc.preconditions || []).join(', ') || 'none'}
${stepsBlock}
    Expected outcome: ${sc.expectedOutcome || ''}`;
  }).join('\n\n');

  const baseUrl = testSuite?.targetUrl || '/';

  return `You are a Playwright test automation expert.

Write complete, production-ready Playwright test scripts (.spec.ts format) for the scenarios below. Use ONLY the verified selectors provided. For unresolved selectors, use text= selectors based on the target label.

=== VERIFIED SELECTOR DICTIONARY ===
{
${selectorBlock || '  (empty — use text= selectors based on step targets)'}
}

=== TEST SUITE ===
Name: ${testSuite?.name || 'Test Suite'}
Description: ${testSuite?.description || ''}
Base URL: ${baseUrl}

=== SCENARIOS ===
${scenarioBlocks}

=== PLAYWRIGHT RULES ===
1. Use \`import { test, expect } from '@playwright/test';\`
2. Use \`test.describe\` to group related tests
3. Each scenario becomes one \`test()\` block
4. Use \`page.goto()\` for navigation
5. Use \`page.click()\` or \`page.locator().click()\` for clicks
6. Use \`page.fill()\` or \`page.locator().fill()\` for typing
7. Use \`page.selectOption()\` for dropdowns
8. Use \`expect(page.locator()).toBeVisible()\` for assertions
9. Use \`expect(page.locator()).toHaveText()\` for text assertions
10. Add \`await page.waitForTimeout(300)\` after actions that trigger animations
11. For text= selectors, use \`page.getByText('...')\` or \`page.locator('text=...')\`
12. For role-based selectors, use \`page.getByRole()\` when appropriate
13. Add meaningful test names that describe the scenario
14. Handle preconditions in \`test.beforeEach\` if shared across tests
15. NEVER hardcode selectors that aren't in the verified dictionary — use text= or getByText
16. Add brief comments explaining non-obvious steps

=== OUTPUT FORMAT ===
Return a JSON object:
{
  "scripts": [
    {
      "filename": "product-creation.spec.ts",
      "description": "Tests for the product creation workflow",
      "code": "import { test, expect } from '@playwright/test';\\n\\ntest.describe('Product Creation', () => { ... });"
    }
  ]
}

Group related scenarios (same component/feature) into the SAME .spec.ts file.
Return ONLY the JSON object. No markdown fences, no explanation.`;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 3 — AI call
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
  const system = 'You are a Playwright test automation expert. Return only valid JSON. No markdown, no explanation.';

  return await adapter.ask(messages, system, null, config);
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 4 — Parse and validate AI response
// ─────────────────────────────────────────────────────────────────────────────

function parseScripts(raw) {
  let clean = raw.trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  const match = clean.match(/\{[\s\S]*\}/);
  if (match) clean = match[0];
  return JSON.parse(clean);
}

function validateScripts(parsed) {
  if (!parsed?.scripts || !Array.isArray(parsed.scripts)) {
    throw new Error('AI response missing "scripts" array');
  }

  const scripts = [];

  for (const script of parsed.scripts) {
    if (!script.code || !script.filename) continue;

    // Basic validation: ensure the code contains expected Playwright imports
    const code = script.code;
    const hasImport = code.includes('@playwright/test') || code.includes('playwright');
    const hasTest = code.includes('test(') || code.includes('test.describe');

    scripts.push({
      filename: script.filename.endsWith('.spec.ts')
        ? script.filename
        : `${script.filename.replace(/\.\w+$/, '')}.spec.ts`,
      description: script.description || '',
      code: code,
      valid: hasImport && hasTest,
      warnings: [
        !hasImport ? 'Missing Playwright import statement' : null,
        !hasTest ? 'Missing test() or test.describe() block' : null,
      ].filter(Boolean),
    });
  }

  return scripts;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 5 — Assemble output
// ─────────────────────────────────────────────────────────────────────────────

function assembleOutput(scripts, mappedScenarios) {
  const totalTests = scripts.reduce((sum, s) => {
    const testMatches = s.code.match(/test\(/g);
    return sum + (testMatches?.length || 0);
  }, 0);

  const unresolvedSteps = mappedScenarios
    .flatMap(sc => sc.steps)
    .filter(s => s.selectorSource === 'unresolved');

  return {
    scripts,
    stats: {
      fileCount: scripts.length,
      totalTests,
      validFiles: scripts.filter(s => s.valid).length,
      invalidFiles: scripts.filter(s => !s.valid).length,
      unresolvedSelectors: unresolvedSteps.length,
    },
    unresolvedTargets: [...new Set(unresolvedSteps.map(s => s.target))],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object}   input
 * @param {object}   input.selectorDict — from selectorExpert: { 'label': 'selector', ... }
 * @param {object}   input.testSuite    — from scenarioWriter: { name, description, targetUrl }
 * @param {array}    input.scenarios    — from scenarioWriter: array of scenario objects
 * @param {object}   config             — settings object (api provider, keys, etc.)
 * @param {function} onLog              — (string) => void
 * @returns {Promise<{ scripts: array, stats: object, unresolvedTargets: string[] }>}
 */
export async function runScriptWriter(input, config, onLog) {
  const { selectorDict = {}, scenarios = [], testSuite = {} } = input;

  if (scenarios.length === 0) {
    onLog('⚠ Script Writer: no scenarios provided — skipping');
    return { scripts: [], stats: { fileCount: 0, totalTests: 0, validFiles: 0, invalidFiles: 0, unresolvedSelectors: 0 }, unresolvedTargets: [] };
  }

  onLog(`◈ Script Writer: ${scenarios.length} scenarios, ${Object.keys(selectorDict).length} verified selectors`);

  // Stage 1 — Map selectors to steps
  const mappedScenarios = mapSelectorsToSteps(scenarios, selectorDict);

  const resolvedCount = mappedScenarios
    .flatMap(s => s.steps)
    .filter(s => s.selectorSource === 'verified' || s.selectorSource === 'partial-match').length;
  const unresolvedCount = mappedScenarios
    .flatMap(s => s.steps)
    .filter(s => s.selectorSource === 'unresolved').length;

  onLog(`◈ Script Writer: ${resolvedCount} steps resolved, ${unresolvedCount} need text= fallback`);

  // Stage 2+3 — Build prompt and call AI
  onLog('◈ Script Writer: generating Playwright scripts…');
  const prompt = buildScriptPrompt(mappedScenarios, selectorDict, testSuite);

  let raw;
  try {
    raw = await callAI(prompt, config);
  } catch (err) {
    throw new Error(`Script Writer AI call failed: ${err.message}`);
  }

  // Stage 4 — Parse and validate
  let scripts;
  try {
    const parsed = parseScripts(raw);
    scripts = validateScripts(parsed);
  } catch (err) {
    onLog(`⚠ Script Writer: could not parse AI response — ${err.message}`);
    onLog(`   Raw: ${raw.slice(0, 200)}`);
    return { scripts: [], stats: { fileCount: 0, totalTests: 0, validFiles: 0, invalidFiles: 0, unresolvedSelectors: 0 }, unresolvedTargets: [] };
  }

  // Stage 5 — Assemble
  const output = assembleOutput(scripts, mappedScenarios);

  onLog(`✅ Script Writer: ${output.stats.fileCount} files, ${output.stats.totalTests} tests generated`);
  for (const s of scripts) {
    const status = s.valid ? '✓' : '⚠';
    onLog(`   ${status} ${s.filename} — ${s.description}`);
    if (s.warnings.length) {
      s.warnings.forEach(w => onLog(`     ⚠ ${w}`));
    }
  }

  if (output.unresolvedTargets.length > 0) {
    onLog(`   ⚠ ${output.unresolvedTargets.length} targets used text= fallback: ${output.unresolvedTargets.join(', ')}`);
  }

  return output;
}
