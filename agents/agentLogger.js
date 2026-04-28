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
 * @param {string} agentName 
 * @param {WebSocket} ws    
 * @param {number} [stage]   
 * @returns {function}
 */
export function createAgentLogger(agentName, ws, stage = 0) {
  const send = (message, status = null) => {
    if (ws.readyState !== ws.OPEN) return;

    ws.send(JSON.stringify({
      type: 'agent_log',
      agent: agentName,
      message,
      stage,
      status,
    }));
  };

  const onLog = (message) => send(message);

  onLog.started = (message) => send(message || `Starting ${agentName}…`, 'started');
  onLog.done = (message) => send(message || `${agentName} complete`, 'done');
  onLog.error = (message) => send(message || `${agentName} failed`, 'error');

  return onLog;
}

export function sendPipelineEvent(ws, eventType, data = {}) {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(JSON.stringify({ type: eventType, ...data }));
}
