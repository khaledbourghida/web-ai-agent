// verifier.js — Analyzes execution results, generates reports, identifies retries
//
// Input:  execution results (from browserExecutor)
// Output: verified test report + retry recommendations for failed scenarios
//
// Pipeline:
//   1. classifyFailures()     — categorize each failure (selector, timing, data, app bug)
//   2. buildVerificationPrompt() — ask AI to analyze ambiguous failures
//   3. callAI()               — AI diagnoses root causes and suggests fixes
//   4. buildReport()          — structured test report with verdicts
//   5. identifyRetries()      — decide which failures warrant a retry with adjustments

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — Classify failures into categories
// ─────────────────────────────────────────────────────────────────────────────

const FAILURE_PATTERNS = [
  { pattern: /not found|no element|cannot find/i, category: 'selector', suggestion: 'Selector may have changed — re-run selectorExpert' },
  { pattern: /timeout|timed out|waiting for/i, category: 'timing', suggestion: 'Add longer wait or check if element loads asynchronously' },
  { pattern: /navigation|goto|net::/i, category: 'navigation', suggestion: 'URL may be wrong or server is down' },
  { pattern: /detached|disposed|frame/i, category: 'stale', suggestion: 'Page navigated mid-action — add waitForLoadState' },
  { pattern: /visible|hidden|display/i, category: 'visibility', suggestion: 'Element may be behind a modal or not yet rendered' },
  { pattern: /value|text|content/i, category: 'assertion', suggestion: 'Expected value may differ — check app state' },
];

function classifyFailure(error) {
  if (!error) return { category: 'unknown', suggestion: 'No error message available' };

  for (const { pattern, category, suggestion } of FAILURE_PATTERNS) {
    if (pattern.test(error)) {
      return { category, suggestion };
    }
  }

  return { category: 'unknown', suggestion: 'Investigate manually — error does not match known patterns' };
}

function classifyFailures(executionResults) {
  const classified = [];

  for (const scenario of executionResults.scenarios) {
    if (scenario.passed) continue;

    const failedStep = scenario.stepResults.find(s => s.status === 'failed');
    if (!failedStep) continue;

    const classification = classifyFailure(failedStep.error);

    classified.push({
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      category: scenario.category,
      priority: scenario.priority,
      failedAtStep: scenario.failedAtStep,
      stepAction: failedStep.action,
      stepTarget: failedStep.target,
      error: failedStep.error,
      failureCategory: classification.category,
      suggestion: classification.suggestion,
      hasScreenshot: !!scenario.failureScreenshot,
      hasDomSnapshot: !!scenario.failureDom,
    });
  }

  return classified;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 2 — Build AI verification prompt for ambiguous failures
// ─────────────────────────────────────────────────────────────────────────────

function buildVerificationPrompt(classifiedFailures, executionResults) {
  // Only send ambiguous/unknown failures to AI
  const needsAI = classifiedFailures.filter(
    f => f.failureCategory === 'unknown' || f.failureCategory === 'assertion'
  );

  if (needsAI.length === 0) return null;

  const failureBlock = needsAI.map(f => {
    const lines = [
      `[${f.scenarioId}] ${f.scenarioName}`,
      `  Failed at step ${f.failedAtStep}: ${f.stepAction} → "${f.stepTarget}"`,
      `  Error: ${f.error}`,
      `  Category: ${f.failureCategory}`,
    ];

    // Include DOM context if available
    if (f.hasDomSnapshot) {
      const scenario = executionResults.scenarios.find(s => s.id === f.scenarioId);
      if (scenario?.failureDom?.elements) {
        const relevantElements = scenario.failureDom.elements
          .slice(0, 20)
          .map(el => `    <${el.tag}> sel="${el.selector}" text="${el.text || ''}"`)
          .join('\n');
        lines.push(`  DOM at failure (top 20 elements):\n${relevantElements}`);
      }
    }

    return lines.join('\n');
  }).join('\n\n');

  // Console/network context
  const consoleBlock = executionResults.consoleErrors.length > 0
    ? `\nConsole errors during execution:\n${executionResults.consoleErrors.map(e => `  [${e.type}] ${e.text}`).join('\n')}`
    : '';

  const httpBlock = executionResults.httpErrors.length > 0
    ? `\nHTTP errors (4xx/5xx):\n${executionResults.httpErrors.map(e => `  ${e.method} ${e.url} → ${e.status}`).join('\n')}`
    : '';

  return `You are a QA test failure analyst.

Analyze these test failures and determine the root cause for each one.

=== FAILED SCENARIOS ===
${failureBlock}
${consoleBlock}
${httpBlock}

For each failure, determine:
1. **Root cause**: Is this a bug in the app, a test script issue, a selector problem, or a timing issue?
2. **Verdict**: "app_bug" | "script_issue" | "selector_stale" | "timing_issue" | "env_issue"
3. **Retry recommended**: Should this test be retried with adjustments?
4. **Fix suggestion**: What should be changed to fix the test or report the bug?

Return a JSON array:
[
  {
    "scenarioId": "SC-001",
    "verdict": "app_bug",
    "rootCause": "The save API returns 500 — server error, not a test issue",
    "retryRecommended": false,
    "fixSuggestion": "Report bug: POST /api/products returns 500"
  },
  {
    "scenarioId": "SC-003",
    "verdict": "selector_stale",
    "rootCause": "Button text changed from 'Save' to 'Submit'",
    "retryRecommended": true,
    "fixSuggestion": "Update selector dictionary: 'Save button' → text=Submit"
  }
]

Return ONLY the JSON array. No markdown, no explanation.`;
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
  const system = 'You are a QA test failure analyst. Return only valid JSON. No markdown, no explanation.';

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
// STAGE 4 — Build the final test report
// ─────────────────────────────────────────────────────────────────────────────

function buildReport(executionResults, classifiedFailures, aiVerdicts) {
  const now = new Date().toISOString();

  // Map AI verdicts by scenario ID for easy lookup
  const verdictMap = new Map();
  if (aiVerdicts?.length) {
    for (const v of aiVerdicts) {
      verdictMap.set(v.scenarioId, v);
    }
  }

  // Build per-scenario report entries
  const scenarioReports = executionResults.scenarios.map(scenario => {
    const entry = {
      id: scenario.id,
      name: scenario.name,
      category: scenario.category,
      priority: scenario.priority,
      status: scenario.passed ? 'PASSED' : 'FAILED',
      stepsExecuted: scenario.executedSteps,
      totalSteps: scenario.totalSteps,
    };

    if (!scenario.passed) {
      const classified = classifiedFailures.find(f => f.scenarioId === scenario.id);
      const aiVerdict = verdictMap.get(scenario.id);

      entry.failedAtStep = scenario.failedAtStep;
      entry.error = classified?.error || 'Unknown error';
      entry.failureCategory = aiVerdict?.verdict || classified?.failureCategory || 'unknown';
      entry.rootCause = aiVerdict?.rootCause || classified?.suggestion || '';
      entry.fixSuggestion = aiVerdict?.fixSuggestion || '';
      entry.retryRecommended = aiVerdict?.retryRecommended ?? false;
    }

    return entry;
  });

  // Summary stats by verdict type
  const verdictCounts = {};
  for (const sr of scenarioReports) {
    if (sr.status === 'FAILED' && sr.failureCategory) {
      verdictCounts[sr.failureCategory] = (verdictCounts[sr.failureCategory] || 0) + 1;
    }
  }

  return {
    timestamp: now,
    summary: executionResults.summary,
    verdictBreakdown: verdictCounts,
    scenarios: scenarioReports,
    consoleErrors: executionResults.consoleErrors,
    httpErrors: executionResults.httpErrors,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 5 — Identify scenarios that should be retried
// ─────────────────────────────────────────────────────────────────────────────

function identifyRetries(report, classifiedFailures, aiVerdicts) {
  const retries = [];

  for (const scenario of report.scenarios) {
    if (scenario.status !== 'FAILED') continue;

    const aiVerdict = aiVerdicts?.find(v => v.scenarioId === scenario.id);
    const classified = classifiedFailures.find(f => f.scenarioId === scenario.id);

    // Retry conditions:
    // 1. AI explicitly recommends retry
    // 2. Failure is timing-related (may pass on retry)
    // 3. Failure is selector-related (selectorExpert should re-run first)
    const shouldRetry =
      aiVerdict?.retryRecommended ||
      scenario.failureCategory === 'timing' ||
      scenario.failureCategory === 'stale';

    if (shouldRetry) {
      retries.push({
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        reason: scenario.failureCategory,
        adjustment: scenario.failureCategory === 'timing'
          ? 'increase_waits'
          : scenario.failureCategory === 'selector_stale'
            ? 'rerun_selector_expert'
            : aiVerdict?.fixSuggestion || 'retry_as_is',
        fixSuggestion: scenario.fixSuggestion || '',
      });
    }
  }

  return retries;
}

// ─────────────────────────────────────────────────────────────────────────────
// Format report as readable text
// ─────────────────────────────────────────────────────────────────────────────

function formatReportText(report, retries) {
  const lines = [
    '╔══════════════════════════════════════════════════════════════╗',
    '║                    TEST EXECUTION REPORT                    ║',
    '╚══════════════════════════════════════════════════════════════╝',
    '',
    `  Timestamp:  ${report.timestamp}`,
    `  Total:      ${report.summary.total}`,
    `  Passed:     ${report.summary.passed}`,
    `  Failed:     ${report.summary.failed}`,
    `  Pass Rate:  ${report.summary.passRate}%`,
    '',
  ];

  // Verdict breakdown
  if (Object.keys(report.verdictBreakdown).length > 0) {
    lines.push('  Failure Breakdown:');
    for (const [verdict, count] of Object.entries(report.verdictBreakdown)) {
      lines.push(`    ${verdict}: ${count}`);
    }
    lines.push('');
  }

  // Per-scenario details
  lines.push('──────────────────────────────────────────────────────────────');
  lines.push('  SCENARIO RESULTS');
  lines.push('──────────────────────────────────────────────────────────────');

  for (const sc of report.scenarios) {
    const icon = sc.status === 'PASSED' ? '✅' : '❌';
    const prIcon = sc.priority === 'critical' ? '🔴' : sc.priority === 'high' ? '🟠' : '🟢';
    lines.push(`\n  ${icon} ${prIcon} ${sc.id}: ${sc.name}`);
    lines.push(`     Status: ${sc.status} | Steps: ${sc.stepsExecuted}/${sc.totalSteps} | Category: ${sc.category}`);

    if (sc.status === 'FAILED') {
      lines.push(`     Failed at step: ${sc.failedAtStep}`);
      lines.push(`     Error: ${sc.error}`);
      lines.push(`     Verdict: ${sc.failureCategory}`);
      if (sc.rootCause) lines.push(`     Root cause: ${sc.rootCause}`);
      if (sc.fixSuggestion) lines.push(`     Fix: ${sc.fixSuggestion}`);
    }
  }

  // Retries
  if (retries.length > 0) {
    lines.push('\n──────────────────────────────────────────────────────────────');
    lines.push('  RETRY RECOMMENDATIONS');
    lines.push('──────────────────────────────────────────────────────────────');
    for (const r of retries) {
      lines.push(`\n  🔄 ${r.scenarioId}: ${r.scenarioName}`);
      lines.push(`     Reason: ${r.reason} | Adjustment: ${r.adjustment}`);
      if (r.fixSuggestion) lines.push(`     Fix: ${r.fixSuggestion}`);
    }
  }

  // Console/HTTP errors
  if (report.consoleErrors.length > 0) {
    lines.push('\n──────────────────────────────────────────────────────────────');
    lines.push('  CONSOLE ERRORS');
    lines.push('──────────────────────────────────────────────────────────────');
    for (const e of report.consoleErrors.slice(0, 10)) {
      lines.push(`  [${e.type}] ${e.text}`);
    }
  }

  if (report.httpErrors.length > 0) {
    lines.push('\n──────────────────────────────────────────────────────────────');
    lines.push('  HTTP ERRORS');
    lines.push('──────────────────────────────────────────────────────────────');
    for (const e of report.httpErrors.slice(0, 10)) {
      lines.push(`  ${e.method} ${e.url} → ${e.status}`);
    }
  }

  lines.push('\n══════════════════════════════════════════════════════════════');
  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object}   input
 * @param {object}   input.executionResults — from browserExecutor
 * @param {object}   config                — settings object (api provider, keys, etc.)
 * @param {function} onLog                 — (string) => void
 * @returns {Promise<{ report: object, reportText: string, retries: array }>}
 */
export async function runVerifier(input, config, onLog) {
  const { executionResults } = input;

  if (!executionResults?.scenarios?.length) {
    onLog('⚠ Verifier: no execution results to analyze — skipping');
    return { report: {}, reportText: '', retries: [] };
  }

  const { passed, failed, total } = executionResults.summary;
  onLog(`◈ Verifier: analyzing ${total} scenario results (${passed} passed, ${failed} failed)`);

  // Stage 1 — Classify failures
  const classifiedFailures = classifyFailures(executionResults);

  if (classifiedFailures.length > 0) {
    onLog(`◈ Verifier: ${classifiedFailures.length} failures classified`);
    for (const f of classifiedFailures) {
      onLog(`   ◈ ${f.scenarioId}: ${f.failureCategory} — ${f.suggestion}`);
    }
  }

  // Stage 2+3 — AI analysis (only for ambiguous failures)
  let aiVerdicts = [];
  const prompt = buildVerificationPrompt(classifiedFailures, executionResults);

  if (prompt) {
    onLog('◈ Verifier: asking AI to diagnose ambiguous failures…');
    try {
      const raw = await callAI(prompt, config);
      aiVerdicts = parseAIResponse(raw);
      onLog(`◈ Verifier: AI diagnosed ${aiVerdicts.length} failures`);
    } catch (err) {
      onLog(`⚠ Verifier: AI diagnosis failed — ${err.message}`);
    }
  }

  // Stage 4 — Build report
  const report = buildReport(executionResults, classifiedFailures, aiVerdicts);

  // Stage 5 — Identify retries
  const retries = identifyRetries(report, classifiedFailures, aiVerdicts);

  // Format readable report
  const reportText = formatReportText(report, retries);

  // Log the summary
  onLog(`\n${reportText}`);

  if (retries.length > 0) {
    onLog(`\n◈ Verifier: ${retries.length} scenarios recommended for retry`);
  }

  onLog(`✅ Verifier: report complete — ${report.summary.passRate}% pass rate`);

  return { report, reportText, retries };
}
