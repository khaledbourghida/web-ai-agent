import React, { useState, useRef, useEffect } from 'react';
import {
  Bot, ChevronDown, ChevronRight,
  CheckCircle2, XCircle, Loader, Clock,
  FileSearch, Target, FileText, Code2, Play, ClipboardCheck, Cpu,
} from 'lucide-react';

const AGENT_META = {
  'Code Analyst':      { icon: FileSearch,     color: '#a78bfa' },
  'Selector Expert':   { icon: Target,         color: '#00e5b8' },
  'Scenario Writer':   { icon: FileText,       color: '#ffb84d' },
  'Script Writer':     { icon: Code2,          color: '#5cadff' },
  'Browser Executor':  { icon: Play,           color: '#ff5c7c' },
  'Verifier':          { icon: ClipboardCheck,  color: '#00e5b8' },
  'Coordinator':       { icon: Cpu,            color: '#e1e7ef' },
};

const STATUS_ICONS = {
  idle:    <Clock size={12} />,
  running: <Loader size={12} className="spin" />,
  done:    <CheckCircle2 size={12} />,
  error:   <XCircle size={12} />,
};

const STATUS_COLORS = {
  idle:    'var(--text-muted)',
  running: 'var(--amber)',
  done:    'var(--accent)',
  error:   'var(--red)',
};

function AgentSection({ name, data }) {
  const [expanded, setExpanded] = useState(data.status === 'running');
  const logEndRef = useRef(null);
  const meta = AGENT_META[name] || { icon: Bot, color: 'var(--text-muted)' };
  const AgentIcon = meta.icon;

  // Auto-expand when agent starts running
  useEffect(() => {
    if (data.status === 'running') setExpanded(true);
  }, [data.status]);

  // Auto-scroll within agent section
  useEffect(() => {
    if (expanded && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [data.logs.length, expanded]);

  const elapsed = data.startTime
    ? ((data.endTime || Date.now()) - data.startTime) / 1000
    : 0;

  return (
    <div className={`agent-section agent-${data.status}`}>
      <div 
        className="agent-section-header"
        onClick={() => setExpanded(!expanded)}
      >
        <span className="agent-expand-icon">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
        <span className="agent-icon" style={{ color: meta.color }}>
          <AgentIcon size={14} />
        </span>
        <span className="agent-name">{name}</span>
        <span className="agent-status-pill" style={{ color: STATUS_COLORS[data.status] }}>
          {STATUS_ICONS[data.status]}
          <span>{data.status}</span>
        </span>
        {elapsed > 0 && (
          <span className="agent-elapsed">{elapsed.toFixed(1)}s</span>
        )}
        <span className="agent-log-count">{data.logs.length}</span>
      </div>
      
      {expanded && data.logs.length > 0 && (
        <div className="agent-section-logs">
          {data.logs.map(log => (
            <div key={log.id} className={`agent-log-entry agent-log-${log.type}`}>
              <span className="agent-log-time">{log.time}</span>
              <span className="agent-log-msg">{log.message}</span>
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      )}
    </div>
  );
}

export default function AgentActivityPanel({ agentActivity }) {
  const agentNames = Object.keys(agentActivity);
  const hasActivity = agentNames.length > 0;

  // Pipeline progress summary
  const running = agentNames.filter(n => agentActivity[n].status === 'running').length;
  const done = agentNames.filter(n => agentActivity[n].status === 'done').length;
  const errors = agentNames.filter(n => agentActivity[n].status === 'error').length;

  if (!hasActivity) return null;

  return (
    <div className="agent-activity-panel">
      <div className="agent-activity-header">
        <Bot size={12} />
        <span>Agent Pipeline</span>
        <span className="agent-activity-summary">
          {running > 0 && <span className="agent-summary-running">{running} running</span>}
          {done > 0 && <span className="agent-summary-done">{done} done</span>}
          {errors > 0 && <span className="agent-summary-error">{errors} failed</span>}
        </span>
      </div>
      <div className="agent-activity-list">
        {agentNames.map(name => (
          <AgentSection key={name} name={name} data={agentActivity[name]} />
        ))}
      </div>
    </div>
  );
}
