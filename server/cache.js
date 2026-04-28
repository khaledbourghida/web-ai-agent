import Database from 'better-sqlite3';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';

const DB_PATH = path.join(process.cwd(), 'codeAnalyst_output', 'cache.db');
let db;

function getDb() {
  if (!db) {
    // Ensure the directory exists
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    initTables();
  }
  return db;
}

function initTables() {
  getDb().exec(`
    CREATE TABLE IF NOT EXISTS llm_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cache_key TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_hash TEXT NOT NULL,
      response TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      hit_count INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_llm_provider ON llm_cache(provider, model);

    CREATE TABLE IF NOT EXISTS ast_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content_hash TEXT NOT NULL UNIQUE,
      ast_json TEXT NOT NULL,
      created_at INTEGER DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS appmap_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      files_hash TEXT NOT NULL UNIQUE,
      appmap_json TEXT NOT NULL,
      formatted TEXT NOT NULL,
      component_count INTEGER,
      field_count INTEGER,
      action_count INTEGER,
      created_at INTEGER DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS scenario_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dom_hash TEXT NOT NULL,
      prompt_hash TEXT NOT NULL,
      appmap_hash TEXT NOT NULL,
      scenarios_json TEXT NOT NULL,
      test_suite_json TEXT,
      screenshot_path TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(dom_hash, prompt_hash)
    );

    CREATE TABLE IF NOT EXISTS selector_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dom_hash TEXT NOT NULL UNIQUE,
      appmap_hash TEXT NOT NULL,
      selector_dict_json TEXT NOT NULL,
      unresolved_json TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS script_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scenario_hash TEXT NOT NULL,
      selector_hash TEXT NOT NULL,
      scripts_json TEXT NOT NULL,
      created_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(scenario_hash, selector_hash)
    );

    CREATE TABLE IF NOT EXISTS learned_selectors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_url_pattern TEXT NOT NULL,
      user_intent TEXT,
      original_target TEXT NOT NULL,
      corrected_selector TEXT NOT NULL,
      corrected_target TEXT,
      action_type TEXT NOT NULL,
      confidence REAL DEFAULT 1.0,
      hit_count INTEGER DEFAULT 1,
      last_used INTEGER DEFAULT (unixepoch()),
      UNIQUE(page_url_pattern, original_target, action_type)
    );
  `);
}

// ── Tier 2: LLM Response Cache ──────────────────────────────────────────────

export function hashPrompt(provider, model, prompt) {
  return crypto.createHash('sha256')
    .update(`${provider}:${model}:${prompt}`)
    .digest('hex');
}

export function getCachedLLM(cacheKey) {
  const row = getDb().prepare(
    'SELECT response, input_tokens, output_tokens FROM llm_cache WHERE cache_key = ?'
  ).get(cacheKey);
  
  if (row) {
    getDb().prepare('UPDATE llm_cache SET hit_count = hit_count + 1 WHERE cache_key = ?')
      .run(cacheKey);
    return row.response;
  }
  return null;
}

export function setCachedLLM(cacheKey, provider, model, promptHash, response, inputTokens = 0, outputTokens = 0) {
  getDb().prepare(`
    INSERT OR REPLACE INTO llm_cache 
    (cache_key, provider, model, prompt_hash, response, input_tokens, output_tokens)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(cacheKey, provider, model, promptHash, response, inputTokens, outputTokens);
}

// ── Tier 3: AppMap Cache ────────────────────────────────────────────────────

export function hashFiles(fileContents) {
  const hash = crypto.createHash('md5');
  for (const f of (fileContents || [])) {
    hash.update(f.filePath || '').update(f.content || '');
  }
  return hash.digest('hex');
}

export function getCachedAppMap(filesHash) {
  const row = getDb().prepare('SELECT appmap_json, formatted FROM appmap_cache WHERE files_hash = ?')
    .get(filesHash);
  if (row) return { appMap: JSON.parse(row.appmap_json), formatted: row.formatted };
  return null;
}

export function setCachedAppMap(filesHash, appMap, formatted) {
  getDb().prepare(`
    INSERT OR REPLACE INTO appmap_cache 
    (files_hash, appmap_json, formatted, component_count, field_count, action_count)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(filesHash, JSON.stringify(appMap), formatted,
    appMap?.components?.length || 0,
    appMap?.components?.reduce((s,c) => s + (c.fields?.length||0), 0) || 0,
    appMap?.components?.reduce((s,c) => s + (c.actions?.length||0), 0) || 0
  );
}

// ── Tier 3: AST Cache ───────────────────────────────────────────────────────

export function getCachedAST(contentHash) {
  const row = getDb().prepare('SELECT ast_json FROM ast_cache WHERE content_hash = ?').get(contentHash);
  return row ? JSON.parse(row.ast_json) : null;
}

export function setCachedAST(contentHash, astResult) {
  getDb().prepare('INSERT OR REPLACE INTO ast_cache (content_hash, ast_json) VALUES (?, ?)')
    .run(contentHash, JSON.stringify(astResult));
}

// ── Tier 3: Scenario Cache ──────────────────────────────────────────────────

export function hashDOM(domSnapshot) {
  if (!domSnapshot?.elements) return 'no-dom';
  const sig = domSnapshot.elements.map(e => 
    `${e.tag}:${e.role}:${e.selector}:${e.text?.slice(0,20)}:${e.placeholder?.slice(0,20)}`
  ).join('|');
  return crypto.createHash('sha256').update(domSnapshot.url || '').update(sig).digest('hex');
}

export function getCachedScenario(domHash, promptHash) {
  const row = getDb().prepare(
    'SELECT scenarios_json, test_suite_json FROM scenario_cache WHERE dom_hash = ? AND prompt_hash = ?'
  ).get(domHash, promptHash);
  if (row) return { scenarios: JSON.parse(row.scenarios_json), testSuite: JSON.parse(row.test_suite_json) };
  return null;
}

export function setCachedScenario(domHash, promptHash, appmapHash, scenarios, testSuite) {
  getDb().prepare(`
    INSERT OR REPLACE INTO scenario_cache 
    (dom_hash, prompt_hash, appmap_hash, scenarios_json, test_suite_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(domHash, promptHash, appmapHash, JSON.stringify(scenarios), JSON.stringify(testSuite));
}

// ── Tier 3: Selector Cache ──────────────────────────────────────────────────

export function getCachedSelectorDict(domHash, appmapHash) {
  const row = getDb().prepare(
    'SELECT selector_dict_json, unresolved_json FROM selector_cache WHERE dom_hash = ? AND appmap_hash = ?'
  ).get(domHash, appmapHash);
  if (row) return { 
    selectors: JSON.parse(row.selector_dict_json), 
    unresolved: JSON.parse(row.unresolved_json || '[]') 
  };
  return null;
}

export function setCachedSelectorDict(domHash, appmapHash, selectors, unresolved) {
  getDb().prepare(`
    INSERT OR REPLACE INTO selector_cache 
    (dom_hash, appmap_hash, selector_dict_json, unresolved_json)
    VALUES (?, ?, ?, ?)
  `).run(domHash, appmapHash, JSON.stringify(selectors), JSON.stringify(unresolved));
}

// ── Tier 3: Script Cache ────────────────────────────────────────────────────

export function hashObject(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

export function getCachedScript(scenarioHash, selectorHash) {
  const row = getDb().prepare(
    'SELECT scripts_json FROM script_cache WHERE scenario_hash = ? AND selector_hash = ?'
  ).get(scenarioHash, selectorHash);
  if (row) return { scripts: JSON.parse(row.scripts_json) };
  return null;
}

export function setCachedScript(scenarioHash, selectorHash, scripts) {
  getDb().prepare(`
    INSERT OR REPLACE INTO script_cache 
    (scenario_hash, selector_hash, scripts_json)
    VALUES (?, ?, ?)
  `).run(scenarioHash, selectorHash, JSON.stringify(scripts));
}

// ── Tier 4: Self-Learning (stepFixer memory) ────────────────────────────────

export function getLearnedSelector(pageUrl, originalTarget, actionType) {
  if (!pageUrl) return null;
  const pattern = pageUrl.replace(/https?:\/\/[^/]+/, ''); // Strip origin
  const row = getDb().prepare(`
    SELECT corrected_selector, corrected_target, confidence, hit_count 
    FROM learned_selectors 
    WHERE page_url_pattern = ? AND original_target = ? AND action_type = ?
  `).get(pattern, originalTarget, actionType);
  
  if (row && row.confidence > 0.3) {
    getDb().prepare(`
      UPDATE learned_selectors 
      SET hit_count = hit_count + 1, last_used = unixepoch()
      WHERE page_url_pattern = ? AND original_target = ? AND action_type = ?
    `).run(pattern, originalTarget, actionType);
    return row;
  }
  return null;
}

export function saveLearnedSelector(pageUrl, originalTarget, actionType, correctedSelector, correctedTarget = null) {
  if (!pageUrl) return;
  const pattern = pageUrl.replace(/https?:\/\/[^/]+/, '');
  getDb().prepare(`
    INSERT INTO learned_selectors 
    (page_url_pattern, original_target, action_type, corrected_selector, corrected_target)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(page_url_pattern, original_target, action_type) 
    DO UPDATE SET 
      corrected_selector = excluded.corrected_selector,
      corrected_target = excluded.corrected_target,
      confidence = MIN(1.0, learned_selectors.confidence + 0.1),
      hit_count = learned_selectors.hit_count + 1,
      last_used = unixepoch()
  `).run(pattern, originalTarget, actionType, correctedSelector, correctedTarget);
}

// Decay confidence for stale corrections
export function decayLearnedSelectors() {
  getDb().prepare(`
    UPDATE learned_selectors 
    SET confidence = confidence * 0.95 
    WHERE last_used < unixepoch() - 2592000
  `).run(); // 30 days
}
