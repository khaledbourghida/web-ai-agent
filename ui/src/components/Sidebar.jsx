import React, { useState, useRef } from 'react';
import {
  Globe, Play, Square, Send, AlertCircle, FileCheck,
} from 'lucide-react';

export default function Sidebar({ running, currentUrl, onNavigate, onRun, onStop, selectedFiles }) {
  const [url, setUrl] = useState('');
  const [prompt, setPrompt] = useState('');
  const [showFileWarning, setShowFileWarning] = useState(false);
  const promptRef = useRef(null);

  const handleNavigate = () => {
    if (!url.trim()) return;
    const normalized = onNavigate(url);
    setUrl(normalized);
  };

  const handleRun = () => {
    if (!prompt.trim()) {
      promptRef.current?.focus();
      return;
    }
    if (!selectedFiles || selectedFiles.length === 0) {
      setShowFileWarning(true);
      setTimeout(() => setShowFileWarning(false), 4000);
      return;
    }
    setShowFileWarning(false);
    onRun(prompt);
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <div className="sidebar-title">Session Config</div>
      </div>

      {/* URL Section */}
      <div className="section">
        <div className="section-label">
          Target URL
          <span className="badge badge-required">REQUIRED</span>
        </div>
        <div className="input-row">
          <input
            type="text"
            className="input-field"
            placeholder="https://your-app.com/products"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleNavigate()}
            disabled={running}
          />
          <button
            className="btn btn-outline"
            onClick={handleNavigate}
            disabled={running}
          >
            <Send size={12} />
            GO
          </button>
        </div>
        <div className="url-display">
          <Globe size={12} className="url-icon" />
          {currentUrl || 'No page loaded'}
        </div>
      </div>

      {/* Selected Files Indicator */}
      <div className="section">
        <div className="section-label">
          Source Files
          <span className="badge badge-required">REQUIRED</span>
        </div>
        <div className={`files-indicator ${selectedFiles?.length > 0 ? 'has-files' : 'no-files'}`}>
          <FileCheck size={14} />
          <span>
            {selectedFiles?.length > 0
              ? `${selectedFiles.length} file${selectedFiles.length > 1 ? 's' : ''} selected`
              : 'Select page files from the tree →'
            }
          </span>
        </div>
        {selectedFiles?.length > 0 && (
          <div className="selected-files-list">
            {selectedFiles.map((f, i) => (
              <div key={i} className="selected-file-tag">
                {f.split(/[\\/]/).pop()}
              </div>
            ))}
          </div>
        )}
        {showFileWarning && (
          <div className="file-warning">
            <AlertCircle size={12} />
            Select at least one page file to analyze
          </div>
        )}
        <p className="context-hint" style={{ marginTop: 6 }}>
          Select the page file(s) where the actions will happen — e.g. <strong>Products.tsx</strong> for "create product"
        </p>
      </div>

      {/* Prompt Section */}
      <div className="prompt-section">
        <div className="section-label">
          Prompt
          <span className="badge badge-required">REQUIRED</span>
        </div>
        <textarea
          ref={promptRef}
          className="input-field"
          style={{ minHeight: 130 }}
          placeholder={'Create 10 products with random arabic names and prices between 100 and 500\n\nor\n\nClick the add button, fill the form, and save'}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleRun();
          }}
          disabled={running}
        />
        <div className="prompt-actions">
          <button
            className="btn btn-primary btn-run"
            onClick={handleRun}
            disabled={running}
          >
            <Play size={13} />
            RUN AGENT
          </button>
          <button
            className={`btn btn-danger btn-stop ${running ? 'visible' : ''}`}
            onClick={onStop}
          >
            <Square size={11} />
            STOP
          </button>
        </div>
      </div>
    </aside>
  );
}
