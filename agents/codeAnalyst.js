// codeAnalyst.js — Full source analysis pipeline for the AI testing agent.
//
// Pipeline (all stages mandatory — none are optional):
//   1. collectSourceFiles()   — glob source files from project root
//   2. parseWithAST()         — deterministic extraction via @babel/parser
//   3. buildAnalysisPrompt()  — feed AST output to AI (not raw source)
//   4. callAI()               — AI enriches with purpose, patterns, notes
//   5. mergeAndFinalize()     — merge AST selectors back into AI output
//   6. formatAppMapForPrompt()— produce injection string for other agents

import fs from 'fs/promises';
import path from 'path';
import { glob } from 'glob';
import * as babelParser from '@babel/parser';
import babelTraverse from '@babel/traverse';

// @babel/traverse ships as CJS with a default export quirk
const traverse = babelTraverse.default ?? babelTraverse;

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const SOURCE_EXTENSIONS = ['**/*.jsx', '**/*.tsx', '**/*.js', '**/*.ts', '**/*.vue', '**/*.svelte'];

// Directories to completely ignore
const IGNORE_DIRS = [
    'node_modules', '.git', '.next', 'dist', 'build', '.cache',
    'coverage', '.turbo', 'out', 'public', 'bill',
];

// Files that are definitely not UI — skip them to save budget for page components
const NON_UI_PATTERNS = [
    /\.service\.(ts|js)$/,       // API service files
    /\.spec\.(ts|js|tsx|jsx)$/,  // test files
    /\.test\.(ts|js|tsx|jsx)$/,  // test files
    /\.config\.(ts|js)$/,        // vite/vitest/tailwind/postcss/eslint config
    /\.d\.ts$/,                  // type declaration files
    /setup\.(ts|js)$/,           // test setup
    /formatters?\.(ts|js)$/,     // utility formatters
    /utils?\.(ts|js)$/,          // pure utility files
    /main\.(ts|js|tsx|jsx)$/,    // entry point (rarely has UI)
    /index\.(ts|js)$/,           // barrel exports
];

const MAX_AST_FILES = 60;

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 1 — File collection
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ranks files by how useful they are to the AI:
 *   0 = components/pages/views (highest — UI-heavy, what we want)
 *   1 = other src/ files that look like pages (capitalized filename)
 *   2 = router / app-level files (App.tsx, routes.tsx)
 *   3 = everything else src/
 *   4 = root-level files (config, etc.) — lowest priority
 */
function rankFile(filePath) {
    const f = filePath.replace(/\\/g, '/');
    if (/\/(components|pages|views|screens|features)\//.test(f)) return 0;
    if (/\/src\/.*\/[A-Z][^/]+\.(tsx|jsx)$/.test(f)) return 1;    // capitalized component in src
    if (/\/(App|Routes?|Router)\.(tsx?|jsx?)$/.test(f)) return 2;
    if (/\/src\//.test(f)) return 3;
    return 4;
}

async function collectSourceFiles(projectRoot, config = {}) {
    const maxFileBytesStr = config.limits?.maxFileBytes;
    const maxTotalCharsStr = config.limits?.maxTotalChars;
    const maxFileBytes = (maxFileBytesStr && maxFileBytesStr.trim() !== '') ? parseInt(maxFileBytesStr, 10) : Infinity;
    const maxTotalChars = (maxTotalCharsStr && maxTotalCharsStr.trim() !== '') ? parseInt(maxTotalCharsStr, 10) : Infinity;

    const allFiles = await glob(SOURCE_EXTENSIONS, {
        cwd: projectRoot,
        ignore: IGNORE_DIRS.map(d => `**/${d}/**`),
        absolute: true,
        nodir: true,
    });

    // Filter out known non-UI files to save budget for page components
    const filtered = allFiles.filter(f => {
        const base = path.basename(f);
        return !NON_UI_PATTERNS.some(pat => pat.test(base));
    });

    // Sort by UI relevance (components/pages first)
    filtered.sort((a, b) => rankFile(a) - rankFile(b));

    const result = [];
    let totalChars = 0;

    for (const filePath of filtered) {
        if (totalChars >= maxTotalChars) break;
        try {
            const raw = await fs.readFile(filePath, 'utf-8');
            const content = raw.length > maxFileBytes ? raw.slice(0, maxFileBytes) : raw;
            result.push({ filePath, relativePath: path.relative(projectRoot, filePath), content });
            totalChars += content.length;
        } catch {
            // unreadable — skip
        }
    }

    return result;
}


// ─────────────────────────────────────────────────────────────────────────────
// STAGE 2 — AST-based component parser
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Derives the best CSS selector for a JSX element, mirroring browser.js priority:
 * data-testid > id > aria-label > name attr
 */
function bestSelector(attrs, tag) {
    const getStr = (attrName) => {
        const attr = attrs.find(a => a.type === 'JSXAttribute' && a.name?.name === attrName);
        if (!attr?.value) return null;
        if (attr.value.type === 'StringLiteral') return attr.value.value;
        return null;
    };

    const testId = getStr('data-testid');
    if (testId) return `[data-testid="${testId}"]`;

    const id = getStr('id');
    if (id) return `#${id}`;

    const ariaLabel = getStr('aria-label');
    if (ariaLabel) return `[aria-label="${ariaLabel}"]`;

    const name = getStr('name');
    if (name && tag) return `${tag}[name="${name}"]`;

    return null;
}

/**
 * Parses a single JSX/TSX file and extracts component name, fields,
 * buttons, and route definitions deterministically from the AST.
 */
function parseFileAST(relativePath, content) {
    const result = {
        file: relativePath,
        componentName: null,
        fields: [],
        actions: [],
        routes: [],
    };

    let ast;
    try {
        ast = babelParser.parse(content, {
            sourceType: 'module',
            plugins: ['jsx', 'typescript', 'decorators-legacy', 'classProperties', 'dynamicImport'],
            errorRecovery: true,
        });
    } catch {
        return result; // unparseable — AI will read raw source as fallback
    }

    try {
        traverse(ast, {

            // Capture default export component name
            ExportDefaultDeclaration(p) {
                const decl = p.node.declaration;
                if (decl.type === 'FunctionDeclaration' && decl.id) {
                    result.componentName = decl.id.name;
                }
                if (decl.type === 'Identifier') {
                    result.componentName = decl.name;
                }
            },

            // Also capture named function declarations starting with uppercase
            FunctionDeclaration(p) {
                if (!result.componentName && p.node.id) {
                    const name = p.node.id.name;
                    if (/^[A-Z]/.test(name)) result.componentName = name;
                }
            },

            // Walk all JSX opening elements
            JSXOpeningElement(p) {
                const node = p.node;
                const rawName = node.name?.name ?? '';
                const tag = rawName.toLowerCase();
                const attrs = node.attributes ?? [];

                const getStr = (name) => {
                    const attr = attrs.find(a => a.type === 'JSXAttribute' && a.name?.name === name);
                    if (!attr?.value) return null;
                    if (attr.value.type === 'StringLiteral') return attr.value.value;
                    return null;
                };

                // ── Form fields (native + React component wrappers) ───────────────
                const fieldTags = ['input', 'textarea', 'select'];
                const fieldComponents = ['input', 'textfield', 'textarea', 'select', 'datepicker',
                  'numberinput', 'switch', 'checkbox', 'radio', 'autocomplete', 'combobox',
                  'formfield', 'formcontrol', 'timepicker', 'colorpicker', 'slider'];
                const isField = fieldTags.includes(tag) || fieldComponents.includes(tag);

                if (isField) {
                    const selector = bestSelector(attrs, rawName.toLowerCase());
                    const type = getStr('type') ?? tag;
                    const placeholder = getStr('placeholder');
                    const ariaLabel = getStr('aria-label');
                    const label = getStr('label') ?? ariaLabel ?? placeholder ?? `${rawName} field`;

                    result.fields.push({ label, selector, type });
                }

                // ── Buttons (native + React component wrappers) ───────────────────
                const buttonTags = ['button'];
                const buttonComponents = ['button', 'iconbutton', 'fab', 'loadingbutton',
                  'submitbutton', 'actionbutton', 'menuitem', 'dropdownmenuitem'];
                const isButton = buttonTags.includes(tag) ||
                  buttonComponents.includes(tag) ||
                  getStr('role') === 'button';

                if (isButton) {
                    const selector = bestSelector(attrs, 'button');
                    const ariaLabel = getStr('aria-label');

                    let text = ariaLabel;
                    if (!text) {
                        const parent = p.parentPath?.node;
                        const children = parent?.children ?? [];
                        for (const child of children) {
                            if (child.type === 'JSXText') {
                                const t = child.value.trim();
                                if (t) { text = t; break; }
                            }
                            if (child.type === 'JSXExpressionContainer' &&
                                child.expression?.type === 'StringLiteral') {
                                text = child.expression.value; break;
                            }
                        }
                    }

                    if (!text) text = getStr('label') ?? getStr('title');

                    if (selector || text) {
                        result.actions.push({
                            label: text ?? rawName,
                            selector: selector ?? (text ? `text=${text}` : null),
                        });
                    }
                }

                // ── Links as navigation ───────────────────────────────────────────
                const isLink = tag === 'a' || rawName === 'Link' || rawName === 'NavLink';
                if (isLink) {
                    const href = getStr('href') ?? getStr('to');
                    if (href && href.startsWith('/')) {
                        const linkText = getStr('aria-label') ?? getStr('title') ?? href;
                        result.actions.push({
                            label: linkText,
                            selector: bestSelector(attrs, 'a') ?? `a[href="${href}"]`,
                        });
                    }
                }

                // ── React Router / Next.js routes ─────────────────────────────────
                const compName = node.name?.name;
                if (compName === 'Route') {
                    const routePath = getStr('path') ?? getStr('href');
                    const comp = getStr('component') ?? getStr('element');
                    if (routePath) result.routes.push({ path: routePath, component: comp ?? '?' });
                }
            },
        });
    } catch {
        // traverse crashed — return what we got
    }

    // Deduplicate by selector
    const dedupeBy = (arr, key) => {
        const seen = new Set();
        return arr.filter(item => {
            const val = item[key];
            if (!val || seen.has(val)) return !val; // keep items with no selector (label-only)
            seen.add(val);
            return true;
        });
    };

    result.fields = dedupeBy(result.fields, 'selector');
    result.actions = dedupeBy(result.actions, 'selector');

    return result;
}

async function parseWithAST(files, onLog) {
    onLog('◈ Code Analyst: running AST parser…');

    const results = [];
    for (const file of files.slice(0, MAX_AST_FILES)) {
        try {
            results.push(parseFileAST(file.relativePath, file.content));
        } catch {
            results.push({ file: file.relativePath, componentName: null, fields: [], actions: [], routes: [] });
        }
    }

    const totalFields = results.reduce((s, r) => s + r.fields.length, 0);
    const totalActions = results.reduce((s, r) => s + r.actions.length, 0);
    const totalRoutes = results.reduce((s, r) => s + r.routes.length, 0);

    onLog(`◈ Code Analyst: AST → ${totalFields} fields, ${totalActions} buttons, ${totalRoutes} routes`);
    return results;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 3 — Prompt builder (raw source → AI, strict schema enforced)
// ─────────────────────────────────────────────────────────────────────────────

function buildAnalysisPrompt(files, astRoutes) {
    // Feed raw source of each page file — truncate per-file to leave room for all files
    const perFileLimit = Math.floor(180_000 / Math.max(files.length, 1));

    const sourceBlock = files
        .map(f => `=== FILE: ${f.relativePath} ===\n${f.content.slice(0, perFileLimit)}`)
        .join('\n\n');

    // Routes extracted purely by AST (reliable for Route components)
    const routeBlock = astRoutes.length
        ? astRoutes.map(r => `  ${r.path} → ${r.component}`).join('\n')
        : '  (extract from source below)';

    return `You are a senior test automation engineer analyzing a web application's source code.
Your task: extract a complete UI map so another agent can write Playwright tests.

Read every file below carefully. Extract ALL interactive elements:
- Every button (by visible text, aria-label, or role)
- Every form field (inputs, selects, textareas, date pickers, checkboxes)
- Every modal/dialog trigger and what it opens
- Every navigation link

For selectors, use this priority order (pick the FIRST that exists in the source):
  1. [data-testid="..."]  — most reliable
  2. #id                  — very reliable
  3. [aria-label="..."]   — reliable
  4. [name="..."]         — for form inputs
  5. button:has-text("...") or text=  — for buttons with visible text
  6. .classname           — last resort only

KNOWN ROUTES (from router analysis):
${routeBlock}

=== SOURCE FILES ===
${sourceBlock}

Return ONLY this exact JSON structure. No markdown fences. No explanation. No extra keys:

{
  "framework": "react",
  "language": "typescript",
  "routes": [
    {
      "path": "/products",
      "component": "Products",
      "file": "src/pages/Products.tsx"
    }
  ],
  "components": [
    {
      "name": "Products",
      "file": "src/pages/Products.tsx",
      "route": "/products",
      "purpose": "One sentence describing what this page does",
      "fields": [
        {
          "label": "Product Name",
          "selector": "input[name='name']",
          "type": "text",
          "required": true
        }
      ],
      "actions": [
        {
          "label": "Add Product",
          "selector": "button:has-text('Add Product')",
          "description": "Opens the add product modal"
        }
      ],
      "notes": "Any special behavior: dialogs, toasts, modals, confirmations, Arabic text, etc."
    }
  ],
  "customPatterns": [
    "Example: Confirmation dialogs appear before delete operations",
    "Example: Toast notifications appear bottom-right after save"
  ],
  "globalNotes": "Describe the app language (Arabic/French/English), auth approach, UI library used (shadcn, MUI, etc.), and any global patterns"
}

RULES:
- components array MUST have one entry per source file provided above
- fields array must list EVERY input/select/textarea in that page
- actions array must list EVERY button/link/trigger in that page
- selector values must be real CSS/Playwright selectors, not descriptions
- if a button text is in French or Arabic, use that exact text in the selector
- do NOT skip any page — every file must appear in components
- Return ONLY the JSON object`;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 4 — AI call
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
    const system = 'You are a code analysis expert. Return only valid JSON matching the exact schema requested. No markdown, no explanation, no extra keys.';
    // Large output needed — pages have many fields and actions
    const cfg = { ...config, api: { ...config.api, maxOutputTokens: 16000 } };

    return await adapter.ask(messages, system, null, cfg);
}

function parseAppMap(raw) {
    let clean = raw.trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '');
    const match = clean.match(/\{[\s\S]*\}/);
    if (match) clean = match[0];
    return JSON.parse(clean);
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 5 — Merge AST selectors back into AI output
// ─────────────────────────────────────────────────────────────────────────────

function mergeAndFinalize(appMap, astResults) {
    if (!appMap?.components) return appMap;

    for (const ast of astResults) {
        const comp = appMap.components.find(c =>
            c.file === ast.file || c.file?.endsWith(path.basename(ast.file))
        );
        if (!comp) continue;

        // Restore any AST selectors the AI dropped from fields
        for (const astField of ast.fields) {
            if (!astField.selector) continue;
            const existing = comp.fields?.find(f => f.label === astField.label);
            if (existing && !existing.selector) {
                existing.selector = astField.selector;
            } else if (!existing) {
                comp.fields = comp.fields ?? [];
                comp.fields.push(astField);
            }
        }

        // Restore any AST selectors the AI dropped from actions
        for (const astAction of ast.actions) {
            if (!astAction.selector) continue;
            const existing = comp.actions?.find(a => a.label === astAction.label);
            if (existing && !existing.selector) {
                existing.selector = astAction.selector;
            } else if (!existing) {
                comp.actions = comp.actions ?? [];
                comp.actions.push({ ...astAction, description: '' });
            }
        }
    }

    // Merge routes AST found that AI missed
    const aiPaths = new Set((appMap.routes ?? []).map(r => r.path));
    for (const ast of astResults) {
        for (const route of ast.routes) {
            if (!aiPaths.has(route.path)) {
                appMap.routes = appMap.routes ?? [];
                appMap.routes.push(route);
                aiPaths.add(route.path);
            }
        }
    }

    return appMap;
}

// ─────────────────────────────────────────────────────────────────────────────
// STAGE 6 — Format for agent system prompt injection
// ─────────────────────────────────────────────────────────────────────────────

export function formatAppMapForPrompt(appMap) {
    if (!appMap) return '';

    const lines = ['=== APP MAP (from source analysis) ==='];

    if (appMap.framework) lines.push(`Framework: ${appMap.framework}`);
    if (appMap.globalNotes) lines.push(`Notes: ${appMap.globalNotes}`);

    if (appMap.routes?.length) {
        lines.push('\nRoutes:');
        appMap.routes.forEach(r => lines.push(`  ${r.path} → ${r.component}${r.file ? ` (${r.file})` : ''}`));
    }

    if (appMap.components?.length) {
        lines.push('\nComponents:');
        for (const c of appMap.components) {
            lines.push(`\n  [${c.name}]${c.file ? ` — ${c.file}` : ''}`);
            if (c.purpose) lines.push(`  Purpose: ${c.purpose}`);
            if (c.fields?.length) {
                lines.push('  Fields:');
                c.fields.forEach(f => {
                    const sel = f.selector ? ` → ${f.selector}` : '';
                    lines.push(`    - ${f.label} [${f.type}]${sel}`);
                });
            }
            if (c.actions?.length) {
                lines.push('  Actions:');
                c.actions.forEach(a => {
                    const sel = a.selector ? ` [${a.selector}]` : '';
                    lines.push(`    - "${a.label}"${sel}${a.description ? `: ${a.description}` : ''}`);
                });
            }
            if (c.notes) lines.push(`  Note: ${c.notes}`);
        }
    }

    if (appMap.customPatterns?.length) {
        lines.push('\nCustom UI Patterns (follow exactly):');
        appMap.customPatterns.forEach(p => lines.push(`  • ${p}`));
    }

    if (appMap.apiRoutes?.length) {
        lines.push('\nAPI Routes:');
        appMap.apiRoutes.forEach(r => lines.push(`  ${r.method} ${r.path} — ${r.description}`));
    }

    lines.push('\n=== END APP MAP ===');
    return lines.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// Main export — orchestrates all 6 stages in order
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {string}   projectRoot   — absolute path to the user's project folder
 * @param {object}   config        — settings object (same shape as agent.js)
 * @param {function} onLog         — (string) => void
 * @param {Array}    [fileContents] — pre-read files from user selection (optional)
 * @returns {Promise<{ appMap: object|null, formatted: string }>}
 */
export async function runCodeAnalyst(projectRoot, config, onLog, fileContents) {
    onLog('◈ Code Analyst: starting analysis…');

    // Stage 1 — Use pre-read files if provided, otherwise scan the project
    let files;
    if (fileContents && fileContents.length > 0) {
        // User selected specific files — use those directly (faster + more focused)
        files = fileContents;
        onLog(`◈ Code Analyst: using ${files.length} user-selected file(s)`);
    } else {
        // Fallback: scan the project directory
        try {
            files = await collectSourceFiles(projectRoot, config);
        } catch (err) {
            throw new Error(`Failed to read project: ${err.message}`);
        }
    }

    if (files.length === 0) {
        onLog('⚠ Code Analyst: no source files found — skipping');
        return { appMap: null, formatted: '' };
    }

    const totalKB = Math.round(files.reduce((s, f) => s + f.content.length, 0) / 1024);
    onLog(`◈ Code Analyst: ${files.length} files collected (${totalKB} KB)`);

    // Stage 2 — AST: extract routes only (reliable) — skip UI extraction (unreliable for component libs)
    const astResults = await parseWithAST(files, onLog);
    const astRoutes = astResults.flatMap(r => r.routes);

    // Stage 3+4 — Feed raw source to AI with strict schema
    onLog('◈ Code Analyst: reading source with AI…');
    const prompt = buildAnalysisPrompt(files, astRoutes);

    let raw;
    try {
        raw = await callAI(prompt, config);
    } catch (err) {
        throw new Error(`Code Analyst AI call failed: ${err.message}`);
    }

    // Stage 5 — Parse and validate AI response
    let appMap;
    try {
        appMap = parseAppMap(raw);
    } catch (err) {
        onLog(`⚠ Code Analyst: could not parse AI response — ${err.message}`);
        onLog(`   Raw: ${raw.slice(0, 200)}`);
        return { appMap: null, formatted: '' };
    }

    // Merge in any AST routes the AI may have missed
    if (astRoutes.length && appMap.routes?.length === 0) {
        appMap.routes = astRoutes.map(r => ({ path: r.path, component: r.component, file: '' }));
    }

    const compCount = appMap.components?.length ?? 0;
    const totalFields = appMap.components?.reduce((s, c) => s + (c.fields?.length ?? 0), 0) ?? 0;
    const totalActions = appMap.components?.reduce((s, c) => s + (c.actions?.length ?? 0), 0) ?? 0;
    const patternCount = appMap.customPatterns?.length ?? 0;
    onLog(`✅ Code Analyst: ${compCount} components, ${totalFields} fields, ${totalActions} actions, ${patternCount} patterns`);

    // Stage 6 — Format for injection into other agents
    const formatted = formatAppMapForPrompt(appMap);

    return { appMap, formatted };
}

// Exported for debug/testing
export { 
    collectSourceFiles as _collectSourceFiles, 
    parseFileAST as _parseFileAST,
    parseWithAST as _parseWithAST,
    buildAnalysisPrompt as _buildAnalysisPrompt,
    callAI as _callAI,
    parseAppMap as _parseAppMap,
    mergeAndFinalize as _mergeAndFinalize
};