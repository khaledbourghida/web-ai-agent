// scenarioWriter.js — Generates structured test scenarios from app knowledge
//
// Input:  appMap (from codeAnalyst) + user prompt (test goal)
// Output: structured test scenarios covering happy path, edge cases,
//         error states, and validation failures
//
// Pipeline:
//   1. analyzeScope()          — determine which components/routes are relevant
//   2. buildScenarioPrompt()   — craft AI prompt with app context + user goal
//   3. callAI()                — AI generates structured scenarios
//   4. parseAndValidate()      — parse, deduplicate, and validate output
//   5. formatForDownstream()   — structure output for scriptWriter consumption

import { formatAppMapForPrompt } from './codeAnalyst.js';
import { askLLM } from '../server/llmClient.js';

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — Scope analysis: which parts of the app are relevant?
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Given a user prompt and the appMap, determines which components and routes
 * are likely in scope. This narrows the AI's focus on the relevant parts.
 */
function analyzeScope(userPrompt, appMap) {
  if (!appMap) return { components: [], routes: [], customPatterns: [] };

  const promptLower = userPrompt.toLowerCase();

  // Score each component by how relevant it is to the user's prompt
  const scoredComponents = (appMap.components || []).map(comp => {
    let score = 0;
    const name = (comp.name || '').toLowerCase();
    const purpose = (comp.purpose || '').toLowerCase();
    const file = (comp.file || '').toLowerCase();

    // Direct mention of component name or file
    if (promptLower.includes(name)) score += 10;
    if (promptLower.includes(file.replace(/\.\w+$/, ''))) score += 5;

    // Purpose keyword overlap
    const purposeWords = purpose.split(/\s+/);
    const promptWords = promptLower.split(/\s+/);
    for (const pw of promptWords) {
      if (pw.length > 3 && purposeWords.includes(pw)) score += 3;
    }

    // Field/action label matches
    for (const field of comp.fields || []) {
      if (promptLower.includes(field.label.toLowerCase())) score += 4;
    }
    for (const action of comp.actions || []) {
      if (promptLower.includes(action.label.toLowerCase())) score += 4;
    }

    return { comp, score };
  });

  // Include components with score > 0, sorted by relevance
  const relevantComponents = scoredComponents
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(s => s.comp);

  // If nothing scored, include all components (user prompt may be generic)
  const components = relevantComponents.length > 0
    ? relevantComponents
    : (appMap.components || []);

  // Include all routes (scenarios may span multiple pages)
  const routes = appMap.routes || [];

  // Always include custom patterns
  const customPatterns = appMap.customPatterns || [];

  return { components, routes, customPatterns };
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 2 — Prompt builder
// ─────────────────────────────────────────────────────────────────────────────

function buildScenarioPrompt(userPrompt, appMap, scope, domSnapshot) {
  // Use the formatted appMap for rich context
  const appContext = formatAppMapForPrompt(appMap);

  // Focused component summary for the AI
  const focusBlock = scope.components.length > 0
    ? scope.components.map(c => {
        const fields = (c.fields || []).map(f => `    - ${f.label} [${f.type}]`).join('\n');
        const actions = (c.actions || []).map(a => `    - "${a.label}": ${a.description || ''}`).join('\n');
        return [
          `  [${c.name || c.file}]`,
          c.purpose ? `  Purpose: ${c.purpose}` : '',
          fields ? `  Fields:\n${fields}` : '',
          actions ? `  Actions:\n${actions}` : '',
          c.notes ? `  Notes: ${c.notes}` : '',
        ].filter(Boolean).join('\n');
      }).join('\n\n')
    : '(no specific components identified — generate scenarios for the entire app)';

  const patternsBlock = scope.customPatterns.length > 0
    ? `\nCustom UI Patterns (scenarios MUST account for these):\n${scope.customPatterns.map(p => `  • ${p}`).join('\n')}`
    : '';

  // ── LIVE DOM FIELDS (The Ground Truth) ──
  // This solves the i18n and dynamic DB fields problem
  let liveDomBlock = '';
  if (domSnapshot?.elements?.length > 0) {
    const inputs = domSnapshot.elements.filter(el => 
      ['input', 'textarea', 'select', 'button'].includes(el.tag) || 
      ['button', 'textbox', 'checkbox', 'radio', 'combobox'].includes(el.role)
    );
    
    if (inputs.length > 0) {
      liveDomBlock = `\n=== LIVE UI DOM (GROUND TRUTH) ===
You have been provided with a screenshot and the following list of interactive elements currently visible on the page.
Because the app uses translations (e.g., Arabic) and dynamic database fields, the static code analysis may be inaccurate.
CRITICAL: You MUST use the exact text, labels, and placeholders from THIS list for your step targets. Do NOT invent English fields if they are not in this list!

Visible Elements:
${inputs.map(el => `  • [${el.role || el.tag}] "${el.label || el.text || el.placeholder || el.ariaLabel || 'unlabeled'}"`).join('\n')}
`;
    }
  }

  return `You are a QA test scenario expert for web applications.

The user wants to test their web application. Your job is to generate comprehensive, structured test scenarios based on what you know about the app and the user's testing goal.

=== USER'S TESTING GOAL ===
${userPrompt}

=== STATIC APP KNOWLEDGE ===
${appContext}

=== RELEVANT COMPONENTS IN SCOPE ===
${focusBlock}
${patternsBlock}
${liveDomBlock}

Generate test scenarios following these rules:

1. **Coverage categories** — for each relevant feature, generate:
   - Happy path (normal successful flow)
   - Edge cases (boundary values, empty inputs, max length, special characters)
   - Error states (invalid data, network errors, permission denied)
   - Validation failures (required fields empty, wrong format, duplicate entries)

2. **Scenario structure** — each scenario must have:
   - id: unique identifier like "SC-001"
   - name: short descriptive name
   - category: "happy_path" | "edge_case" | "error_state" | "validation"
   - priority: "critical" | "high" | "medium" | "low"
   - preconditions: what must be true before the test starts
   - steps: array of { stepNumber, action, target, value?, expected }
   - expectedOutcome: what should happen when the test succeeds

3. **Step actions** — use these action types in steps:
   - "navigate" — go to a URL
   - "click" — click a button or link (target = label or selector)
   - "fill" — type into a field (target = field label, value = what to type)
   - "select" — choose from dropdown (target = field label, value = option)
   - "wait" — wait for something (target = description of what to wait for)
   - "clear" — clear a field
   
   **CRITICAL RULE ON ASSERTIONS:** Do NOT generate "assert" actions as separate steps. Instead, document what should be verified after an action in the \`expected\` property of that action's step.

4. **Be specific** — use real field labels, button names, and values from the app knowledge.
   Do NOT use generic placeholders like "valid data" — use concrete values.

5. **Scenario count** — generate as many scenarios as needed to fully cover the user's testing goal.
   - At minimum: 1 happy path, 1 edge case, 1 validation failure (3 scenarios).
   - If the user asks for bulk operations (e.g. "create 10 clients"), generate one scenario per iteration.
   - If there are multiple features in scope, cover each with at least 1 happy path.
   - Soft cap: aim for 15 or fewer unless the goal explicitly requires more.
   - Prioritize quality and completeness over an arbitrary fixed count.

Return a JSON object with this structure:
{
  "testSuite": {
    "name": "descriptive name of the test suite",
    "description": "what this test suite covers",
    "targetUrl": "/the-page-to-test or full URL if known"
  },
  "scenarios": [
    {
      "id": "SC-001",
      "name": "Successfully create a new product",
      "category": "happy_path",
      "priority": "critical",
      "preconditions": ["User is logged in", "On the products page"],
      "steps": [
        { "stepNumber": 1, "action": "click", "target": "Add Product button", "expected": "Product form opens" },
        { "stepNumber": 2, "action": "fill", "target": "Product Name", "value": "Test Widget", "expected": "Field shows 'Test Widget'" },
        { "stepNumber": 3, "action": "click", "target": "Save", "expected": "Product is saved, toast appears" }
      ],
      "expectedOutcome": "New product appears in the product list"
    }
  ]
}

Return ONLY the JSON object. No markdown fences, no explanation.`;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 3 — AI call
// ─────────────────────────────────────────────────────────────────────────────

async function callAI(prompt, config, screenshotB64, onLog) {
  const messages = [{ role: 'user', content: prompt }];
  const system = 'You are a senior QA engineer. Return only valid JSON. No markdown, no explanation.';
  return await askLLM(messages, system, screenshotB64, config, onLog);
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 4 — Parse and validate AI response
// ─────────────────────────────────────────────────────────────────────────────

function parseScenarios(raw) {
  let clean = raw.trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  const match = clean.match(/\{[\s\S]*\}/);
  if (match) clean = match[0];
  return JSON.parse(clean);
}

const VALID_CATEGORIES = ['happy_path', 'edge_case', 'error_state', 'validation'];
const VALID_PRIORITIES = ['critical', 'high', 'medium', 'low'];
const VALID_ACTIONS = ['navigate', 'click', 'fill', 'select', 'wait', 'clear', 'hover', 'pressKey', 'scroll'];

function validateAndClean(parsed, scope) {
  if (!parsed?.scenarios || !Array.isArray(parsed.scenarios)) {
    throw new Error('AI response missing "scenarios" array');
  }

  // Resolve the target URL from the test suite or from the first scope component's route
  const targetUrl = parsed.testSuite?.targetUrl
    || scope?.components?.[0]?.route
    || scope?.routes?.find(r => r.path !== '/' && r.path !== '*')?.path
    || null;

  const seen = new Set();
  const scenarios = [];

  for (const sc of parsed.scenarios) {
    // Ensure required fields exist
    if (!sc.name || !sc.steps || !Array.isArray(sc.steps)) continue;

    // Deduplicate by name
    const key = sc.name.toLowerCase().trim();
    if (seen.has(key)) continue;
    seen.add(key);

    // Normalize category and priority
    sc.category = VALID_CATEGORIES.includes(sc.category) ? sc.category : 'happy_path';
    sc.priority = VALID_PRIORITIES.includes(sc.priority) ? sc.priority : 'medium';

    // Ensure each step has required fields
    sc.steps = sc.steps
      .filter(step => step.action && step.target)
      .map((step, idx) => ({
        stepNumber: step.stepNumber || idx + 1,
        action: VALID_ACTIONS.includes(step.action) ? step.action : 'click',
        target: step.target,
        value: step.value || undefined,
        expected: step.expected || '',
      }));

    // ── ALWAYS inject a navigate step as step 1 if missing ──────────
    const hasNavigate = sc.steps.some(s => s.action === 'navigate');
    if (!hasNavigate && targetUrl) {
      sc.steps.unshift({
        stepNumber: 0,
        action: 'navigate',
        target: targetUrl,
        value: targetUrl,
        expected: 'Page loads',
      });
    }

    // Re-number all steps sequentially
    sc.steps = sc.steps.map((s, i) => ({ ...s, stepNumber: i + 1 }));

    // Ensure preconditions is an array
    if (!Array.isArray(sc.preconditions)) {
      sc.preconditions = sc.preconditions ? [sc.preconditions] : [];
    }

    // Assign ID if missing
    if (!sc.id) sc.id = `SC-${String(scenarios.length + 1).padStart(3, '0')}`;

    scenarios.push(sc);
  }

  return {
    testSuite: parsed.testSuite || { name: 'Test Suite', description: '', targetUrl: '' },
    scenarios,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 5 — Format for downstream agents (scriptWriter)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Produces a human-readable summary for logging, plus the structured data
 * that scriptWriter needs.
 */
function formatForDownstream(result) {
  const { testSuite, scenarios } = result;

  const summary = [
    `Test Suite: ${testSuite.name}`,
    `Target: ${testSuite.targetUrl || '(not specified)'}`,
    `Total scenarios: ${scenarios.length}`,
    `  Critical: ${scenarios.filter(s => s.priority === 'critical').length}`,
    `  High:     ${scenarios.filter(s => s.priority === 'high').length}`,
    `  Medium:   ${scenarios.filter(s => s.priority === 'medium').length}`,
    `  Low:      ${scenarios.filter(s => s.priority === 'low').length}`,
    '',
    `Categories:`,
    `  Happy path:  ${scenarios.filter(s => s.category === 'happy_path').length}`,
    `  Edge cases:  ${scenarios.filter(s => s.category === 'edge_case').length}`,
    `  Error states: ${scenarios.filter(s => s.category === 'error_state').length}`,
    `  Validation:  ${scenarios.filter(s => s.category === 'validation').length}`,
  ].join('\n');

  return { ...result, summary };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object}   input
 * @param {object}   input.appMap     — from codeAnalyst
 * @param {string}   input.userPrompt — the user's testing goal / instructions
 * @param {object}   config           — settings object (api provider, keys, etc.)
 * @param {function} onLog            — (string) => void
 * @returns {Promise<{ testSuite: object, scenarios: array, summary: string }>}
 */
export async function runScenarioWriter(input, config, onLog) {
  const { appMap, userPrompt, domSnapshot, screenshotB64 } = input;

  if (!userPrompt?.trim()) {
    onLog('⚠ Scenario Writer: no testing goal provided — skipping');
    return { testSuite: {}, scenarios: [], summary: '' };
  }

  onLog(`◈ Scenario Writer: analyzing scope for "${userPrompt.slice(0, 60)}…"`);

  // Stage 1 — Scope analysis
  const scope = analyzeScope(userPrompt, appMap);
  onLog(`◈ Scenario Writer: ${scope.components.length} components in scope, ${scope.routes.length} routes`);

  // Stage 2+3 — Build prompt and call AI
  onLog('◈ Scenario Writer: generating test scenarios (using Live DOM + Screenshot)…');
  const prompt = buildScenarioPrompt(userPrompt, appMap, scope, domSnapshot);

  let raw;
  try {
    raw = await callAI(prompt, config, screenshotB64, onLog);
  } catch (err) {
    throw new Error(`Scenario Writer AI call failed: ${err.message}`);
  }

  // Stage 4 — Parse and validate
  let result;
  try {
    const parsed = parseScenarios(raw);
    result = validateAndClean(parsed, scope);
  } catch (err) {
    onLog(`⚠ Scenario Writer: could not parse AI response — ${err.message}`);
    onLog(`   Raw: ${raw.slice(0, 200)}`);
    return { testSuite: {}, scenarios: [], summary: '' };
  }

  // Stage 5 — Format
  const output = formatForDownstream(result);

  onLog(`✅ Scenario Writer: ${output.scenarios.length} scenarios generated`);
  for (const sc of output.scenarios) {
    const icon = sc.priority === 'critical' ? '🔴' : sc.priority === 'high' ? '🟠' : '🟢';
    onLog(`   ${icon} ${sc.id}: ${sc.name} [${sc.category}] — ${sc.steps.length} steps`);
  }

  return output;
}
