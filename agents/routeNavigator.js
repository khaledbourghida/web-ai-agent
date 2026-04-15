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

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — Route resolution (no AI needed — deterministic matching)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Scores each route + component by relevance to the user's prompt.
 * Returns an ordered list of { route, component, file, score }.
 */
function resolveRoutes(userPrompt, appMap) {
  if (!appMap?.routes?.length && !appMap?.components?.length) return [];

  const promptLower = userPrompt.toLowerCase().trim();
  const promptWords = promptLower.split(/\s+/).filter(w => w.length > 2);

  const scored = [];

  // Score routes from appMap.routes
  for (const route of (appMap.routes || [])) {
    let score = 0;
    const routePath = (route.path || '').toLowerCase();
    const component = (route.component || '').toLowerCase();
    const file = (route.file || '').toLowerCase();

    // Skip catch-all and root routes (low signal)
    if (routePath === '*' || routePath === '/') continue;

    // Direct route path match (e.g., "product" matches "/products")
    const routeSegments = routePath.replace(/^\//, '').split('/');
    for (const seg of routeSegments) {
      if (seg.startsWith(':')) continue; // skip params
      for (const pw of promptWords) {
        if (seg.includes(pw) || pw.includes(seg)) score += 10;
      }
    }

    // Component name match
    for (const pw of promptWords) {
      if (component.includes(pw)) score += 8;
    }

    // File path match
    for (const pw of promptWords) {
      if (file.includes(pw)) score += 5;
    }

    if (score > 0) {
      scored.push({ route: route.path, component: route.component, file: route.file, score });
    }
  }

  // Also score components (they have 'route' field from codeAnalyst AI output)
  for (const comp of (appMap.components || [])) {
    const compRoute = comp.route || '';
    const compName = (comp.name || '').toLowerCase();
    const compFile = (comp.file || '').toLowerCase();
    const compPurpose = (comp.purpose || '').toLowerCase();

    // Skip if this route is already scored from appMap.routes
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

  // Sort by score descending
  scored.sort((a, b) => b.score - a.score);

  return scored;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 2 — Navigate browser to the target page
// ─────────────────────────────────────────────────────────────────────────────

async function navigateToRoute(page, route, onLog) {
  const currentUrl = new URL(page.url());
  let targetUrl;

  if (route.startsWith('http')) {
    targetUrl = route;
  } else {
    // Relative path — prepend origin
    targetUrl = `${currentUrl.origin}${route.startsWith('/') ? '' : '/'}${route}`;
  }

  onLog(`◈ Route Navigator: navigating to ${targetUrl}`);

  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });

  // Wait for full render (React hydration, data loading)
  try {
    await page.waitForLoadState('networkidle', { timeout: 5000 });
  } catch { /* non-fatal — some apps have long-polling */ }

  // Extra settle time for animations/transitions
  await page.waitForTimeout(800);

  onLog(`✓ Route Navigator: arrived at ${page.url()}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 3 — Capture fresh DOM snapshot on the correct page
// ─────────────────────────────────────────────────────────────────────────────

async function captureFreshSnapshot(page, onLog) {
  const snapshot = await getPageContext(page);
  const elementCount = snapshot?.elements?.length || 0;
  onLog(`◈ Route Navigator: captured ${elementCount} DOM elements on ${page.url()}`);
  return snapshot;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 4 — Identify relevant source files for downstream agents
// ─────────────────────────────────────────────────────────────────────────────

function identifyRelevantFiles(routePlan, appMap) {
  const files = [];

  for (const entry of routePlan) {
    // From the route plan entry itself
    if (entry.file) files.push(entry.file);

    // From appMap.components matching this route
    for (const comp of (appMap.components || [])) {
      if (comp.route === entry.route || comp.file === entry.file) {
        if (comp.file && !files.includes(comp.file)) files.push(comp.file);
      }
    }
  }

  return files;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {object}   input
 * @param {object}   input.appMap      — from codeAnalyst
 * @param {string}   input.userPrompt  — the user's testing goal
 * @param {object}   input.page        — Playwright page object
 * @param {function} onLog             — (string) => void
 * @returns {Promise<{ routePlan, relevantFiles, domSnapshot, primaryRoute }>}
 */
export async function runRouteNavigator(input, onLog) {
  const { appMap, userPrompt, page } = input;

  onLog(`◈ Route Navigator: analyzing prompt "${userPrompt.slice(0, 60)}…"`);

  // Stage 1 — Resolve routes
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

  // Stage 2 — Navigate to the primary (highest-scored) route
  const primaryRoute = routePlan[0].route;
  await navigateToRoute(page, primaryRoute, onLog);

  // Stage 3 — Capture fresh DOM snapshot on the correct page
  const domSnapshot = await captureFreshSnapshot(page, onLog);

  // Stage 4 — Identify relevant source files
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
