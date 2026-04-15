// coordinator.js — Orchestrates the multi-agent testing pipeline
//
// Executes a fixed task DAG directly — no LLM layer deciding which tool to call.
// Each agent runs in the correct dependency order with parallel execution where possible.
//
// Pipeline DAG:
//   codeAnalyst → routeNavigator → ┬─→ selectorExpert ─┬─→ scriptWriter → browserExecutor → verifier
//                                  └─→ scenarioWriter ──┘

import path from 'path';
import { runCodeAnalyst } from './codeAnalyst.js';
import { runRouteNavigator } from './routeNavigator.js';
import { runSelectorExpert } from './selectorExpert.js';
import { runScenarioWriter } from './scenarioWriter.js';
import { runScriptWriter } from './scriptWriter.js';
import { runBrowserExecutor } from './browserExecutor.js';
import { runVerifier } from './verifier.js';
import { createAgentLogger, sendPipelineEvent } from './agentLogger.js';
import { getAgentConfig } from '../server/settings.js';

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline context — shared state across agent tasks
// ─────────────────────────────────────────────────────────────────────────────

function createPipelineContext() {
  return {
    appMap: null,
    domSnapshot: null,
    routePlan: [],
    relevantFiles: [],
    primaryRoute: null,
    selectorDict: {},
    testSuite: {},
    scenarios: [],
    scripts: [],
    executionResults: null,
    report: null,
    retries: [],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Runs the full multi-agent testing pipeline.
 * Agents are called directly in DAG order — no LLM routing layer.
 *
 * @param {object}   options
 * @param {string}   options.userPrompt   — the user's testing goal
 * @param {string[]} options.filePaths    — project files to analyze
 * @param {object}   options.domSnapshot  — from getPageContext(page)
 * @param {object}   options.page         — Playwright page object
 * @param {object}   options.config       — app settings (api provider, keys, etc.)
 * @param {WebSocket} options.ws          — WebSocket connection to the UI
 * @returns {Promise<{ report, retries, scripts, selectorDict, appMap }>}
 */
export async function runPipeline(options) {
  const { userPrompt, filePaths, fileContents, workspaceRoot, domSnapshot, page, config, ws } = options;

  // Create shared pipeline context
  const ctx = createPipelineContext();
  ctx.domSnapshot = domSnapshot; // initial snapshot (may be replaced by routeNavigator)

  // Resolve per-agent configs from settings
  const configs = {
    codeAnalyst:     getAgentConfig(config, 'codeAnalyst'),
    selectorExpert:  getAgentConfig(config, 'selectorExpert'),
    scenarioWriter:  getAgentConfig(config, 'scenarioWriter'),
    scriptWriter:    getAgentConfig(config, 'scriptWriter'),
    browserExecutor: getAgentConfig(config, 'browserExecutor'),
    verifier:        getAgentConfig(config, 'verifier'),
  };

  // Signal pipeline start to UI
  sendPipelineEvent(ws, 'pipeline_start', { goal: userPrompt });
  const coordinatorLog = createAgentLogger('Coordinator', ws, 0);
  coordinatorLog.started('Pipeline starting — 7 agents, 7 tasks');

  try {
    // ── STAGE 1: Analyze Source Code ────────────────────────────────────────
    const logAnalyst = createAgentLogger('Code Analyst', ws, 1);
    logAnalyst.started();
    const projectRoot = workspaceRoot || (filePaths.length ? path.dirname(filePaths[0]) : process.cwd());
    const analystResult = await runCodeAnalyst(projectRoot, configs.codeAnalyst, logAnalyst, fileContents);
    ctx.appMap = analystResult.appMap;
    logAnalyst.done(`Extracted ${ctx.appMap?.components?.length || 0} components`);

    // ── STAGE 2: Route Navigation ──────────────────────────────────────────
    //   Resolves which page(s) to test, navigates browser, captures fresh snapshot.
    const logNavigator = createAgentLogger('Route Navigator', ws, 2);
    logNavigator.started();
    const navResult = await runRouteNavigator({
      appMap: ctx.appMap,
      userPrompt,
      page,
    }, logNavigator);

    ctx.routePlan = navResult.routePlan;
    ctx.relevantFiles = navResult.relevantFiles;
    ctx.primaryRoute = navResult.primaryRoute;

    // Replace the initial snapshot with the fresh one from the correct page
    if (navResult.domSnapshot) {
      ctx.domSnapshot = navResult.domSnapshot;
    }
    logNavigator.done(
      ctx.primaryRoute
        ? `Navigated to ${ctx.primaryRoute} — ${ctx.domSnapshot?.elements?.length || 0} elements`
        : 'No matching route — using current page'
    );

    // ── STAGE 3: Selectors + Scenarios (parallel) ──────────────────────────
    //   Now runs with the CORRECT DOM snapshot from the target page.
    const logSelector = createAgentLogger('Selector Expert', ws, 3);
    const logScenario = createAgentLogger('Scenario Writer', ws, 4);
    logSelector.started();
    logScenario.started();

    const [selectorResult, scenarioResult] = await Promise.all([
      runSelectorExpert({
        appMap: ctx.appMap,
        domSnapshot: ctx.domSnapshot,  // ← fresh snapshot from correct page
      }, configs.selectorExpert, logSelector),

      runScenarioWriter({
        appMap: ctx.appMap,
        userPrompt,
      }, configs.scenarioWriter, logScenario),
    ]);

    ctx.selectorDict = selectorResult.selectors;
    logSelector.done(`${selectorResult.stats.total} selectors verified`);

    ctx.testSuite = scenarioResult.testSuite;
    ctx.scenarios = scenarioResult.scenarios;
    logScenario.done(`${scenarioResult.scenarios.length} scenarios generated`);

    // ── STAGE 4: Generate Scripts ──────────────────────────────────────────
    const logScript = createAgentLogger('Script Writer', ws, 5);
    logScript.started();
    const scriptResult = await runScriptWriter({
      selectorDict: ctx.selectorDict,
      scenarios: ctx.scenarios,
      testSuite: ctx.testSuite,
    }, configs.scriptWriter, logScript);
    ctx.scripts = scriptResult.scripts;
    logScript.done(`${scriptResult.stats.totalTests} tests in ${scriptResult.stats.fileCount} files`);

    // ── STAGE 5: Execute Tests ─────────────────────────────────────────────
    const logExecutor = createAgentLogger('Browser Executor', ws, 6);
    logExecutor.started();
    const execResult = await runBrowserExecutor({
      scenarios: ctx.scenarios,
      selectorDict: ctx.selectorDict,
      page,
    }, configs.browserExecutor, logExecutor);
    ctx.executionResults = execResult;
    logExecutor.done(`${execResult.summary.passed}/${execResult.summary.total} passed`);

    // ── STAGE 6: Verify & Report ───────────────────────────────────────────
    const logVerifier = createAgentLogger('Verifier', ws, 7);
    logVerifier.started();
    const verifyResult = await runVerifier({
      executionResults: ctx.executionResults,
    }, configs.verifier, logVerifier);
    ctx.report = verifyResult.report;
    ctx.retries = verifyResult.retries;
    logVerifier.done(`Report complete — ${verifyResult.report?.summary?.passRate || 0}% pass rate`);

    // ── Pipeline complete ──────────────────────────────────────────────────
    coordinatorLog.done('Pipeline complete — success');

    sendPipelineEvent(ws, 'pipeline_done', { success: true });

    return {
      success: true,
      report: ctx.report,
      retries: ctx.retries,
      scripts: ctx.scripts,
      selectorDict: ctx.selectorDict,
      appMap: ctx.appMap,
      executionResults: ctx.executionResults,
    };

  } catch (err) {
    coordinatorLog.error(`Pipeline failed: ${err.message}`);
    sendPipelineEvent(ws, 'pipeline_done', { success: false, error: err.message });

    return {
      success: false,
      error: err.message,
      report: ctx.report,
      retries: ctx.retries,
      scripts: ctx.scripts,
      selectorDict: ctx.selectorDict,
      appMap: ctx.appMap,
      executionResults: ctx.executionResults,
    };
  }
}
