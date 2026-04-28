// settings.js — Load / save settings from settings.json
// Supports per-agent model configuration for the multi-agent pipeline
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS_PATH = path.join(__dirname, '..', 'settings.json');

// The 6 agents in the pipeline + their default models
const AGENT_NAMES = [
  'codeAnalyst',
  'selectorExpert',
  'scenarioWriter',
  'scriptWriter',
  'browserExecutor',
  'verifier',
];

const DEFAULT_AGENT_CONFIG = {
  provider: 'gemini',
  model: 'gemini-2.0-flash',
  baseUrl: '',
  apiKey: '',
  temperature: '',  // empty = use provider default (0.1)
};

const DEFAULT_SETTINGS = {
  // Global API key + provider (used as fallback for agents without their own)
  api: {
    provider: process.env.API_PROVIDER || 'gemini',
    baseUrl: process.env.API_BASE_URL || '',
    apiKey: process.env.API_KEY || process.env.GEMINI_API_KEY || '',
    model: process.env.API_MODEL || process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  },
  // Ollama settings (used when an agent's provider is set to 'ollama')
  ollama: {
    host: process.env.OLLAMA_HOST || 'http://localhost:11434',
  },
  // Global memory limits inside CodeAnalyst (empty = Infinity)
  limits: {
    maxFileBytes: '',
    maxTotalChars: '',
  },
  // Per-agent model overrides (empty = use global api settings)
  agents: Object.fromEntries(AGENT_NAMES.map(name => [name, { ...DEFAULT_AGENT_CONFIG }])),
};

// In-memory cache
let _settings = null;

export async function loadSettings() {
  if (_settings) return _settings;

  try {
    const raw = await fs.readFile(SETTINGS_PATH, 'utf-8');
    const saved = JSON.parse(raw);
    // Merge with defaults to handle missing fields after upgrades
    _settings = {
      api: { ...DEFAULT_SETTINGS.api, ...saved.api },
      ollama: { ...DEFAULT_SETTINGS.ollama, ...saved.ollama },
      limits: { ...DEFAULT_SETTINGS.limits, ...saved.limits },
      agents: {},
    };
    // Merge per-agent configs
    for (const name of AGENT_NAMES) {
      _settings.agents[name] = {
        ...DEFAULT_AGENT_CONFIG,
        ...(saved.agents?.[name] || {}),
      };
    }
  } catch {
    // File doesn't exist or is corrupt — use defaults
    _settings = structuredClone(DEFAULT_SETTINGS);
    // Persist defaults so user has a starting point
    await saveSettings(_settings).catch(() => {});
  }

  return _settings;
}

export async function saveSettings(settings) {
  if (!settings) throw new Error('Invalid settings');

  // Sanitize global API
  const clean = {
    api: {
      provider: (settings.api?.provider || DEFAULT_SETTINGS.api.provider).trim(),
      baseUrl: (settings.api?.baseUrl || '').trim(),
      apiKey: (settings.api?.apiKey || '').trim(),
      model: (settings.api?.model || DEFAULT_SETTINGS.api.model).trim(),
    },
    ollama: {
      host: (settings.ollama?.host || DEFAULT_SETTINGS.ollama.host).trim(),
    },
    limits: {
      maxFileBytes: (settings.limits?.maxFileBytes || '').toString().trim(),
      maxTotalChars: (settings.limits?.maxTotalChars || '').toString().trim(),
    },
    agents: {},
  };

  // Sanitize per-agent configs
  for (const name of AGENT_NAMES) {
    const agent = settings.agents?.[name] || {};
    clean.agents[name] = {
      provider: (agent.provider || clean.api.provider).trim(),
      model: (agent.model || clean.api.model).trim(),
      baseUrl: (agent.baseUrl || '').trim(),
      apiKey: (agent.apiKey || '').trim(),
      temperature: agent.temperature !== undefined && agent.temperature !== '' ? String(agent.temperature).trim() : '',
    };
  }

  await fs.writeFile(SETTINGS_PATH, JSON.stringify(clean, null, 2), 'utf-8');
  _settings = clean;
  return clean;
}

/**
 * Resolves the effective config for a specific agent.
 * Falls back to global API settings for any field the agent doesn't override.
 */
export function getAgentConfig(settings, agentName) {
  const global = settings.api || {};
  const agent = settings.agents?.[agentName] || {};
  const ollama = settings.ollama || {};

  const provider = agent.provider || global.provider || 'gemini';

  // Parse temperature: empty string or undefined → null (let provider use its default)
  const temperature = agent.temperature !== undefined && agent.temperature !== ''
    ? parseFloat(agent.temperature)
    : null;

  // If provider is ollama, use ollama host as baseUrl
  if (provider === 'ollama') {
    return {
      api: {
        provider: 'ollama',
        model: agent.model || 'qwen2.5:7b',
        baseUrl: agent.baseUrl || ollama.host || 'http://localhost:11434',
        apiKey: 'ollama',
        temperature,
      },
    };
  }

  return {
    api: {
      provider,
      model: agent.model || global.model || 'gemini-2.0-flash',
      baseUrl: agent.baseUrl || global.baseUrl || '',
      apiKey: agent.apiKey || global.apiKey || '',
      temperature,
    },
  };
}

export function getDefaultSettings() {
  return structuredClone(DEFAULT_SETTINGS);
}

export async function getAvailableProviders() {
  const apiDir = path.join(__dirname, '..', 'api');
  const files = await fs.readdir(apiDir);
  const providers = [];

  for (const file of files) {
    if (file.endsWith('.js')) {
      try {
        const module = await import(`../api/${file}`);
        if (module.default && module.default.id) {
          providers.push({
            id: module.default.id,
            name: module.default.name,
            defaultBaseUrl: module.default.defaultBaseUrl,
            defaultModel: module.default.defaultModel
          });
        }
      } catch (err) {
        console.error(`Failed to load provider ${file}:`, err);
      }
    }
  }

  // Add ollama as a virtual provider
  providers.push({
    id: 'ollama',
    name: 'Ollama (Local)',
    defaultBaseUrl: 'http://localhost:11434',
    defaultModel: 'qwen2.5:7b',
  });

  return providers;
}

export { AGENT_NAMES };
