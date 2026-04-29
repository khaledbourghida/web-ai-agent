import React from 'react';
import { Bot, Zap, Settings, Bug } from 'lucide-react';
import logoPng from '../assets/logo.png';

export default function Topbar({ status, stepCount, running, onOpenSettings, onDebugAnalyst }) {
  const statusLabels = {
    disconnected: 'Disconnected',
    connected: 'Ready',
    running: 'Running',
    error: 'Error',
  };

  return (
    <header className="topbar">
      <div className="logo">
        <img src={logoPng} alt="Specter Logo" style={{ width: 36, height: 36, marginRight: 8, filter: 'drop-shadow(0 0 8px rgba(192, 132, 252, 0.4))' }} />
        <span className="logo-text">
          SPECTER
        </span>
      </div>

      <div className="topbar-divider" />

      <div className={`status-pill ${status}`}>
        <span className="status-dot" />
        {statusLabels[status] || status}
      </div>

      <span className="topbar-spacer" />

      {running && stepCount > 0 && (
        <span className="step-counter">
          <Zap size={10} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 4 }} />
          Step {stepCount}
        </span>
      )}

      <button className="btn-icon debug-btn" onClick={onDebugAnalyst} title="Debug Analyst">
        <Bug size={16} />
      </button>

      <button className="btn-icon settings-btn" onClick={onOpenSettings} title="Settings">
        <Settings size={16} />
      </button>
    </header>
  );
}
