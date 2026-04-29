// settings.js — Load / save settings from settings.json
// Supports per-agent model configuration for the multi-agent pipeline
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS_PATH = path.join(__dirname, '..', 'settings.json');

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
  temperature: '',
};

const DEFAULT_SETTINGS = {

  api: {
    provider: process.env.API_PROVIDER || 'gemini',
    baseUrl: process.env.API_BASE_URL || '',
    apiKey: process.env.API_KEY || process.env.GEMINI_API_KEY || '',
    model: process.env.API_MODEL || process.env.GEMINI_MODEL || 'gemini-2.0-flash',
  },

  ollama: {
    host: process.env.OLLAMA_HOST || 'http://localhost:11434',
  },

  timeouts: {
    navigation: parseInt(process.env.TIMEOUT_NAV, 10) || 15000,
    action: parseInt(process.env.TIMEOUT_ACTION, 10) || 5000,
    fallback: parseInt(process.env.TIMEOUT_FALLBACK, 10) || 3000,
    networkIdle: parseInt(process.env.TIMEOUT_NETWORK_IDLE, 10) || 5000,
  },

  limits: {
    maxFileBytes: '',
    maxTotalChars: '',
  },

  agents: Object.fromEntries(AGENT_NAMES.map(name => [name, { ...DEFAULT_AGENT_CONFIG }])),
};

let _settings = null;

export async function loadSettings() {
  if (_settings) return _settings;

  try {
    const raw = await fs.readFile(SETTINGS_PATH, 'utf-8');
    const saved = JSON.parse(raw);

    _settings = {
      api: { ...DEFAULT_SETTINGS.api, ...saved.api },
      ollama: { ...DEFAULT_SETTINGS.ollama, ...saved.ollama },
      timeouts: { ...DEFAULT_SETTINGS.timeouts, ...saved.timeouts },
      limits: { ...DEFAULT_SETTINGS.limits, ...saved.limits },
      agents: {},
    };

    for (const name of AGENT_NAMES) {
      _settings.agents[name] = {
        ...DEFAULT_AGENT_CONFIG,
        ...(saved.agents?.[name] || {}),
      };
    }
  } catch {

    _settings = structuredClone(DEFAULT_SETTINGS);

    await saveSettings(_settings).catch(() => {});
  }

  return _settings;
}

export async function saveSettings(settings) {
  if (!settings) throw new Error('Invalid settings');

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
    timeouts: {
      navigation: parseInt(settings.timeouts?.navigation, 10) || DEFAULT_SETTINGS.timeouts.navigation,
      action: parseInt(settings.timeouts?.action, 10) || DEFAULT_SETTINGS.timeouts.action,
      fallback: parseInt(settings.timeouts?.fallback, 10) || DEFAULT_SETTINGS.timeouts.fallback,
      networkIdle: parseInt(settings.timeouts?.networkIdle, 10) || DEFAULT_SETTINGS.timeouts.networkIdle,
    },
    limits: {
      maxFileBytes: (settings.limits?.maxFileBytes || '').toString().trim(),
      maxTotalChars: (settings.limits?.maxTotalChars || '').toString().trim(),
    },
    agents: {},
  };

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

export function getAgentConfig(settings, agentName) {
  const global = settings.api || {};
  const agent = settings.agents?.[agentName] || {};
  const ollama = settings.ollama || {};
  const timeouts = settings.timeouts || DEFAULT_SETTINGS.timeouts;

  const provider = agent.provider || global.provider || 'gemini';

  const temperature = agent.temperature !== undefined && agent.temperature !== ''
    ? parseFloat(agent.temperature)
    : null;

  if (provider === 'ollama') {
    return {
      api: {
        provider: 'ollama',
        model: agent.model || 'qwen2.5:7b',
        baseUrl: agent.baseUrl || ollama.host || 'http://localhost:11434',
        apiKey: 'ollama',
        temperature,
      },
      timeouts,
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
    timeouts,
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

  providers.push({
    id: 'ollama',
    name: 'Ollama (Local)',
    defaultBaseUrl: 'http://localhost:11434',
    defaultModel: 'qwen2.5:7b',
  });

  return providers;
}

export { AGENT_NAMES };
