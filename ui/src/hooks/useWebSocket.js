import { useRef, useState, useCallback, useEffect } from 'react';

export function useWebSocket() {
  const wsRef = useRef(null);
  const reconnectTimer = useRef(null);
  const [status, setStatus] = useState('disconnected');
  const [currentUrl, setCurrentUrl] = useState('');
  const [logs, setLogs] = useState([]);
  const [stepCount, setStepCount] = useState(0);
  const [running, setRunning] = useState(false);
  const [sessionId, setSessionId] = useState('');

  // Workspace State
  const [workspaceRoot, setWorkspaceRoot] = useState(null);
  const [fileTree, setFileTree] = useState([]);
  const [selectedFiles, setSelectedFiles] = useState([]);

  // Agent activity state — tracks per-agent progress
  // Shape: { [agentName]: { status: 'idle'|'running'|'done'|'error', logs: [], startTime, endTime } }
  const [agentActivity, setAgentActivity] = useState({});

  // Settings state
  const [settings, setSettings] = useState(null);
  const [availableProviders, setAvailableProviders] = useState([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState(false);

  const addLog = useCallback((type, icon, message) => {
    const now = new Date();
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    setLogs(prev => [...prev, { id: Date.now() + Math.random(), type, icon, message, time }]);
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return;

    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus('connected');
      addLog('system', '◈', 'Connected to agent server');
      // Request settings on connect
      ws.send(JSON.stringify({ type: 'get_settings' }));
    };

    ws.onclose = () => {
      setStatus('disconnected');
      addLog('error', '✕', 'Disconnected — reconnecting in 3s...');
      setRunning(false);
      reconnectTimer.current = setTimeout(connect, 3000);
    };

    ws.onerror = () => {
      setStatus('error');
    };

    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);

      if (msg.type === 'session_id') {
        setSessionId(msg.sessionId);
      }

      if (msg.type === 'log') {
        const t = msg.message;
        let type = 'action', icon = '→';
        if (t.startsWith('✅'))                            { type = 'success'; icon = '✓'; }
        else if (t.startsWith('❌') || t.includes('error')) { type = 'error';   icon = '✕'; }
        else if (t.startsWith('Step'))                      { type = 'action';  icon = '→'; setStepCount(prev => prev + 1); }
        else if (t.startsWith('◈'))                         { type = 'info';    icon = '◈'; }
        addLog(type, icon, t);
      }

      // ── Agent activity events ────────────────────────────────────────────
      if (msg.type === 'agent_log') {
        const { agent, message, stage, status: agentStatus } = msg;
        const now = new Date();
        const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

        // Determine log type for the flat log as well
        let type = 'info', icon = '◈';
        if (message.startsWith('✅'))                            { type = 'success'; icon = '✓'; }
        else if (message.startsWith('❌') || message.startsWith('⚠')) { type = 'error'; icon = '✕'; }

        // Add to flat log stream with agent prefix
        addLog(type, icon, `[${agent}] ${message}`);

        // Update per-agent activity
        setAgentActivity(prev => {
          const agentState = prev[agent] || { status: 'idle', logs: [], startTime: null, endTime: null };
          const newLog = { id: Date.now() + Math.random(), message, stage, time, type };

          let newStatus = agentState.status;
          let startTime = agentState.startTime;
          let endTime = agentState.endTime;

          if (agentStatus === 'started') {
            newStatus = 'running';
            startTime = Date.now();
            endTime = null;
          } else if (agentStatus === 'done') {
            newStatus = 'done';
            endTime = Date.now();
          } else if (agentStatus === 'error') {
            newStatus = 'error';
            endTime = Date.now();
          } else if (newStatus === 'idle') {
            newStatus = 'running';
            startTime = startTime || Date.now();
          }

          return {
            ...prev,
            [agent]: {
              status: newStatus,
              logs: [...agentState.logs, newLog],
              startTime,
              endTime,
            },
          };
        });
      }

      // ── Pipeline events ─────────────────────────────────────────────────
      if (msg.type === 'pipeline_start') {
        setAgentActivity({});
        setRunning(true);
        setStatus('running');
        addLog('info', '◈', `Pipeline started: ${msg.goal || ''}`);
      }

      if (msg.type === 'pipeline_done') {
        setRunning(false);
        setStatus('connected');
        addLog('success', '✓', 'Pipeline complete');
      }

      if (msg.type === 'done') {
        setRunning(false);
        setStatus('connected');
        addLog('success', '✓', 'Task complete — browser still open');
      }

      if (msg.type === 'url_changed') {
        setCurrentUrl(msg.url);
      }

      if (msg.type === 'error') {
        setRunning(false);
        setStatus('connected');
        addLog('error', '✕', msg.message);
      }

      if (msg.type === 'browser_closed') {
        setCurrentUrl('');
        addLog('system', '◈', 'Browser closed');
        setRunning(false);
      }

      // ── Workspace responses ───────────────────────────────────────────────
      if (msg.type === 'directory_tree') {
        setWorkspaceRoot(msg.rootPath);
        setFileTree(msg.tree);
        // Maybe don't clear selected files so they persist if folder matches, but for safety:
        setSelectedFiles([]);
      }

      // ── Settings responses ────────────────────────────────────────────────
      if (msg.type === 'settings') {
        setSettings(msg.settings);
        if (msg.providers) setAvailableProviders(msg.providers);
      }

      if (msg.type === 'settings_saved') {
        setSettings(msg.settings);
        if (msg.providers) setAvailableProviders(msg.providers);
        setSaving(false);
        setSaveError('');
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 3000);
      }

      if (msg.type === 'settings_error') {
        setSaving(false);
        setSaveError(msg.message);
        setTimeout(() => setSaveError(''), 5000);
      }
    };
  }, [addLog]);

  useEffect(() => {
    connect();
    return () => {
      clearTimeout(reconnectTimer.current);
      wsRef.current?.close();
    };
  }, [connect]);

  const send = useCallback((data) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(data));
      return true;
    }
    addLog('error', '✕', 'Not connected to server');
    return false;
  }, [addLog]);

  const navigate = useCallback((url) => {
    let normalizedUrl = url.trim();
    if (!/^https?:\/\//i.test(normalizedUrl)) normalizedUrl = 'http://' + normalizedUrl;
    setCurrentUrl('navigating…');
    addLog('info', '◈', `Navigating to ${normalizedUrl}`);
    send({ type: 'navigate', url: normalizedUrl });
    return normalizedUrl;
  }, [send, addLog]);

  const runAgent = useCallback((prompt) => {
    setStepCount(0);
    setRunning(true);
    setStatus('running');
    addLog('info', '◈', `Prompt: "${prompt}"`);
    addLog('system', '◈', `Files: ${selectedFiles.length} selected`);
    send({ type: 'run', prompt, selectedFiles, workspaceRoot });
  }, [send, addLog, selectedFiles, workspaceRoot]);

  const stopAgent = useCallback(() => {
    send({ type: 'stop' });
    setRunning(false);
    setStatus('connected');
    addLog('system', '◈', 'Stopped by user');
  }, [send, addLog]);

  const closeBrowser = useCallback(() => {
    send({ type: 'close' });
  }, [send]);

  const debugAnalyst = useCallback(() => {
    addLog('info', '🔍', 'Running debug analyst...');
    send({ type: 'debug_analyst', workspaceRoot, selectedFiles });
  }, [send, addLog, workspaceRoot, selectedFiles]);

  const saveSettingsWs = useCallback((newSettings) => {
    setSaving(true);
    setSaveError('');
    setSaveSuccess(false);
    send({ type: 'save_settings', settings: newSettings });
  }, [send]);

  const requestSettings = useCallback(() => {
    send({ type: 'get_settings' });
  }, [send]);

  const pickWorkspace = useCallback(() => {
    send({ type: 'pick_directory' });
  }, [send]);

  const toggleFile = useCallback((filePath) => {
    setSelectedFiles(prev => 
      prev.includes(filePath)
        ? prev.filter(p => p !== filePath)
        : [...prev, filePath]
    );
  }, []);

  return {
    status,
    currentUrl,
    logs,
    stepCount,
    running,
    sessionId,
    addLog,
    clearLogs,
    navigate,
    runAgent,
    stopAgent,
    closeBrowser,
    // Settings
    settings,
    availableProviders,
    saving,
    saveError,
    saveSuccess,
    saveSettings: saveSettingsWs,
    requestSettings,
    // Workspace
    workspaceRoot,
    fileTree,
    selectedFiles,
    pickWorkspace,
    toggleFile,
    // Agent activity
    agentActivity,
    // Debug
    debugAnalyst,
  };
}
