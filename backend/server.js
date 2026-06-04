const { spawn } = require('child_process');
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);
const app = express();

app.use(cors({ origin: '*' }));
app.use(express.json());

// Health check
app.get('/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// Create new session
app.post('/sessions', async (req, res) => {
  try {
    const { name, workingDirectory } = req.body;
    const { data, error } = await supabase
      .from('sessions')
      .insert({
        id: uuidv4(),
        name: name || `Session ${new Date().toLocaleTimeString()}`,
        working_directory: workingDirectory || process.env.DEFAULT_WORKING_DIR || process.cwd()
      })
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get all sessions
app.get('/sessions', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('sessions')
      .select('*, tasks(count)')
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete session
app.delete('/sessions/:sessionId', async (req, res) => {
  try {
    const { error } = await supabase
      .from('sessions')
      .delete()
      .eq('id', req.params.sessionId);

    if (error) throw error;
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get tasks for a session
app.get('/sessions/:sessionId/tasks', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('tasks')
      .select('*')
      .eq('session_id', req.params.sessionId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Send prompt to Claude Code
app.post('/sessions/:sessionId/prompt', async (req, res) => {
  try {
    const { sessionId } = req.params;
    const { prompt, projectPath } = req.body;

    if (!prompt || !prompt.trim()) {
      return res.status(400).json({ error: 'Prompt cannot be empty' });
    }

    // Get session working directory
    const { data: session, error: sessionError } = await supabase
      .from('sessions')
      .select('working_directory')
      .eq('id', sessionId)
      .single();

    if (sessionError) throw sessionError;

    const taskId = uuidv4();
    const { error: insertError } = await supabase.from('tasks').insert({
      id: taskId,
      session_id: sessionId,
      prompt,
      status: 'running',
      started_at: new Date().toISOString()
    });

    if (insertError) throw insertError;

    res.json({ taskId, status: 'running' });

    // Run Claude Code asynchronously
    runClaudeCode(taskId, prompt, projectPath || session.working_directory);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Cancel a running task
app.post('/tasks/:taskId/cancel', async (req, res) => {
  try {
    const { error } = await supabase
      .from('tasks')
      .update({ status: 'cancelled', completed_at: new Date().toISOString() })
      .eq('id', req.params.taskId)
      .eq('status', 'running');

    if (error) throw error;
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

async function runClaudeCode(taskId, prompt, workingDir) {
  const startTime = Date.now();
  let output = '';
  let lastFlush = Date.now();

  const flushOutput = async (final = false) => {
    const now = Date.now();
    // Flush every 500ms during streaming, or immediately on final
    if (!final && now - lastFlush < 500) return;
    lastFlush = now;

    await supabase
      .from('tasks')
      .update({ output, updated_at: new Date().toISOString() })
      .eq('id', taskId);
  };

  try {
    // Use claude --print for non-interactive execution
    // -p flag sends the prompt directly
    const claudeProcess = spawn(
      'claude',
      ['--print', '--output-format', 'text', '-p', prompt],
      {
        cwd: workingDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 600000, // 10 minute hard limit
        env: { ...process.env }
      }
    );

    claudeProcess.stdout.on('data', async (chunk) => {
      output += chunk.toString();
      await flushOutput();
    });

    claudeProcess.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      // Filter out known non-error stderr noise from claude CLI
      if (!text.includes('Loading') && !text.includes('Connecting')) {
        output += '\n[stderr] ' + text;
      }
    });

    claudeProcess.on('close', async (code) => {
      const executionTime = Date.now() - startTime;
      // Rough token estimate: ~4 chars per token for input, output counted by chars
      const tokensEstimate = Math.ceil((prompt.length + output.length) / 4);

      await supabase.from('tasks').update({
        status: code === 0 ? 'completed' : 'failed',
        output,
        completed_at: new Date().toISOString(),
        execution_time_ms: executionTime,
        tokens_used: tokensEstimate,
        exit_code: code
      }).eq('id', taskId);
    });

    claudeProcess.on('error', async (err) => {
      output += `\n[ERROR] Failed to spawn claude: ${err.message}\n`;
      output += `Make sure 'claude' is installed and in your PATH.\n`;
      output += `Run: npm install -g @anthropic-ai/claude-code\n`;

      await supabase.from('tasks').update({
        status: 'failed',
        output,
        completed_at: new Date().toISOString()
      }).eq('id', taskId);
    });

  } catch (err) {
    await supabase.from('tasks').update({
      status: 'failed',
      output: output + `\n[FATAL] ${err.message}`,
      completed_at: new Date().toISOString()
    }).eq('id', taskId);
  }
}

// List folders in a directory
app.get('/folders', (req, res) => {
  try {
    const basePath = req.query.path || process.env.DEFAULT_WORKING_DIR || 'C:\\Users\\andre';
    if (!fs.existsSync(basePath)) {
      return res.status(400).json({ error: `Path not found: ${basePath}`, folders: [] });
    }
    const entries = fs.readdirSync(basePath, { withFileTypes: true });
    const folders = entries
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => ({ name: e.name, path: path.join(basePath, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ folders, basePath });
  } catch (err) {
    res.status(500).json({ error: err.message, folders: [] });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`\nClaude Remote Backend running on port ${PORT}`);
  console.log(`Working directory: ${process.env.DEFAULT_WORKING_DIR || process.cwd()}`);
  console.log(`\nTo expose publicly, run:`);
  console.log(`  cloudflared tunnel --url http://localhost:${PORT}`);
  console.log(`\nOr with ngrok:`);
  console.log(`  ngrok http ${PORT}\n`);
});
