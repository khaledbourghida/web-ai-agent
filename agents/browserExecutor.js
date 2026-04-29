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
//   5. assembleResults()      — aggregate all scenarios

import { getPageContext, getScreenshot } from '../server/browser.js';
import { executeAction } from '../server/actions.js';
import { runStepFixer } from './stepFixer.js';
import { getLearnedSelector, saveLearnedSelector } from '../server/cache.js';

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

async function getInputValue(page, selector) {
  try {
    const val = await page.locator(selector).first().inputValue({ timeout: 1500 });
    return val ?? '';
  } catch {
    return null;
  }
}

async function executeStep(page, step, selectorDict, timeouts = {}) {
  const t = {
    navigation: 15000,
    action: 5000,
    fallback: 3000,
    networkIdle: 5000,
    ...timeouts,
  };

  const resolveSelector = (target) => {
    if (selectorDict[target]) return selectorDict[target];

    const lower = target.toLowerCase().trim();
    const match = Object.entries(selectorDict).find(
      ([k]) => k.toLowerCase().trim() === lower
    );
    if (match) return match[1];

    const partial = Object.entries(selectorDict).find(([k]) => {
      const l = k.toLowerCase().trim();
      return l.includes(lower) || lower.includes(l);
    });
    if (partial) return partial[1];

    return `text=${target}`;
  };

  switch (step.action) {
    case 'navigate': {
      let url = step.value || step.target;
      if (url.startsWith('/')) {
        const currentUrl = new URL(page.url());
        url = `${currentUrl.origin}${url}`;
      } else if (!url.startsWith('http')) {
        const currentUrl = new URL(page.url());
        url = `${currentUrl.origin}/${url}`;
      }
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: t.navigation });
      try {
        await page.waitForLoadState('networkidle', { timeout: t.networkIdle });
      } catch { }
      await page.waitForTimeout(500);
      break;
    }

    case 'click': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'click', selector }, t);
      break;
    }

    case 'fill': {
      const selector = resolveSelector(step.target);
      const targetValue = step.value || '';

      try {
        await executeAction(page, { action: 'fill', selector, value: targetValue }, t);
        const val1 = await getInputValue(page, selector);
        if (val1 === null || val1 === targetValue) break;
      } catch { }

      try {
        const jsSuccess = await page.evaluate((sel, val) => {
          const el = document.querySelector(sel);
          if (!el) return false;

          const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype, 'value'
          )?.set;

          if (nativeInputValueSetter) {
            nativeInputValueSetter.call(el, val);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          }

          const nativeTextareaSetter = Object.getOwnPropertyDescriptor(
            window.HTMLTextAreaElement.prototype, 'value'
          )?.set;
          if (nativeTextareaSetter) {
            nativeTextareaSetter.call(el, val);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          }

          return false;
        }, selector, targetValue);

        if (jsSuccess) {
          await page.waitForTimeout(200);
          try { await page.keyboard.press('Escape'); } catch { }
          const val2 = await getInputValue(page, selector);
          if (val2 === null || val2 === targetValue) break;
        }
      } catch { }
      try {
        await page.locator(selector).click();
        await page.waitForTimeout(400);

        try {
          await page.keyboard.press('Escape');
          await page.waitForTimeout(200);
        } catch { }
        await page.keyboard.press('Control+A');
        await page.keyboard.type(targetValue, { delay: 30 });

        await page.keyboard.press('Tab');
        await page.waitForTimeout(300);

        const val3 = await getInputValue(page, selector);
        if (val3 === null || val3 === targetValue) break;
      } catch { }

      throw new Error(
        `fill: could not set value "${targetValue}" on "${step.target}" — ` +
        `tried standard fill, JS native setter, and keyboard input. ` +
        `Selector used: ${selector}`
      );
    }

    case 'clear': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'fill', selector, value: '' }, t);
      break;
    }

    case 'select': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'select', selector, value: step.value || '' }, t);
      break;
    }

    case 'hover': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'hover', selector }, t);
      break;
    }

    case 'pressKey': {
      await executeAction(page, { action: 'pressKey', key: step.value || step.target }, t);
      break;
    }

    case 'scroll': {
      const selector = resolveSelector(step.target);
      await executeAction(page, { action: 'scroll', selector, y: step.value || 300 }, t);
      break;
    }

    case 'wait': {
      const ms = parseInt(step.value) || 500;
      await page.waitForTimeout(ms);
      break;
    }

    case 'assert': {
      const target = step.target;
      const dictSel = selectorDict[target];
      if (dictSel) {
        const el = page.locator(dictSel);
        await el.waitFor({ state: 'visible', timeout: t.action });
        break;
      }

      const textEl = page.getByText(target, { exact: false });
      await textEl.first().waitFor({ state: 'visible', timeout: t.action });
      break;
    }

    default:
      throw new Error(`Unknown action: ${step.action}`);
  }
}

async function captureFailure(page) {
  let screenshot = null;
  let domSnapshot = null;

  try {
    screenshot = await getScreenshot(page);
  } catch { }

  try {
    domSnapshot = await getPageContext(page);
  } catch { }

  return { screenshot, domSnapshot };
}

async function executeScenario(page, scenario, selectorDict, onLog, timeouts = {}) {
  const t = {
    navigation: 15000,
    action: 5000,
    fallback: 3000,
    networkIdle: 5000,
    ...timeouts,
  };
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

    try {
      await executeStep(page, step, selectorDict, t);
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
    } catch (err) {
      lastError = err;
      onLog(`     ✕ Step ${step.stepNumber}: ${step.action} → ${step.target} — ${err.message.slice(0, 100)}`);

      const learned = getLearnedSelector(page.url(), step.target, step.action);
      if (learned) {
        onLog(`     🧠 Self-Learning: using cached fix "${learned.corrected_selector}"`);
        try {
          await executeAction(page, {
            action: step.action,
            selector: learned.corrected_selector,
            value: step.value || '',
            url: step.value || step.target,
            key: step.value || step.target,
          }, t);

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
            fixedSelector: learned.corrected_selector,
          });
          onLog(`     ✓ Step ${step.stepNumber}: FIXED (Cache) → ${learned.corrected_selector}`);
          continue;
        } catch (cacheErr) {
          onLog(`     ⚠ Cached fix failed. Falling back to AI stepFixer...`);
        }
      }

      const fixResult = await runStepFixer({
        failedStep: step,
        error: err.message,
        scenario,
        page,
      }, onLog);

      if (fixResult.correctedStep && !fixResult.shouldSkip) {
        onLog(`     ↻ Step ${step.stepNumber}: retrying with fixed selector…`);
        try {
          const fixedSelector = fixResult.correctedStep.selector;

          saveLearnedSelector(page.url(), step.target, step.action, fixedSelector);

          await executeAction(page, {
            action: step.action,
            selector: fixedSelector,
            value: step.value || '',
            url: step.value || step.target,
            key: step.value || step.target,
          }, t);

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
        } catch (retryErr) {
          lastError = retryErr;
          onLog(`     ✕ Step ${step.stepNumber}: retry also failed — ${retryErr.message.slice(0, 100)}`);
        }
      } else {
        onLog(`     ✕ Step ${step.stepNumber}: stepFixer could not find a match`);
      }
    }

    if (succeeded) {
      if (['click', 'select', 'navigate'].includes(step.action)) {
        try {
          await page.waitForLoadState('networkidle', { timeout: t.networkIdle });
        } catch { }
        await page.waitForTimeout(500);

        try {
          const freshSnapshot = await getPageContext(page);
          const newElements = freshSnapshot?.elements || [];
          let newCount = 0;

          for (const el of newElements) {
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
        } catch { }
      } else {
        await page.waitForTimeout(200);
      }
    } else {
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

      const failCtx = await captureFailure(page);
      failureScreenshot = failCtx.screenshot;
      failureDom = failCtx.domSnapshot;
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

function assembleResults(scenarioResults, monitors) {
  const total = scenarioResults.length;
  const passedCount = scenarioResults.filter(r => r.passed).length;
  const failedCount = total - passedCount;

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

export async function runBrowserExecutor(input, config, onLog) {
  const { scenarios = [], selectorDict = {}, page } = input;
  const timeouts = config?.timeouts || {};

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

  const monitors = setupMonitors(page);

  const scenarioResults = [];

  try {
    for (let i = 0; i < scenarios.length; i++) {
      const sc = scenarios[i];
      const icon = sc.priority === 'critical' ? '🔴' : sc.priority === 'high' ? '🟠' : '🟢';
      onLog(`\n   ${icon} [${i + 1}/${scenarios.length}] ${sc.id}: ${sc.name}`);

      const result = await executeScenario(page, sc, selectorDict, onLog, timeouts);
      scenarioResults.push(result);

      const status = result.passed ? '✅ PASSED' : '❌ FAILED';
      const fixNote = result.fixesApplied > 0 ? ` (${result.fixesApplied} step${result.fixesApplied > 1 ? 's' : ''} fixed)` : '';
      onLog(`   ${status} — ${result.executedSteps}/${result.totalSteps} steps${fixNote}`);
    }
  } finally {
    monitors.stop();
  }

  const output = assembleResults(scenarioResults, monitors);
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
