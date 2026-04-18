import React, { useState, useEffect } from 'react';
import {
  X, Settings, Save, Loader2,
  CheckCircle2, AlertTriangle, Eye, EyeOff,
  FileSearch, Target, FileText, Code2, Play, ClipboardCheck, ChevronDown, ChevronRight,
} from 'lucide-react';

const AGENTS = [
  { key: 'codeAnalyst',     label: 'Code Analyst',      icon: FileSearch,    desc: 'Analyzes source code' },
  { key: 'selectorExpert',  label: 'Selector Expert',   icon: Target,        desc: 'Verifies DOM selectors' },
  { key: 'scenarioWriter',  label: 'Scenario Writer',   icon: FileText,      desc: 'Generates test scenarios' },
  { key: 'scriptWriter',    label: 'Script Writer',     icon: Code2,         desc: 'Writes Playwright scripts' },
  { key: 'browserExecutor', label: 'Browser Executor',  icon: Play,          desc: 'Runs tests in browser' },
  { key: 'verifier',        label: 'Verifier',          icon: ClipboardCheck,desc: 'Analyzes results' },
];

function AgentConfigRow({ agent, config, providers, onChange, globalConfig }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = agent.icon;
  const isCustom = config.provider !== globalConfig.provider || config.model !== globalConfig.model;

  return (
    <div className={`agent-config-row ${isCustom ? 'custom' : ''}`}>
      <div className="agent-config-header" onClick={() => setExpanded(!expanded)}>
        <span className="agent-config-expand">
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        </span>
        <span className="agent-config-icon" style={{ color: isCustom ? 'var(--amber)' : 'var(--text-muted)' }}>
          <Icon size={13} />
        </span>
        <span className="agent-config-name">{agent.label}</span>
        <span className="agent-config-model">{config.model || globalConfig.model}</span>
        {isCustom && <span className="agent-config-badge">custom</span>}
      </div>

      {expanded && (
        <div className="agent-config-fields">
          <div className="field-group">
            <label className="field-label-sm">Provider</label>
            <select
              className="input-field"
              value={config.provider || ''}
              onChange={e => onChange(agent.key, 'provider', e.target.value)}
              style={{ backgroundColor: 'var(--bg-base)' }}
            >
              {providers?.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          <div className="field-group">
            <label className="field-label-sm">Model</label>
            <input
              type="text"
              className="input-field"
              placeholder={globalConfig.model || 'gemini-2.0-flash'}
              value={config.model || ''}
              onChange={e => onChange(agent.key, 'model', e.target.value)}
            />
          </div>
          <div className="field-group">
            <label className="field-label-sm">API Key <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(blank = use global)</span></label>
            <input
              type="password"
              className="input-field"
              placeholder="Leave blank to use global key"
              value={config.apiKey || ''}
              onChange={e => onChange(agent.key, 'apiKey', e.target.value)}
            />
          </div>
          <div className="field-group">
            <label className="field-label-sm">Base URL <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
            <input
              type="text"
              className="input-field"
              placeholder="For Ollama: http://localhost:11434"
              value={config.baseUrl || ''}
              onChange={e => onChange(agent.key, 'baseUrl', e.target.value)}
            />
          </div>
          <button
            className="btn btn-ghost"
            style={{ marginTop: 4, fontSize: 10 }}
            onClick={() => {
              onChange(agent.key, 'provider', globalConfig.provider);
              onChange(agent.key, 'model', globalConfig.model);
              onChange(agent.key, 'apiKey', '');
              onChange(agent.key, 'baseUrl', '');
            }}
          >
            Reset to global defaults
          </button>
        </div>
      )}
    </div>
  );
}

export default function SettingsModal({ open, onClose, settings, availableProviders, onSave, saving, saveError, saveSuccess }) {
  const [local, setLocal] = useState(null);
  const [showApiKey, setShowApiKey] = useState(false);

  // Sync local state when settings arrive or modal opens
  useEffect(() => {
    if (settings && open) {
      setLocal(structuredClone(settings));
      setShowApiKey(false);
    }
  }, [settings, open]);

  if (!open || !local) return null;

  const update = (path, value) => {
    setLocal(prev => {
      const next = structuredClone(prev);
      const keys = path.split('.');
      let obj = next;
      for (let i = 0; i < keys.length - 1; i++) obj = obj[keys[i]];
      obj[keys[keys.length - 1]] = value;
      return next;
    });
  };

  const updateAgent = (agentKey, field, value) => {
    setLocal(prev => {
      const next = structuredClone(prev);
      if (!next.agents) next.agents = {};
      if (!next.agents[agentKey]) next.agents[agentKey] = {};
      next.agents[agentKey][field] = value;
      return next;
    });
  };

  const handleSave = () => {
    onSave(local);
  };

  const globalConfig = local.api || {};

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-container modal-wide" onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="modal-header">
          <div className="modal-title">
            <Settings size={16} />
            Settings
          </div>
          <button className="btn-icon" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {/* Global API */}
          <div className="settings-section">
            <div className="section-label" style={{ marginBottom: 12 }}>
              Global Defaults
              <span className="section-sublabel">Agents inherit these unless overridden below</span>
            </div>

            <div className="field-group">
              <label className="field-label-sm">Provider</label>
              <select
                className="input-field"
                value={local.api?.provider || 'gemini'}
                onChange={e => {
                  const newProviderId = e.target.value;
                  const p = availableProviders?.find(x => x.id === newProviderId);
                  setLocal(prev => {
                    const next = structuredClone(prev);
                    next.api.provider = newProviderId;
                    if (p) {
                      next.api.baseUrl = p.defaultBaseUrl || '';
                      next.api.model = p.defaultModel || '';
                    }
                    return next;
                  });
                }}
                style={{ backgroundColor: 'var(--bg-base)' }}
              >
                {availableProviders?.map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>

            <div className="settings-row">
              <div className="field-group field-half">
                <label className="field-label-sm">Model</label>
                <input
                  type="text"
                  className="input-field"
                  placeholder="gemini-2.0-flash"
                  value={local.api?.model || ''}
                  onChange={e => update('api.model', e.target.value)}
                />
              </div>
              <div className="field-group field-half">
                <label className="field-label-sm">API Key</label>
                <div className="input-row">
                  <input
                    type={showApiKey ? 'text' : 'password'}
                    className="input-field"
                    placeholder="From .env if empty"
                    value={local.api?.apiKey || ''}
                    onChange={e => update('api.apiKey', e.target.value)}
                  />
                  <button
                    className="btn-icon"
                    onClick={() => setShowApiKey(!showApiKey)}
                    title={showApiKey ? 'Hide' : 'Show'}
                  >
                    {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>
            </div>

            <div className="field-group">
              <label className="field-label-sm">Ollama Host <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(for agents using Ollama)</span></label>
              <input
                type="text"
                className="input-field"
                placeholder="http://localhost:11434"
                value={local.ollama?.host || ''}
                onChange={e => update('ollama.host', e.target.value)}
              />
            </div>
          </div>

          {/* Analysis Context Limits */}
          <div className="settings-section">
            <div className="section-label" style={{ marginBottom: 12 }}>
              Analysis Context Limits
              <span className="section-sublabel">Limits for Code Analyst source collection</span>
            </div>

            <div className="settings-row">
              <div className="field-group field-half">
                <label className="field-label-sm">Max Bytes per File</label>
                <input
                  type="number"
                  className="input-field"
                  placeholder="No limit (Default)"
                  value={local.limits?.maxFileBytes || ''}
                  onChange={e => update('limits.maxFileBytes', e.target.value)}
                />
              </div>
              <div className="field-group field-half">
                <label className="field-label-sm">Max Total Characters</label>
                <input
                  type="number"
                  className="input-field"
                  placeholder="No limit (Default)"
                  value={local.limits?.maxTotalChars || ''}
                  onChange={e => update('limits.maxTotalChars', e.target.value)}
                />
              </div>
            </div>
          </div>

          {/* Per-agent config */}
          <div className="settings-section">
            <div className="section-label" style={{ marginBottom: 12 }}>
              Per-Agent Models
              <span className="section-sublabel">Click an agent to assign a different model</span>
            </div>

            <div className="agent-config-list">
              {AGENTS.map(agent => (
                <AgentConfigRow
                  key={agent.key}
                  agent={agent}
                  config={local.agents?.[agent.key] || {}}
                  providers={availableProviders}
                  onChange={updateAgent}
                  globalConfig={globalConfig}
                />
              ))}
            </div>
          </div>

          {/* Error / Success feedback */}
          {saveError && (
            <div className="settings-feedback error">
              <AlertTriangle size={14} />
              {saveError}
            </div>
          )}
          {saveSuccess && (
            <div className="settings-feedback success">
              <CheckCircle2 size={14} />
              Settings saved successfully
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="modal-footer">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
            {saving ? 'Saving…' : 'Save Settings'}
          </button>
        </div>
      </div>
    </div>
  );
}
