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
import { runStatePreparer } from './statePreparer.js';
import { runSelectorExpert } from './selectorExpert.js';
import { runScenarioWriter } from './scenarioWriter.js';
import { runScriptWriter } from './scriptWriter.js';
import { runBrowserExecutor } from './browserExecutor.js';
import { runVerifier } from './verifier.js';
import { createAgentLogger, sendPipelineEvent } from './agentLogger.js';
import { getAgentConfig } from '../server/settings.js';
import { getPageSnapshot } from '../server/browser.js';
import { 
  hashFiles, getCachedAppMap, setCachedAppMap,
  hashDOM, getCachedScenario, setCachedScenario,
  getCachedSelectorDict, setCachedSelectorDict,
  hashObject, getCachedScript, setCachedScript,
  decayLearnedSelectors
} from '../server/cache.js';

// ─────────────────────────────────────────────────────────────────────────────
// AppMap hash helper
// ─────────────────────────────────────────────────────────────────────────────

function computeFileHash(fileContents) {
  return hashFiles(fileContents);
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
  
  // Run maintenance once
  try {
    decayLearnedSelectors();
  } catch (err) {
    console.error('Failed to decay learned selectors:', err);
  }

  try {
    // ── STAGE 1: Analyze Source Code (with cache) ──────────────────────────
    const logAnalyst = createAgentLogger('Code Analyst', ws, 1);
    logAnalyst.started();
    const projectRoot = workspaceRoot || (filePaths.length ? path.dirname(filePaths[0]) : process.cwd());

    // Check cache
    const fileHash = computeFileHash(fileContents);
    const cachedAppMap = fileHash ? getCachedAppMap(fileHash) : null;

    if (cachedAppMap) {
      ctx.appMap = cachedAppMap.appMap;
      logAnalyst.done(`Cache hit — ${ctx.appMap?.components?.length || 0} components (skipped analysis)`);
    } else {
      const analystResult = await runCodeAnalyst(projectRoot, configs.codeAnalyst, logAnalyst, fileContents);
      ctx.appMap = analystResult.appMap;
      if (fileHash) setCachedAppMap(fileHash, ctx.appMap, analystResult.formatted);
      logAnalyst.done(`Extracted ${ctx.appMap?.components?.length || 0} components`);
    }

    // ── STAGE 2: Route Navigator (Navigates to the correct page) ───────────
    const logNavigator = createAgentLogger('Route Navigator', ws, 2);
    logNavigator.started();

    const navResult = await runRouteNavigator({
      appMap: ctx.appMap,
      userPrompt,
      page,
    }, logNavigator);

    // Process routeNavigator results
    ctx.routePlan = navResult.routePlan;
    ctx.relevantFiles = navResult.relevantFiles;
    ctx.primaryRoute = navResult.primaryRoute;
    if (navResult.domSnapshot) ctx.domSnapshot = navResult.domSnapshot;
    logNavigator.done(
      ctx.primaryRoute
        ? `Navigated to ${ctx.primaryRoute}`
        : 'No matching route — using current page'
    );

    // ── STAGE 2.5: State Preparer + Rich Snapshot (Open Modals) ────────────
    const logPreparer = createAgentLogger('State Preparer', ws, 3);
    logPreparer.started();
    
    // We pass scenarioWriter's config to statePreparer so it uses the same AI model
    await runStatePreparer({
      userPrompt,
      domSnapshot: ctx.domSnapshot,
      page,
    }, configs.scenarioWriter, logPreparer);

    logPreparer.done('Capturing live DOM and screenshot…');

    // Take the rich snapshot (DOM + Screenshot) of the prepared state
    const richSnapshot = await getPageSnapshot(page);
    ctx.domSnapshot = richSnapshot.pageContext; // Update to the post-click DOM
    const screenshotB64 = richSnapshot.screenshot;
    
    logPreparer.done(`Ready — ${ctx.domSnapshot?.elements?.length || 0} elements captured`);

    // ── STAGE 3: Scenario Writer (Uses Live DOM + Screenshot) ──────────────
    const logScenario = createAgentLogger('Scenario Writer', ws, 4);
    logScenario.started();

    const domHash = hashDOM(ctx.domSnapshot);
    const promptHash = crypto.createHash('sha256').update(userPrompt).digest('hex');
    const cachedScenario = getCachedScenario(domHash, promptHash);

    if (cachedScenario) {
      logScenario.done(`Cache hit — ${cachedScenario.scenarios.length} scenarios`);
      ctx.scenarios = cachedScenario.scenarios;
      ctx.testSuite = cachedScenario.testSuite;
    } else {
      const scenarioResult = await runScenarioWriter({
        appMap: ctx.appMap,
        userPrompt,
        domSnapshot: ctx.domSnapshot,
        screenshotB64: screenshotB64,
      }, configs.scenarioWriter, logScenario);

      ctx.testSuite = scenarioResult.testSuite;
      ctx.scenarios = scenarioResult.scenarios;
      
      const appmapHash = fileHash || 'no-appmap';
      setCachedScenario(domHash, promptHash, appmapHash, ctx.scenarios, ctx.testSuite);
      logScenario.done(`${ctx.scenarios.length} scenarios generated`);
    }

    // ── STAGE 4: Selector Expert (uses fresh DOM from State Preparer) ──────
    const logSelector = createAgentLogger('Selector Expert', ws, 5);
    logSelector.started();
    
    const appmapHash = fileHash || 'no-appmap';
    const cachedSelectors = getCachedSelectorDict(domHash, appmapHash);
    
    if (cachedSelectors) {
      ctx.selectorDict = cachedSelectors.selectors;
      logSelector.done(`Cache hit — ${Object.keys(cachedSelectors.selectors).length} selectors`);
    } else {
      const selectorResult = await runSelectorExpert({
        appMap: ctx.appMap,
        domSnapshot: ctx.domSnapshot,
      }, configs.selectorExpert, logSelector);
      
      ctx.selectorDict = selectorResult.selectors;
      setCachedSelectorDict(domHash, appmapHash, ctx.selectorDict, selectorResult.unresolved);
      logSelector.done(`${selectorResult.stats.total} selectors verified`);
    }

    // ── STAGE 5: Generate Scripts ──────────────────────────────────────────
    const logScript = createAgentLogger('Script Writer', ws, 6);
    logScript.started();
    
    const scenarioHash = hashObject(ctx.scenarios);
    const selectorHash = hashObject(ctx.selectorDict);
    const cachedScript = getCachedScript(scenarioHash, selectorHash);
    
    let scriptStats = { totalTests: 0, fileCount: 0 };
    
    if (cachedScript) {
      ctx.scripts = cachedScript.scripts;
      scriptStats.totalTests = ctx.scripts.length;
      scriptStats.fileCount = ctx.scripts.filter(s => s.filename).length;
      logScript.done(`Cache hit — ${scriptStats.totalTests} scripts`);
    } else {
      const scriptResult = await runScriptWriter({
        selectorDict: ctx.selectorDict,
        scenarios: ctx.scenarios,
        testSuite: ctx.testSuite,
      }, configs.scriptWriter, logScript);
      
      ctx.scripts = scriptResult.scripts;
      scriptStats = scriptResult.stats;
      setCachedScript(scenarioHash, selectorHash, ctx.scripts);
    }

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
        if (!cachedScript) logScript.done(`${scriptStats.totalTests} tests across ${scriptStats.fileCount} files (Saved to ${outDir})`);
      } catch (err) {
        logScript.error(`Failed to write scripts to disk: ${err.message}`);
        if (!cachedScript) logScript.done(`${scriptStats.totalTests} tests in ${scriptStats.fileCount} files (File save failed)`);
      }
    } else {
      if (!cachedScript) logScript.done(`0 tests generated`);
    }

    // ── STAGE 6: Execute Tests (with stepFixer retry) ──────────────────────
    const logExecutor = createAgentLogger('Browser Executor', ws, 7);
    logExecutor.started();
    const execResult = await runBrowserExecutor({
      scenarios: ctx.scenarios,
      selectorDict: ctx.selectorDict,
      page,
    }, configs.browserExecutor, logExecutor);
    ctx.executionResults = execResult;
    logExecutor.done(`${execResult.summary.passed}/${execResult.summary.total} passed`);

    // ── STAGE 6b: Patch saved scripts with execution learnings ─────────────
    // If stepFixer corrected any selectors during execution, update the saved
    // Playwright scripts so CI gets tested, working code.
    const fixedSelectors = [];
    for (const sc of execResult.scenarios || []) {
      for (const step of sc.stepResults || []) {
        if (step.fixed && step.fixedSelector && step.target) {
          fixedSelectors.push({ originalTarget: step.target, fixedSelector: step.fixedSelector });
        }
      }
    }

    if (fixedSelectors.length > 0 && ctx.scripts.length > 0) {
      const logPatch = createAgentLogger('Script Patcher', ws, 7);
      logPatch.started();
      let patchCount = 0;
      try {
        const outDir = path.join(projectRoot, 'codeAnalyst_output', 'playwright_scripts');
        for (const script of ctx.scripts) {
          if (!script.filename || !script.code) continue;
          let patched = script.code;
          for (const { originalTarget, fixedSelector } of fixedSelectors) {
            // Replace text= fallback selectors that match the original target
            const textSelPattern = `text=${originalTarget}`;
            if (patched.includes(textSelPattern)) {
              patched = patched.split(textSelPattern).join(fixedSelector);
              patchCount++;
            }
            // Also replace quoted target references used in getByText()
            const getByTextPattern = `getByText('${originalTarget}')`;
            if (patched.includes(getByTextPattern)) {
              patched = patched.split(getByTextPattern).join(`locator('${fixedSelector}')`);
              patchCount++;
            }
          }
          if (patched !== script.code) {
            script.code = patched; // Update in-memory too
            await fs.writeFile(path.join(outDir, script.filename), patched, 'utf-8');
          }
        }
        logPatch.done(`${patchCount} selector(s) patched across saved scripts`);
      } catch (err) {
        logPatch.error(`Script patching failed: ${err.message}`);
      }
    }

    // ── STAGE 7: Verify & Report ───────────────────────────────────────────
    const logVerifier = createAgentLogger('Verifier', ws, 8);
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
