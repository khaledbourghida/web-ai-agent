// browserExecutor.js — Runs test scenarios against the live browser
//
// Input:  scenarios (from scenarioWriter) + selectorDict (from selectorExpert)
//         + Playwright page object (from browser.js)
// Output: execution results per scenario — pass/fail, screenshots, console errors, network log
//
// Pipeline:
//   1. setupMonitors()        — attach console/network listeners to page
//   2. executeScenario()      — run each scenario's steps sequentially
//   3. executeStep()          — map scenario step action to Playwright page method
//   4. captureFailure()       — screenshot + DOM snapshot on failure
//   5. assembleResults()      — aggregate all scenario results

import { getPageContext, getScreenshot } from '../server/browser.js';
import { executeAction } from '../server/actions.js';
import { runStepFixer } from './stepFixer.js';

const MAX_RETRIES = 2;

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — Attach monitoring to the page
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sets up console error capture and network failure tracking.
 * Returns a collector object with .stop() to detach listeners.
 */
function setupMonitors(page) {
  const consoleErrors = [];
  const networkErrors = [];
  const networkLog = [];

  const onConsole = (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      consoleErrors.push({
        type: msg.type(),
        text: msg.text().slice(0, 500),
        timestamp: Date.now(),
      });
    }
  };

  const onRequestFailed = (request) => {
    networkErrors.push({
      url: request.url().slice(0, 200),
      method: request.method(),
      failure: request.failure()?.errorText || 'unknown',
      timestamp: Date.now(),
    });
  };

  const onResponse = (response) => {
    const status = response.status();
    networkLog.push({
      url: response.url().slice(0, 200),
      method: response.request().method(),
      status,
      isError: status >= 400,
      timestamp: Date.now(),
    });
  };

  page.on('console', onConsole);
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);

  return {
    consoleErrors,
    networkErrors,
    networkLog,
    stop() {
      page.removeListener('console', onConsole);
      page.removeListener('requestfailed', onRequestFailed);
      page.removeListener('response', onResponse);
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 3 — Execute a single step
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Maps a structured scenario step to the Playwright page action.
 * Uses the selectorDict to resolve targets when possible.
 */
async function executeStep(page, step, selectorDict) {
  const resolveSelector = (target) => {
    // Direct dictionary lookup
    if (selectorDict[target]) return selectorDict[target];

    // Case-insensitive lookup
    const lower = target.toLowerCase().trim();
    const match = Object.entries(selectorDict).find(
      ([k]) => k.toLowerCase().trim() === lower
    );
    if (match) return match[1];

    // Partial match
    const partial = Object.entries(selectorDict).find(([k]) => {
      const l = k.toLowerCase().trim();
      return l.includes(lower) || lower.includes(l);
    });
    if (partial) return partial[1];

    // Fallback: use text= selector for the target label
    return `text=${target}`;
  };

  switch (step.action) {
    case 'navigate': {
      let url = step.value || step.target;
      // Handle relative URLs by prepending current page origin
      if (url.startsWith('/')) {
        const currentUrl = new URL(page.url());
        url = `${currentUrl.origin}${url}`;
      } else if (!url.startsWith('http')) {
        const currentUrl = new URL(page.url());
        url = `${currentUrl.origin}/${url}`;
      }
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
      // Wait for page to fully render (React hydration, data loading, etc.)
      try {
        await page.waitForLoadState('networkidle', { timeout: 5000 });
      } catch { /* non-fatal */ }
      await page.waitForTimeout(500);
      break;
    }

    case 'click': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'click', selector });
      break;
    }

    case 'fill': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'fill', selector, value: step.value || '' });
      break;
    }

    case 'clear': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'fill', selector, value: '' });
      break;
    }

    case 'select': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'select', selector, value: step.value || '' });
      break;
    }

    case 'hover': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'hover', selector });
      break;
    }

    case 'pressKey': {
      await executeAction(page, { action: 'pressKey', key: step.value || step.target });
      break;
    }

    case 'scroll': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'scroll', selector, y: step.value || 300 });
      break;
    }

    case 'wait': {
      const ms = parseInt(step.value) || 500;
      await page.waitForTimeout(ms);
      break;
    }

    case 'assert': {
      // Assertions: check if the target element/text is visible
      const target = step.target;

      // Try selector dict first
      const dictSel = selectorDict[target];
      if (dictSel) {
        const el = page.locator(dictSel);
        await el.waitFor({ state: 'visible', timeout: 5000 });
        break;
      }

      // Try text-based assertion
      const textEl = page.getByText(target, { exact: false });
      await textEl.first().waitFor({ state: 'visible', timeout: 5000 });
      break;
    }

    default:
      throw new Error(`Unknown action: ${step.action}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 4 — Capture failure context
// ─────────────────────────────────────────────────────────────────────────────

async function captureFailure(page) {
  let screenshot = null;
  let domSnapshot = null;

  try {
    screenshot = await getScreenshot(page);
  } catch { /* non-fatal */ }

  try {
    domSnapshot = await getPageContext(page);
  } catch { /* non-fatal */ }

  return { screenshot, domSnapshot };
}


async function executeScenario(page, scenario, selectorDict, onLog) {
  const stepResults = [];
  let passed = true;
  let failedAtStep = null;
  let failureScreenshot = null;
  let failureDom = null;
  let fixesApplied = 0;

  for (const step of scenario.steps) {
    const startTime = Date.now();
    let lastError = null;
    let succeeded = false;

    // ── Try the step, with retry via stepFixer on failure ───────────
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const currentStep = attempt === 0 ? step : null; // will be set by fixer below

      try {
        if (attempt === 0) {
          // First attempt — use original step
          await executeStep(page, step, selectorDict);
        } else {
          // Retry with fixed step — already handled below
          break; // shouldn't reach here
        }

        succeeded = true;
        stepResults.push({
          stepNumber: step.stepNumber,
          action: step.action,
          target: step.target,
          value: step.value || null,
          status: 'passed',
          duration: Date.now() - startTime,
          error: null,
          fixed: false,
        });
        onLog(`     ✓ Step ${step.stepNumber}: ${step.action} → ${step.target}`);
        break;

      } catch (err) {
        lastError = err;

        if (attempt === 0) {
          // First failure — try stepFixer
          onLog(`     ✕ Step ${step.stepNumber}: ${step.action} → ${step.target} — ${err.message.slice(0, 100)}`);

          const fixResult = await runStepFixer({
            failedStep: step,
            error: err.message,
            scenario,
            page,
          }, onLog);

          if (fixResult.correctedStep && !fixResult.shouldSkip) {
            // Retry with the corrected step
            onLog(`     ↻ Step ${step.stepNumber}: retrying with fixed selector…`);
            try {
              // Use the corrected selector directly
              const fixedStep = { ...step, target: fixResult.correctedStep._originalTarget };
              const fixedSelector = fixResult.correctedStep.selector;

              // Execute with the fixed selector directly
              await executeAction(page, {
                action: step.action,
                selector: fixedSelector,
                value: step.value || '',
                url: step.value || step.target,
                key: step.value || step.target,
              });

              succeeded = true;
              fixesApplied++;
              stepResults.push({
                stepNumber: step.stepNumber,
                action: step.action,
                target: step.target,
                value: step.value || null,
                status: 'passed',
                duration: Date.now() - startTime,
                error: null,
                fixed: true,
                fixedSelector: fixedSelector,
              });
              onLog(`     ✓ Step ${step.stepNumber}: FIXED → ${fixedSelector}`);
              break;

            } catch (retryErr) {
              lastError = retryErr;
              onLog(`     ✕ Step ${step.stepNumber}: retry also failed — ${retryErr.message.slice(0, 100)}`);
            }
          } else {
            onLog(`     ✕ Step ${step.stepNumber}: stepFixer could not find a match`);
          }
        }
      }
    }

    // ── Post-step handling ───────────────────────────────────────────
    if (succeeded) {
      // Settle time after actions that change UI state (modals, transitions)
      if (['click', 'select', 'navigate'].includes(step.action)) {
        try {
          await page.waitForLoadState('networkidle', { timeout: 3000 });
        } catch { /* non-fatal */ }
        await page.waitForTimeout(500);

        // ── Modal re-snapshot: capture new elements after UI state change ──
        try {
          const freshSnapshot = await getPageContext(page);
          const newElements = freshSnapshot?.elements || [];
          let newCount = 0;

          for (const el of newElements) {
            // Check text, ariaLabel, placeholder, name — map to selectorDict
            const keys = [el.text, el.ariaLabel, el.placeholder, el.name].filter(Boolean);
            for (const key of keys) {
              const trimmed = key.trim();
              if (trimmed && !selectorDict[trimmed]) {
                selectorDict[trimmed] = el.selector;
                newCount++;
              }
            }
          }

          if (newCount > 0) {
            onLog(`     📸 Re-snapshot: +${newCount} new selectors after ${step.action}`);
          }
        } catch { /* non-fatal — snapshot failure shouldn't block execution */ }
      } else {
        await page.waitForTimeout(200);
      }
    } else {
      // Step permanently failed
      passed = false;
      failedAtStep = step.stepNumber;

      stepResults.push({
        stepNumber: step.stepNumber,
        action: step.action,
        target: step.target,
        value: step.value || null,
        status: 'failed',
        duration: Date.now() - startTime,
        error: lastError?.message || 'Unknown error',
        fixed: false,
      });

      // Capture failure context
      const failCtx = await captureFailure(page);
      failureScreenshot = failCtx.screenshot;
      failureDom = failCtx.domSnapshot;

      // Stop executing remaining steps
      break;
    }
  }

  return {
    id: scenario.id,
    name: scenario.name,
    category: scenario.category,
    priority: scenario.priority,
    passed,
    failedAtStep,
    stepResults,
    failureScreenshot,
    failureDom,
    totalSteps: scenario.steps.length,
    executedSteps: stepResults.length,
    fixesApplied,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 5 — Assemble all results
// ─────────────────────────────────────────────────────────────────────────────

function assembleResults(scenarioResults, monitors) {
  const total = scenarioResults.length;
  const passedCount = scenarioResults.filter(r => r.passed).length;
  const failedCount = total - passedCount;

  // Collect HTTP errors (4xx/5xx) from the network log
  const httpErrors = monitors.networkLog
    .filter(n => n.isError)
    .map(n => ({ url: n.url, method: n.method, status: n.status }));

  return {
    scenarios: scenarioResults,
    summary: {
      total,
      passed: passedCount,
      failed: failedCount,
      passRate: total > 0 ? Math.round((passedCount / total) * 100) : 0,
    },
    consoleErrors: monitors.consoleErrors,
    networkErrors: monitors.networkErrors,
    httpErrors,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object}   input
 * @param {array}    input.scenarios    — from scenarioWriter
 * @param {object}   input.selectorDict — from selectorExpert
 * @param {object}   input.page         — Playwright page object (from browser.js)
 * @param {object}   config             — settings object
 * @param {function} onLog              — (string) => void
 * @returns {Promise<{ scenarios: array, summary: object, consoleErrors: array, networkErrors: array, httpErrors: array }>}
 */
export async function runBrowserExecutor(input, config, onLog) {
  const { scenarios = [], selectorDict = {}, page } = input;

  if (!page) {
    throw new Error('Browser Executor: no page object provided — browser must be open');
  }

  if (scenarios.length === 0) {
    onLog('⚠ Browser Executor: no scenarios to run — skipping');
    return {
      scenarios: [],
      summary: { total: 0, passed: 0, failed: 0, passRate: 0 },
      consoleErrors: [],
      networkErrors: [],
      httpErrors: [],
    };
  }

  onLog(`◈ Browser Executor: running ${scenarios.length} scenarios with ${Object.keys(selectorDict).length} selectors`);

  // Stage 1 — Setup monitors
  const monitors = setupMonitors(page);

  // Stage 2 — Execute each scenario
  const scenarioResults = [];

  for (let i = 0; i < scenarios.length; i++) {
    const sc = scenarios[i];
    const icon = sc.priority === 'critical' ? '🔴' : sc.priority === 'high' ? '🟠' : '🟢';
    onLog(`\n   ${icon} [${i + 1}/${scenarios.length}] ${sc.id}: ${sc.name}`);

    const result = await executeScenario(page, sc, selectorDict, onLog);
    scenarioResults.push(result);

    const status = result.passed ? '✅ PASSED' : '❌ FAILED';
    const fixNote = result.fixesApplied > 0 ? ` (${result.fixesApplied} step${result.fixesApplied > 1 ? 's' : ''} fixed)` : '';
    onLog(`   ${status} — ${result.executedSteps}/${result.totalSteps} steps${fixNote}`);
  }

  // Detach monitors
  monitors.stop();

  // Stage 5 — Assemble
  const output = assembleResults(scenarioResults, monitors);

  // Summary log
  const totalFixes = scenarioResults.reduce((s, r) => s + (r.fixesApplied || 0), 0);
  onLog(`\n◈ Browser Executor: execution complete`);
  onLog(`   Total: ${output.summary.total} | Passed: ${output.summary.passed} | Failed: ${output.summary.failed} | Pass rate: ${output.summary.passRate}%`);
  if (totalFixes > 0) onLog(`   🔧 ${totalFixes} step(s) auto-fixed by Step Fixer`);

  if (output.consoleErrors.length > 0) {
    onLog(`   ⚠ ${output.consoleErrors.length} console errors captured`);
  }
  if (output.networkErrors.length > 0) {
    onLog(`   ⚠ ${output.networkErrors.length} network failures captured`);
  }
  if (output.httpErrors.length > 0) {
    onLog(`   ⚠ ${output.httpErrors.length} HTTP errors (4xx/5xx)`);
  }

  return output;
}
