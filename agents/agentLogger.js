// agentLogger.js — Creates structured onLog wrappers for each agent
//
// Usage: const onLog = createAgentLogger('Code Analyst', ws);
//        onLog('scanning files...');             // sends { type: 'agent_log', agent, message }
//        onLog.started();                         // sends status: 'started'
//        onLog.done();                            // sends status: 'done'
//        onLog.error('something broke');           // sends status: 'error'

/**
 * Creates a structured logger function for a specific agent.
 * The returned function behaves like a normal onLog(message) callback,
 * but also sends structured events to the WebSocket so the UI can
 * display per-agent activity panels.
 *
 * @param {string} agentName — display name like 'Code Analyst'
 * @param {WebSocket} ws     — the WS connection to the client
 * @param {number} [stage]   — optional current pipeline stage number
 * @returns {function} onLog — (message: string) => void, with .started(), .done(), .error() helpers
 */
export function createAgentLogger(agentName, ws, stage = 0) {
  const send = (message, status = null) => {
    if (ws.readyState !== ws.OPEN) return;

    // Send structured event for the agent activity panel
    ws.send(JSON.stringify({
      type: 'agent_log',
      agent: agentName,
      message,
      stage,
      status, // 'started' | 'done' | 'error' | null (for progress messages)
    }));
  };

  // Main log function — just sends a progress message
  const onLog = (message) => send(message);

  // Lifecycle helpers
  onLog.started = (message) => send(message || `Starting ${agentName}…`, 'started');
  onLog.done    = (message) => send(message || `${agentName} complete`, 'done');
  onLog.error   = (message) => send(message || `${agentName} failed`, 'error');

  return onLog;
}

/**
 * Sends pipeline-level events to the client.
 */
export function sendPipelineEvent(ws, eventType, data = {}) {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(JSON.stringify({ type: eventType, ...data }));
}
