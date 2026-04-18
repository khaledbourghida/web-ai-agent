// coordinator.js — Orchestrates the multi-agent testing pipeline
//
// Executes a fixed task DAG directly — no LLM layer deciding which tool to call.
//
// Pipeline DAG:
//   codeAnalyst → ┬─→ routeNavigator (nav + fresh DOM) ─→ selectorExpert
//                 └─→ scenarioWriter                    ─┘
//                                                        → scriptWriter → browserExecutor → verifier

import path from 'path';
import crypto from 'crypto';
import fs from 'fs/promises';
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
// AppMap cache — skip codeAnalyst if files haven't changed
// ─────────────────────────────────────────────────────────────────────────────

const appMapCache = new Map(); // key: hash of file contents → value: { appMap, formatted }

function computeFileHash(fileContents) {
  if (!fileContents?.length) return null;
  const hash = crypto.createHash('md5');
  for (const f of fileContents) {
    hash.update(f.filePath || '');
    hash.update(f.content || '');
  }
  return hash.digest('hex');
}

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

export async function runPipeline(options) {
  const { userPrompt, filePaths, fileContents, workspaceRoot, domSnapshot, page, config, ws } = options;

  const ctx = createPipelineContext();
  ctx.domSnapshot = domSnapshot;

  const configs = {
    codeAnalyst:     getAgentConfig(config, 'codeAnalyst'),
    selectorExpert:  getAgentConfig(config, 'selectorExpert'),
    scenarioWriter:  getAgentConfig(config, 'scenarioWriter'),
    scriptWriter:    getAgentConfig(config, 'scriptWriter'),
    browserExecutor: getAgentConfig(config, 'browserExecutor'),
    verifier:        getAgentConfig(config, 'verifier'),
  };

  sendPipelineEvent(ws, 'pipeline_start', { goal: userPrompt });
  const coordinatorLog = createAgentLogger('Coordinator', ws, 0);
  coordinatorLog.started('Pipeline starting');

  try {
    // ── STAGE 1: Analyze Source Code (with cache) ──────────────────────────
    const logAnalyst = createAgentLogger('Code Analyst', ws, 1);
    logAnalyst.started();
    const projectRoot = workspaceRoot || (filePaths.length ? path.dirname(filePaths[0]) : process.cwd());

    // Check cache
    const fileHash = computeFileHash(fileContents);
    const cached = fileHash ? appMapCache.get(fileHash) : null;

    if (cached) {
      ctx.appMap = cached.appMap;
      logAnalyst.done(`Cache hit — ${ctx.appMap?.components?.length || 0} components (skipped analysis)`);
    } else {
      const analystResult = await runCodeAnalyst(projectRoot, configs.codeAnalyst, logAnalyst, fileContents);
      ctx.appMap = analystResult.appMap;
      if (fileHash) appMapCache.set(fileHash, { appMap: ctx.appMap, formatted: analystResult.formatted });
      logAnalyst.done(`Extracted ${ctx.appMap?.components?.length || 0} components`);
    }

    // ── STAGE 2: Route Nav + Scenario Writer (PARALLEL) ────────────────────
    //   Both only need appMap. routeNavigator also navigates the browser.
    //   After routeNavigator finishes, we run selectorExpert with the fresh DOM.
    const logNavigator = createAgentLogger('Route Navigator', ws, 2);
    const logScenario = createAgentLogger('Scenario Writer', ws, 3);
    logNavigator.started();
    logScenario.started();

    const [navResult, scenarioResult] = await Promise.all([
      runRouteNavigator({
        appMap: ctx.appMap,
        userPrompt,
        page,
      }, logNavigator),

      runScenarioWriter({
        appMap: ctx.appMap,
        userPrompt,
      }, configs.scenarioWriter, logScenario),
    ]);

    // Process routeNavigator results
    ctx.routePlan = navResult.routePlan;
    ctx.relevantFiles = navResult.relevantFiles;
    ctx.primaryRoute = navResult.primaryRoute;
    if (navResult.domSnapshot) ctx.domSnapshot = navResult.domSnapshot;
    logNavigator.done(
      ctx.primaryRoute
        ? `Navigated to ${ctx.primaryRoute} — ${ctx.domSnapshot?.elements?.length || 0} elements`
        : 'No matching route — using current page'
    );

    // Process scenarioWriter results
    ctx.testSuite = scenarioResult.testSuite;
    ctx.scenarios = scenarioResult.scenarios;
    logScenario.done(`${scenarioResult.scenarios.length} scenarios generated`);

    // ── STAGE 3: Selector Expert (uses fresh DOM from routeNavigator) ──────
    const logSelector = createAgentLogger('Selector Expert', ws, 4);
    logSelector.started();
    const selectorResult = await runSelectorExpert({
      appMap: ctx.appMap,
      domSnapshot: ctx.domSnapshot,
    }, configs.selectorExpert, logSelector);
    ctx.selectorDict = selectorResult.selectors;
    logSelector.done(`${selectorResult.stats.total} selectors verified`);

    // ── STAGE 4: Generate Scripts ──────────────────────────────────────────
    const logScript = createAgentLogger('Script Writer', ws, 5);
    logScript.started();
    const scriptResult = await runScriptWriter({
      selectorDict: ctx.selectorDict,
      scenarios: ctx.scenarios,
      testSuite: ctx.testSuite,
    }, configs.scriptWriter, logScript);
    ctx.scripts = scriptResult.scripts;

    // Save the generated scripts to the workspace
    if (ctx.scripts.length > 0) {
      try {
        const outDir = path.join(projectRoot, 'codeAnalyst_output', 'playwright_scripts');
        await fs.mkdir(outDir, { recursive: true });
        for (const script of ctx.scripts) {
          if (script.filename && script.code) {
            await fs.writeFile(path.join(outDir, script.filename), script.code, 'utf-8');
          }
        }
        logScript.done(`${scriptResult.stats.totalTests} tests across ${scriptResult.stats.fileCount} files (Saved to ${outDir})`);
      } catch (err) {
        logScript.error(`Failed to write scripts to disk: ${err.message}`);
        logScript.done(`${scriptResult.stats.totalTests} tests in ${scriptResult.stats.fileCount} files (File save failed)`);
      }
    } else {
      logScript.done(`0 tests generated`);
    }

    // ── STAGE 5: Execute Tests (with stepFixer retry) ──────────────────────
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
