import { useEffect, useRef, useState, useCallback } from 'react';
import { createClient } from '@supabase/supabase-js';

const STORAGE_KEY = 'claude-remote-config';

function loadConfig() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveConfig(cfg) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

function timeAgo(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  return `${Math.floor(diff / 3600000)}h ago`;
}

function formatMs(ms) {
  if (!ms) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function App() {
  const [config, setConfig] = useState(loadConfig);
  const [showSetup, setShowSetup] = useState(false);
  const [setupForm, setSetupForm] = useState({ apiUrl: '', supabaseUrl: '', supabaseKey: '' });

  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [activeTaskId, setActiveTaskId] = useState(null);

  const [prompt, setPrompt] = useState('');
  const [folders, setFolders] = useState([]);
  const [selectedProject, setSelectedProject] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [sending, setSending] = useState(false);
  const [backendOnline, setBackendOnline] = useState(false);

  const supabaseRef = useRef(null);
  const outputRef = useRef(null);
  const textareaRef = useRef(null);
  const realtimeChannelRef = useRef(null);

  const isConfigured = !!(config.apiUrl && config.supabaseUrl && config.supabaseKey);

  // Init Supabase client
  useEffect(() => {
    if (!config.supabaseUrl || !config.supabaseKey) return;
    supabaseRef.current = createClient(config.supabaseUrl, config.supabaseKey);
  }, [config.supabaseUrl, config.supabaseKey]);

  // Check backend health
  useEffect(() => {
    if (!config.apiUrl) return;
    const check = async () => {
      try {
        const res = await fetch(`${config.apiUrl}/health`, { signal: AbortSignal.timeout(3000) });
        setBackendOnline(res.ok);
      } catch {
        setBackendOnline(false);
      }
    };
    check();
    const interval = setInterval(check, 10000);
    return () => clearInterval(interval);
  }, [config.apiUrl]);

  // Load folders from backend
  const loadFolders = useCallback(async () => {
    if (!config.apiUrl) return;
    try {
      const res = await fetch(`${config.apiUrl}/folders`);
      const data = await res.json();
      if (data.folders?.length > 0) {
        setFolders(data.folders);
        setSelectedProject(prev => prev || data.folders[0].path);
      }
    } catch {}
  }, [config.apiUrl]);

  // Load sessions
  const loadSessions = useCallback(async () => {
    if (!config.apiUrl) return;
    try {
      const res = await fetch(`${config.apiUrl}/sessions`);
      const data = await res.json();
      if (Array.isArray(data)) {
        setSessions(data);
        if (!activeSessionId && data.length > 0) {
          setActiveSessionId(data[0].id);
        }
      }
    } catch {}
  }, [config.apiUrl, activeSessionId]);

  useEffect(() => {
    loadSessions();
    loadFolders();
    const interval = setInterval(loadSessions, 5000);
    return () => clearInterval(interval);
  }, [loadSessions, loadFolders]);

  // Load tasks for active session
  const loadTasks = useCallback(async () => {
    if (!activeSessionId || !config.apiUrl) return;
    try {
      const res = await fetch(`${config.apiUrl}/sessions/${activeSessionId}/tasks`);
      const data = await res.json();
      if (Array.isArray(data)) {
        setTasks(data);
        if (!activeTaskId && data.length > 0) {
          setActiveTaskId(data[0].id);
        }
      }
    } catch {}
  }, [activeSessionId, config.apiUrl, activeTaskId]);

  useEffect(() => {
    if (!activeSessionId) return;
    setTasks([]);
    setActiveTaskId(null);
    loadTasks();
  }, [activeSessionId]);

  // Realtime subscription for active task output
  useEffect(() => {
    if (!supabaseRef.current || !activeTaskId) return;

    if (realtimeChannelRef.current) {
      supabaseRef.current.removeChannel(realtimeChannelRef.current);
    }

    const channel = supabaseRef.current
      .channel(`task-${activeTaskId}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'tasks',
        filter: `id=eq.${activeTaskId}`
      }, (payload) => {
        setTasks(prev => prev.map(t => t.id === activeTaskId ? { ...t, ...payload.new } : t));
      })
      .subscribe();

    realtimeChannelRef.current = channel;
    return () => supabaseRef.current?.removeChannel(channel);
  }, [activeTaskId]);

  // Poll for running tasks as fallback
  useEffect(() => {
    const activeTask = tasks.find(t => t.id === activeTaskId);
    if (!activeTask || activeTask.status !== 'running') return;
    const interval = setInterval(loadTasks, 1500);
    return () => clearInterval(interval);
  }, [activeTaskId, tasks, loadTasks]);

  // Auto-scroll output
  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [tasks, activeTaskId]);

  const createSession = async () => {
    if (!config.apiUrl) return;
    try {
      const res = await fetch(`${config.apiUrl}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `Session ${sessions.length + 1}` })
      });
      const session = await res.json();
      setSessions(prev => [session, ...prev]);
      setActiveSessionId(session.id);
      setActiveTaskId(null);
      setTasks([]);
    } catch (err) {
      console.error('Failed to create session:', err);
    }
  };

  const sendPrompt = async () => {
    if (!prompt.trim() || !activeSessionId || sending) return;
    setSending(true);
    const text = prompt.trim();
    const projectPath = showCustomInput ? customPath : selectedProject;
    setPrompt('');

    try {
      const res = await fetch(`${config.apiUrl}/sessions/${activeSessionId}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: text, projectPath })
      });
      const { taskId } = await res.json();

      const optimistic = {
        id: taskId,
        session_id: activeSessionId,
        prompt: text,
        output: '',
        status: 'running',
        created_at: new Date().toISOString(),
        started_at: new Date().toISOString()
      };
      setTasks(prev => [optimistic, ...prev]);
      setActiveTaskId(taskId);
    } catch (err) {
      console.error('Failed to send prompt:', err);
      setPrompt(text);
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      sendPrompt();
    }
    // Auto-resize textarea
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px';
  };

  const saveSetup = () => {
    const newConfig = {
      apiUrl: setupForm.apiUrl.replace(/\/$/, ''),
      supabaseUrl: setupForm.supabaseUrl,
      supabaseKey: setupForm.supabaseKey
    };
    setConfig(newConfig);
    saveConfig(newConfig);
    setShowSetup(false);
  };

  const activeTask = tasks.find(t => t.id === activeTaskId);

  // Setup modal
  if (showSetup || !isConfigured) {
    return (
      <div className="modal-overlay">
        <div className="modal">
          <h2>Connect to Backend</h2>
          <p>
            Enter your backend tunnel URL (from <code>cloudflared</code> or <code>ngrok</code>)
            and your Supabase project credentials.
          </p>
          <div className="form-group">
            <label>Backend URL</label>
            <input
              className="form-input"
              placeholder="https://abc123.trycloudflare.com"
              value={setupForm.apiUrl || config.apiUrl || ''}
              onChange={e => setSetupForm(f => ({ ...f, apiUrl: e.target.value }))}
            />
          </div>
          <div className="form-group">
            <label>Supabase URL</label>
            <input
              className="form-input"
              placeholder="https://xxxx.supabase.co"
              value={setupForm.supabaseUrl || config.supabaseUrl || ''}
              onChange={e => setSetupForm(f => ({ ...f, supabaseUrl: e.target.value }))}
            />
          </div>
          <div className="form-group">
            <label>Supabase Anon Key</label>
            <input
              className="form-input"
              type="password"
              placeholder="eyJhbGci..."
              value={setupForm.supabaseKey || config.supabaseKey || ''}
              onChange={e => setSetupForm(f => ({ ...f, supabaseKey: e.target.value }))}
            />
          </div>
          <button
            className="modal-btn"
            onClick={saveSetup}
            disabled={!setupForm.apiUrl && !config.apiUrl}
          >
            Save & Connect
          </button>
          {isConfigured && (
            <button
              className="modal-btn"
              style={{ background: 'transparent', border: '1px solid var(--border)', marginTop: 8 }}
              onClick={() => setShowSetup(false)}
            >
              Cancel
            </button>
          )}
          <p className="saved-note">Settings saved in browser localStorage</p>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      {/* Header */}
      <div className="header">
        <div className="header-left">
          <div className={`status-dot ${backendOnline ? 'online pulse' : ''}`} title={backendOnline ? 'Backend online' : 'Backend offline'} />
          <h1>Claude Remote</h1>
        </div>
        <button
          onClick={() => { setSetupForm({ apiUrl: config.apiUrl, supabaseUrl: config.supabaseUrl, supabaseKey: config.supabaseKey }); setShowSetup(true); }}
          style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 18 }}
          title="Settings"
        >
          ⚙
        </button>
      </div>

      {/* Sessions */}
      <div className="sessions-bar">
        {sessions.map(s => (
          <button
            key={s.id}
            className={`session-pill ${activeSessionId === s.id ? 'active' : ''}`}
            onClick={() => setActiveSessionId(s.id)}
          >
            {s.name || s.id.slice(0, 8)}
          </button>
        ))}
        <button className="new-session-btn" onClick={createSession}>+ New</button>
      </div>

      {/* Main */}
      <div className="main">
        {!backendOnline && (
          <div className="setup-banner">
            <strong>Backend offline.</strong> Start the server on your laptop:<br />
            <code>cd backend && node server.js</code><br />
            Then expose it: <code>cloudflared tunnel --url http://localhost:3001</code><br />
            Paste the tunnel URL in <strong>Settings ⚙</strong> above.
          </div>
        )}

        <div className="output-pane">
          {!activeTask ? (
            <div className="empty-state">
              <div className="icon">⌨</div>
              <p>{sessions.length === 0 ? 'Create a session to get started' : 'Send a prompt to run Claude Code'}</p>
              <p className="hint">Ctrl+Enter to send</p>
            </div>
          ) : (
            <div className="task-view">
              <div className="task-meta-bar">
                <span className={`badge ${activeTask.status}`}>
                  {activeTask.status === 'running' && '⟳ '}
                  {activeTask.status === 'completed' && '✓ '}
                  {activeTask.status === 'failed' && '✗ '}
                  {activeTask.status}
                </span>
                <span className="task-prompt-preview">{activeTask.prompt}</span>
                {activeTask.execution_time_ms && (
                  <span className="meta-stat">{formatMs(activeTask.execution_time_ms)}</span>
                )}
                {activeTask.tokens_used && (
                  <span className="meta-stat">~{activeTask.tokens_used}t</span>
                )}
              </div>
              <div className="output-scroll" ref={outputRef}>
                <pre className="output-text">
                  {activeTask.output || (activeTask.status === 'running' ? 'Starting Claude...' : '(no output)')}
                  {activeTask.status === 'running' && <span className="cursor-blink" />}
                </pre>
              </div>
            </div>
          )}
        </div>

        {/* Task history */}
        {tasks.length > 1 && (
          <div className="history-pane">
            {tasks.slice(0, 10).map(t => (
              <div
                key={t.id}
                className={`history-item ${t.id === activeTaskId ? 'active' : ''}`}
                onClick={() => setActiveTaskId(t.id)}
              >
                <div className={`history-dot ${t.status}`} />
                <span className="history-prompt">{t.prompt}</span>
                <span className="history-time">{timeAgo(t.created_at)}</span>
              </div>
            ))}
          </div>
        )}

        {/* Project path */}
        <div className="project-bar">
          <span className="project-label">📁</span>
          {showCustomInput ? (
            <>
              <input
                className="project-input"
                value={customPath}
                onChange={e => setCustomPath(e.target.value)}
                placeholder="C:\Users\andre\Documents\my-project"
                spellCheck={false}
                autoFocus
              />
              <button className="project-toggle" onClick={() => { setShowCustomInput(false); setCustomPath(''); }}>↩</button>
            </>
          ) : (
            <>
              <select
                className="project-select"
                value={selectedProject}
                onChange={e => setSelectedProject(e.target.value)}
              >
                {folders.length === 0 && <option value="">Loading folders…</option>}
                {folders.map(f => (
                  <option key={f.path} value={f.path}>{f.name}</option>
                ))}
              </select>
              <button className="project-toggle" onClick={() => setShowCustomInput(true)} title="Enter custom path">✎</button>
            </>
          )}
        </div>

        {/* Input */}
        <div className="input-area">
          <div className="input-row">
            <textarea
              ref={textareaRef}
              className="prompt-textarea"
              placeholder="Ask Claude Code anything…"
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={sending || !backendOnline || !activeSessionId}
              rows={1}
            />
            <button
              className={`send-btn ${sending ? 'loading' : ''}`}
              onClick={sendPrompt}
              disabled={!prompt.trim() || sending || !backendOnline || !activeSessionId}
              title="Send (Ctrl+Enter)"
            >
              {sending ? '↺' : '↑'}
            </button>
          </div>
          <div className="input-hint">Ctrl+Enter to send</div>
        </div>
      </div>
    </div>
  );
}
