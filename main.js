// main.js — Electron main process
// Boots the Express + WebSocket server internally,
// then opens the UI in a native BrowserWindow.

import 'dotenv/config';
import { app, BrowserWindow, dialog } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';

// ── Server imports ───────────────────────────────────────────────────────────
import express from 'express';
import { WebSocketServer } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import { getBrowserForSession, closeBrowserForSession, getPageContext } from './server/browser.js';
import { runPipeline } from './agents/coordinator.js';
import { loadSettings, saveSettings, getAvailableProviders, getAgentConfig } from './server/settings.js';
import { getDirectoryTree } from './server/files.js';
import { runDebugAnalyst } from './tests/debug-analyst.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3001;

function startServer() {
  const expressApp = express();
  expressApp.use(express.static(path.join(__dirname, 'client')));

  const server = expressApp.listen(PORT, () => {
    console.log(`AI Agent server → http://localhost:${PORT}`);
  });

  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    const sessionId = uuidv4();
    let stopRequested = false;

    console.log(`Session started: ${sessionId}`);
    ws.send(JSON.stringify({ type: 'session_id', sessionId }));

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      // ── NAVIGATE ──────────────────────────────────────────────────────────
      if (msg.type === 'navigate') {
        try {
          const { page } = await getBrowserForSession(sessionId);
          await page.goto(msg.url, { waitUntil: 'domcontentloaded', timeout: 15000 });
          const url = page.url();
          ws.send(JSON.stringify({ type: 'url_changed', url }));
          ws.send(JSON.stringify({ type: 'log', message: `✅ Loaded: ${url}` }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'error', message: `Navigation failed: ${err.message}` }));
        }
      }

      // ── RUN PIPELINE ───────────────────────────────────────────────────────
      if (msg.type === 'run') {
        stopRequested = false;
        try {
          const { page } = await getBrowserForSession(sessionId);
          const settings = await loadSettings();

          // Capture live DOM snapshot for the selector expert
          const domSnapshot = await getPageContext(page);

          // Read content of user-selected files
          const fileContents = [];
          for (const filePath of (msg.selectedFiles || [])) {
            try {
              const fs = await import('fs/promises');
              const content = await fs.readFile(filePath, 'utf-8');
              const relativePath = msg.workspaceRoot
                ? filePath.replace(msg.workspaceRoot, '').replace(/^[\\/]/, '')
                : filePath.split(/[\\/]/).pop();
              fileContents.push({ filePath, relativePath, content });
            } catch (err) {
              // File unreadable — skip
            }
          }

          // Run the full multi-agent pipeline
          const result = await runPipeline({
            userPrompt: msg.prompt,
            filePaths: msg.selectedFiles || [],
            fileContents,
            workspaceRoot: msg.workspaceRoot || null,
            domSnapshot,
            page,
            config: settings,
            ws,
          });

          const url = page.url();
          ws.send(JSON.stringify({ type: 'url_changed', url }));
          ws.send(JSON.stringify({ type: 'done', result: { success: result.success } }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'error', message: `Pipeline error: ${err.message}` }));
        }
      }

      // ── STOP ──────────────────────────────────────────────────────────────
      if (msg.type === 'stop') {
        stopRequested = true;
      }

      // ── DEBUG ANALYST ──────────────────────────────────────────────────────
      if (msg.type === 'debug_analyst') {
        try {
          const projectRoot = msg.workspaceRoot || process.cwd();
          const settings = await loadSettings();
          const config = getAgentConfig(settings, 'codeAnalyst');

          const onLog = (message) => {
            ws.send(JSON.stringify({ type: 'agent_log', agent: 'CodeAnalyst (Test)', step: 0, message }));
          };

          ws.send(JSON.stringify({ type: 'pipeline_start', goal: 'Debug Analyst explicitly running' }));
          
          // Read user-selected files
          const fileContents = [];
          for (const filePath of (msg.selectedFiles || [])) {
            try {
              const fs = await import('fs/promises');
              const content = await fs.readFile(filePath, 'utf-8');
              const relativePath = msg.workspaceRoot
                ? filePath.replace(msg.workspaceRoot, '').replace(/^[\\/]/, '')
                : filePath.split(/[\\/]/).pop();
              fileContents.push({ filePath, relativePath, content });
            } catch (err) { }
          }

          ws.send(JSON.stringify({ type: 'agent_log', agent: 'CodeAnalyst (Test)', step: 0, message: `Running full debug execution on: ${projectRoot}` }));
          
          await runDebugAnalyst(projectRoot, config, onLog, fileContents);

          ws.send(JSON.stringify({ type: 'pipeline_done' }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'agent_log', agent: 'CodeAnalyst (Test)', step: 0, message: `Debug failed: ${err.message}` }));
          ws.send(JSON.stringify({ type: 'pipeline_done' }));
        }
      }

      // ── CLOSE ─────────────────────────────────────────────────────────────
      if (msg.type === 'close') {
        await closeBrowserForSession(sessionId);
        ws.send(JSON.stringify({ type: 'browser_closed' }));
      }

      // ── GET SETTINGS ──────────────────────────────────────────────────────
      if (msg.type === 'get_settings') {
        try {
          const settings = await loadSettings();
          const providers = await getAvailableProviders();
          ws.send(JSON.stringify({ type: 'settings', settings, providers }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'settings_error', message: err.message }));
        }
      }

      // ── SAVE SETTINGS ─────────────────────────────────────────────────────
      if (msg.type === 'save_settings') {
        try {
          const saved = await saveSettings(msg.settings);
          const providers = await getAvailableProviders();
          ws.send(JSON.stringify({ type: 'settings_saved', settings: saved, providers }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'settings_error', message: err.message }));
        }
      }

      // ── PICK DIRECTORY ─────────────────────────────────────────────────────
      if (msg.type === 'pick_directory') {
        try {
          const result = await dialog.showOpenDialog(BrowserWindow.getAllWindows()[0], {
            properties: ['openDirectory']
          });
          
          if (!result.canceled && result.filePaths.length > 0) {
            const dirPath = result.filePaths[0];
            const tree = await getDirectoryTree(dirPath);
            ws.send(JSON.stringify({ type: 'directory_tree', rootPath: dirPath, tree }));
          }
        } catch (err) {
          ws.send(JSON.stringify({ type: 'error', message: `Failed to pick directory: ${err.message}` }));
        }
      }
    });

    ws.on('close', async () => {
      console.log(`Session ended: ${sessionId}`);
      await closeBrowserForSession(sessionId);
    });
  });

  return server;
}

// ── Electron window ──────────────────────────────────────────────────────────
let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'AI Browser Agent',
    backgroundColor: '#08090b',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.loadURL(`http://localhost:${PORT}`);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  startServer();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

