import React, { useState } from 'react';
import Topbar from './components/Topbar';
import Sidebar from './components/Sidebar';
import LogPanel from './components/LogPanel';
import WorkspacePanel from './components/WorkspacePanel';
import SettingsModal from './components/SettingsModal';
import { useWebSocket } from './hooks/useWebSocket';

export default function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);

  const {
    status,
    currentUrl,
    logs,
    stepCount,
    running,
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
    saveSettings,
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
  } = useWebSocket();

  const handleOpenSettings = () => {
    requestSettings();
    setSettingsOpen(true);
  };

  const handleCloseSettings = () => {
    setSettingsOpen(false);
  };

  return (
    <div className="app-shell">
      <Topbar
        status={status}
        stepCount={stepCount}
        running={running}
        onOpenSettings={handleOpenSettings}
        onDebugAnalyst={debugAnalyst}
      />
      <div className="app-main">
        <Sidebar
          running={running}
          currentUrl={currentUrl}
          selectedFiles={selectedFiles}
          onNavigate={navigate}
          onRun={runAgent}
          onStop={stopAgent}
        />
        <LogPanel
          logs={logs}
          running={running}
          onClear={clearLogs}
          onCloseBrowser={closeBrowser}
          agentActivity={agentActivity}
        />
        <WorkspacePanel 
          workspaceRoot={workspaceRoot}
          fileTree={fileTree}
          selectedFiles={selectedFiles}
          onPickWorkspace={pickWorkspace}
          onToggleFile={toggleFile}
        />
      </div>

      <SettingsModal
        open={settingsOpen}
        onClose={handleCloseSettings}
        settings={settings}
        availableProviders={availableProviders}
        onSave={saveSettings}
        saving={saving}
        saveError={saveError}
        saveSuccess={saveSuccess}
      />
    </div>
  );
}
