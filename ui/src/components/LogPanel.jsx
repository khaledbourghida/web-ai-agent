import React, { useRef, useEffect } from 'react';
import {
  Terminal, Trash2, X, Hexagon,
  CheckCircle2, XCircle, ArrowRight, Info, Settings2,
} from 'lucide-react';
import AgentActivityPanel from './AgentActivityPanel';

function escHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const LOG_ICONS = {
  info:    <Info size={11} />,
  action:  <ArrowRight size={11} />,
  success: <CheckCircle2 size={11} />,
  error:   <XCircle size={11} />,
  system:  <Settings2 size={11} />,
};

export default function LogPanel({ logs, running, onClear, onCloseBrowser, agentActivity }) {
  const logEndRef = useRef(null);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  return (
    <main className="log-panel">
      <div className="log-header">
        <span className="log-title">
          <Terminal size={12} />
          Agent Log
        </span>
        {logs.length > 0 && (
          <span className="log-count">{logs.length}</span>
        )}
        <span className="log-header-spacer" />
        <div className="log-actions">
          <button className="btn btn-ghost" onClick={onClear}>
            <Trash2 size={11} />
            Clear
          </button>
          <button className="btn btn-danger" onClick={onCloseBrowser} style={{ fontSize: 10, padding: '4px 10px' }}>
            <X size={11} />
            Close Browser
          </button>
        </div>
      </div>

      <div className="progress-bar">
        <div className={`progress-fill ${running ? 'indeterminate' : ''}`} />
      </div>

      <div className="log-content">
        <AgentActivityPanel agentActivity={agentActivity || {}} />

        {logs.length === 0 ? (
          <div className="log-empty">
            <div className="log-empty-icon">
              <Hexagon size={24} />
            </div>
            <p className="log-empty-text">
              <strong>Open a URL</strong> · describe your app · type a prompt · <strong>run the agent</strong>
            </p>
          </div>
        ) : (
          <>
            {logs.map((entry) => (
              <div key={entry.id} className={`log-entry ${entry.type}`}>
                <span className="log-time">{entry.time}</span>
                <span className="log-icon-wrap">
                  {LOG_ICONS[entry.type] || <ArrowRight size={11} />}
                </span>
                <span
                  className="log-msg"
                  dangerouslySetInnerHTML={{ __html: escHtml(entry.message) }}
                />
              </div>
            ))}
            <div ref={logEndRef} />
          </>
        )}
      </div>
    </main>
  );
}

