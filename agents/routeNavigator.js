// routeNavigator.js — Resolves relevant routes and navigates the browser
//
// Input:  appMap (from codeAnalyst) + user prompt + page (Playwright)
// Output: ordered route plan, relevant files, fresh DOM snapshot
//
// Sits between codeAnalyst and the parallel stage (selectorExpert + scenarioWriter):
//   codeAnalyst → routeNavigator → (selectorExpert + scenarioWriter) → ...
//
// Solves the problem where domSnapshot was captured on the wrong page.
// After this agent runs, the browser is on the correct page and the
// DOM snapshot reflects the actual page the tests will interact with.

import { getPageContext } from '../server/browser.js';

function resolveRoutes(userPrompt, appMap) {
  if (!appMap?.routes?.length && !appMap?.components?.length) return [];

  const promptLower = userPrompt.toLowerCase().trim();
  const promptWords = promptLower.split(/\s+/).filter(w => w.length > 2);

  const scored = [];

  for (const route of (appMap.routes || [])) {
    let score = 0;
    const routePath = (route.path || '').toLowerCase();
    const component = (route.component || '').toLowerCase();
    const file = (route.file || '').toLowerCase();

    if (routePath === '*' || routePath === '/') continue;

    const routeSegments = routePath.replace(/^\//, '').split('/');
    for (const seg of routeSegments) {
      if (seg.startsWith(':')) continue;
      for (const pw of promptWords) {
        if (seg.includes(pw) || pw.includes(seg)) score += 10;
      }
    }

    for (const pw of promptWords) {
      if (component.includes(pw)) score += 8;
    }

    for (const pw of promptWords) {
      if (file.includes(pw)) score += 5;
    }

    if (score > 0) {
      scored.push({ route: route.path, component: route.component, file: route.file, score });
    }
  }

  for (const comp of (appMap.components || [])) {
    const compRoute = comp.route || '';
    const compName = (comp.name || '').toLowerCase();
    const compFile = (comp.file || '').toLowerCase();
    const compPurpose = (comp.purpose || '').toLowerCase();

    if (compRoute && scored.some(s => s.route === compRoute)) continue;

    let score = 0;

    for (const pw of promptWords) {
      if (compName.includes(pw)) score += 10;
      if (compPurpose.includes(pw)) score += 6;
      if (compFile.includes(pw)) score += 5;
      if (compRoute.replace(/^\//, '').includes(pw)) score += 10;
    }

    if (score > 0 && compRoute) {
      scored.push({ route: compRoute, component: comp.name, file: comp.file, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  return scored;
}

async function navigateToRoute(page, route, onLog, timeouts = {}) {
  const t = {
    navigation: 15000,
    networkIdle: 5000,
    ...timeouts,
  };
  const currentUrl = new URL(page.url());
  let targetUrl;

  if (route.startsWith('http')) {
    targetUrl = route;
  } else {

    targetUrl = `${currentUrl.origin}${route.startsWith('/') ? '' : '/'}${route}`;
  }

  onLog(`◈ Route Navigator: navigating to ${targetUrl}`);

  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: t.navigation });

  try {
    await page.waitForLoadState('networkidle', { timeout: t.networkIdle });
  } catch {  }

  await page.waitForTimeout(800);

  onLog(`✓ Route Navigator: arrived at ${page.url()}`);
}

async function captureFreshSnapshot(page, onLog) {
  const snapshot = await getPageContext(page);
  const elementCount = snapshot?.elements?.length || 0;
  onLog(`◈ Route Navigator: captured ${elementCount} DOM elements on ${page.url()}`);
  return snapshot;
}

function identifyRelevantFiles(routePlan, appMap) {
  const files = [];

  for (const entry of routePlan) {

    if (entry.file) files.push(entry.file);

    for (const comp of (appMap.components || [])) {
      if (comp.route === entry.route || comp.file === entry.file) {
        if (comp.file && !files.includes(comp.file)) files.push(comp.file);
      }
    }
  }

  return files;
}

export async function runRouteNavigator(input, onLog) {
  const { appMap, userPrompt, page, config } = input;
  const timeouts = config?.timeouts || {};

  onLog(`◈ Route Navigator: analyzing prompt "${userPrompt.slice(0, 60)}…"`);

  const routePlan = resolveRoutes(userPrompt, appMap);

  if (routePlan.length === 0) {
    onLog('⚠ Route Navigator: no matching routes found — staying on current page');
    const domSnapshot = await captureFreshSnapshot(page, onLog);
    return {
      routePlan: [],
      relevantFiles: [],
      domSnapshot,
      primaryRoute: null,
    };
  }

  onLog(`◈ Route Navigator: ${routePlan.length} relevant route(s) found:`);
  for (const entry of routePlan) {
    onLog(`   ${entry.route} → ${entry.component || '?'} (${entry.file || '?'}) [score: ${entry.score}]`);
  }

  const primaryRoute = routePlan[0].route;
  await navigateToRoute(page, primaryRoute, onLog, timeouts);

  const domSnapshot = await captureFreshSnapshot(page, onLog);

  const relevantFiles = identifyRelevantFiles(routePlan, appMap);
  onLog(`◈ Route Navigator: ${relevantFiles.length} relevant file(s): ${relevantFiles.join(', ')}`);

  onLog(`✅ Route Navigator: ready — browser on ${primaryRoute}, ${domSnapshot?.elements?.length || 0} elements captured`);

  return {
    routePlan,
    relevantFiles,
    domSnapshot,
    primaryRoute,
  };
}
