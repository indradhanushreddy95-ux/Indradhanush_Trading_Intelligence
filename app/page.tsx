'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const DEFAULT_PROMPT =
  'List my GitHub repositories and identify AI/trading/agent-related repos.';

type LogEntry = {
  ts: string;
  level: 'info' | 'tool' | 'ok' | 'error';
  msg: string;
};

type ToolCallSummary = {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  error?: unknown;
};

function prettyJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

type AgentResponse = {
  text?: string;
  toolCalls?: ToolCallSummary[];
  steps?: number;
  availableTools?: string[];
  logs?: LogEntry[];
  error?: string;
};

type DebugRepo = {
  name: string | null;
  full_name: string | null;
  visibility: string | null;
  language: string | null;
  updated_at: string | null;
  html_url: string | null;
  private: boolean | null;
  description: string | null;
};

type DebugRunResponse = {
  ok?: boolean;
  /** Which path produced the data: 'sdk', 'cli', or 'none'. */
  mode?: 'sdk' | 'cli' | 'none';
  tool?: string;
  userId?: string;
  arguments?: unknown;
  toolkitVersion?: string | null;
  durationMs?: number;
  diagnostics?: unknown;
  repositories?: DebugRepo[];
  sdkResult?: unknown;
  sdkError?: unknown;
  cliFallbackResult?: unknown;
  cliFallbackError?: unknown;
  /** @deprecated kept for older payloads */
  raw?: unknown;
  /** @deprecated kept for older payloads */
  error?: unknown;
};

type Status = 'idle' | 'running' | 'ok' | 'error';
type DebugStatus = 'idle' | 'running' | 'ok' | 'cli-ok' | 'error';

function formatTime(ts: string): string {
  try {
    const d = new Date(ts);
    return d.toLocaleTimeString();
  } catch {
    return ts;
  }
}

export default function Page() {
  const [prompt, setPrompt] = useState<string>('');
  const [status, setStatus] = useState<Status>('idle');
  const [response, setResponse] = useState<string>('');
  const [toolCalls, setToolCalls] = useState<ToolCallSummary[]>([]);
  const [availableTools, setAvailableTools] = useState<string[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [debugStatus, setDebugStatus] = useState<DebugStatus>('idle');
  const [debugResult, setDebugResult] = useState<DebugRunResponse | null>(null);
  const [debugError, setDebugError] = useState<string | null>(null);

  const logsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (logsRef.current) {
      logsRef.current.scrollTop = logsRef.current.scrollHeight;
    }
  }, [logs]);

  const runAgent = useCallback(async () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setError('Please enter a prompt.');
      return;
    }

    setStatus('running');
    setError(null);
    setResponse('');
    setToolCalls([]);
    setLogs((prev) => [
      ...prev,
      { ts: new Date().toISOString(), level: 'info', msg: `▶ Run: ${trimmed}` },
    ]);

    try {
      const res = await fetch('/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: trimmed }),
      });

      const data = (await res.json()) as AgentResponse;

      if (Array.isArray(data.logs)) {
        setLogs((prev) => [...prev, ...data.logs!]);
      }

      if (!res.ok || data.error) {
        setStatus('error');
        setError(data.error ?? `Request failed (${res.status})`);
        return;
      }

      setResponse(data.text ?? '');
      setToolCalls(data.toolCalls ?? []);
      setAvailableTools(data.availableTools ?? []);
      setStatus('ok');
    } catch (err) {
      setStatus('error');
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      setLogs((prev) => [
        ...prev,
        { ts: new Date().toISOString(), level: 'error', msg },
      ]);
    }
  }, [prompt]);

  const useDefaultPrompt = useCallback(() => {
    setPrompt(DEFAULT_PROMPT);
  }, []);

  const clearAll = useCallback(() => {
    setPrompt('');
    setResponse('');
    setToolCalls([]);
    setLogs([]);
    setError(null);
    setStatus('idle');
    setDebugStatus('idle');
    setDebugResult(null);
    setDebugError(null);
  }, []);

  const runDebugTool = useCallback(async () => {
    setDebugStatus('running');
    setDebugError(null);
    setDebugResult(null);
    setLogs((prev) => [
      ...prev,
      {
        ts: new Date().toISOString(),
        level: 'info',
        msg: '▶ Debug: GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER (no Anthropic)',
      },
    ]);

    try {
      const res = await fetch('/api/debug-github-repos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as DebugRunResponse;
      setDebugResult(data);
      const succeeded = res.ok && data.ok !== false;
      const status: DebugStatus = succeeded
        ? data.mode === 'cli'
          ? 'cli-ok'
          : 'ok'
        : 'error';
      setDebugStatus(status);
      const summary =
        status === 'ok'
          ? `Debug tool finished via SDK in ${data.durationMs ?? '?'}ms`
          : status === 'cli-ok'
          ? `Debug tool finished via CLI fallback in ${data.durationMs ?? '?'}ms`
          : `Debug tool failed (${res.status})`;
      setLogs((prev) => [
        ...prev,
        {
          ts: new Date().toISOString(),
          level: status === 'error' ? 'error' : 'ok',
          msg: summary,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setDebugStatus('error');
      setDebugError(msg);
      setLogs((prev) => [
        ...prev,
        { ts: new Date().toISOString(), level: 'error', msg },
      ]);
    }
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void runAgent();
      }
    },
    [runAgent],
  );

  const statusLabel = useMemo(() => {
    switch (status) {
      case 'idle':
        return 'Idle';
      case 'running':
        return 'Running…';
      case 'ok':
        return 'Last run: success';
      case 'error':
        return 'Last run: error';
    }
  }, [status]);

  const statusDotClass = useMemo(() => {
    switch (status) {
      case 'idle':
        return 'status-dot';
      case 'running':
        return 'status-dot run';
      case 'ok':
        return 'status-dot ok';
      case 'error':
        return 'status-dot error';
    }
  }, [status]);

  return (
    <main className="shell">
      <header className="header">
        <div className="title">
          <span className="dot" />
          <div>
            <h1>Composio Agent Dashboard</h1>
            <p className="subtitle">Anthropic + Composio · GitHub toolkit</p>
          </div>
        </div>
        <div className="status-row">
          <span className={statusDotClass} />
          <span>{statusLabel}</span>
        </div>
      </header>

      <div className="grid">
        <div className="section">
          <div className="card">
            <h2>Prompt</h2>
            <div className="prompt-box">
              <textarea
                placeholder="Ask the agent something. e.g. 'List my pinned repos and summarize each in one line.'"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={status === 'running'}
              />
              <div className="controls">
                <button
                  className="btn btn-primary"
                  onClick={() => void runAgent()}
                  disabled={status === 'running' || !prompt.trim()}
                >
                  {status === 'running' ? 'Running…' : 'Run Agent'}
                </button>
                <button
                  className="btn"
                  onClick={useDefaultPrompt}
                  disabled={status === 'running'}
                  title="Insert the default GitHub prompt"
                >
                  Use default prompt
                </button>
                <button
                  className="btn"
                  onClick={() => void runDebugTool()}
                  disabled={debugStatus === 'running'}
                  title="Call Composio directly (no Anthropic) to inspect the raw GitHub tool response"
                >
                  {debugStatus === 'running'
                    ? 'Testing tool…'
                    : 'Test GitHub Repo Tool'}
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={clearAll}
                  disabled={status === 'running' || debugStatus === 'running'}
                >
                  Clear
                </button>
                <span className="spacer" />
                <span className="kbd">⌘ / Ctrl + Enter</span>
              </div>
            </div>
          </div>

          {error ? <div className="error-banner">{error}</div> : null}

          <div className="card">
            <h2>Response</h2>
            <div className={`response${response ? '' : ' empty'}`}>
              {response || 'No response yet. Run the agent to see output here.'}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2 style={{ margin: 0 }}>
                GitHub Repo Tool ·{' '}
                <code className="mono">
                  GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER
                </code>
              </h2>
              <div className="status-row" style={{ padding: 0 }}>
                <span
                  className={
                    debugStatus === 'idle'
                      ? 'status-dot'
                      : debugStatus === 'running'
                      ? 'status-dot run'
                      : debugStatus === 'ok' || debugStatus === 'cli-ok'
                      ? 'status-dot ok'
                      : 'status-dot error'
                  }
                />
                <span>
                  {debugStatus === 'idle' && 'Idle'}
                  {debugStatus === 'running' && 'Running…'}
                  {debugStatus === 'ok' &&
                    `Success${
                      debugResult?.durationMs
                        ? ` (${debugResult.durationMs}ms)`
                        : ''
                    }`}
                  {debugStatus === 'cli-ok' &&
                    `Success via CLI fallback${
                      debugResult?.durationMs
                        ? ` (${debugResult.durationMs}ms)`
                        : ''
                    }`}
                  {debugStatus === 'error' && 'Error'}
                </span>
              </div>
            </div>

            {debugError ? (
              <div className="error-banner" style={{ marginTop: 12 }}>
                {debugError}
              </div>
            ) : null}

            {debugResult ? (
              <>
                {debugResult.ok ? (
                  <div className="success-banner" style={{ marginTop: 12 }}>
                    <strong>GitHub connected and repo access working.</strong>{' '}
                    {debugResult.mode === 'cli'
                      ? 'Composio SDK could not execute the tool, but the CLI fallback returned data.'
                      : 'The Composio SDK returned data successfully.'}
                  </div>
                ) : null}

                <div className="tool-list" style={{ marginTop: 12 }}>
                  {Array.isArray(debugResult.repositories) &&
                  debugResult.repositories.length > 0 ? (
                    <div className="tool-section">
                      <div className="tool-section-label">
                        Repositories ({debugResult.repositories.length})
                      </div>
                      <div className="repo-grid">
                        {debugResult.repositories.map((r, idx) => (
                          <div className="repo-card" key={r.full_name ?? idx}>
                            <div className="repo-card-row">
                              <a
                                className="repo-name"
                                href={r.html_url ?? '#'}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {r.name ?? r.full_name ?? '(unnamed)'}
                              </a>
                              {r.visibility ? (
                                <span
                                  className={`repo-tag${
                                    r.visibility === 'private'
                                      ? ' repo-tag-private'
                                      : ''
                                  }`}
                                >
                                  {r.visibility}
                                </span>
                              ) : null}
                            </div>
                            {r.full_name ? (
                              <div className="repo-meta">{r.full_name}</div>
                            ) : null}
                            {r.description ? (
                              <div className="repo-desc">{r.description}</div>
                            ) : null}
                            <div className="repo-card-row repo-foot">
                              <span className="repo-meta">
                                {r.language ?? '—'}
                              </span>
                              <span className="repo-meta">
                                {r.updated_at
                                  ? `updated ${new Date(
                                      r.updated_at,
                                    ).toLocaleDateString()}`
                                  : ''}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : debugResult.ok === false ? (
                    <div className="response empty">
                      No repositories returned. See debug details below.
                    </div>
                  ) : null}

                  <details className="debug-details">
                    <summary>Debug details</summary>
                    <div className="tool-list" style={{ marginTop: 8 }}>
                      {debugResult.diagnostics !== undefined ? (
                        <div className="tool-section">
                          <div className="tool-section-label">Diagnostics</div>
                          <pre className="code-block">
                            {prettyJson(debugResult.diagnostics)}
                          </pre>
                        </div>
                      ) : null}
                      <div className="tool-section">
                        <div className="tool-section-label">Arguments</div>
                        <pre className="code-block">
                          {prettyJson(debugResult.arguments)}
                        </pre>
                      </div>
                      {debugResult.sdkResult !== undefined &&
                      debugResult.sdkResult !== null ? (
                        <div className="tool-section">
                          <div className="tool-section-label">SDK Result</div>
                          <pre className="code-block">
                            {prettyJson(debugResult.sdkResult)}
                          </pre>
                        </div>
                      ) : null}
                      {debugResult.sdkError !== undefined &&
                      debugResult.sdkError !== null ? (
                        <div className="tool-section">
                          <div className="tool-section-label error-label">
                            SDK Error
                          </div>
                          <pre className="code-block error-block">
                            {prettyJson(debugResult.sdkError)}
                          </pre>
                        </div>
                      ) : null}
                      {debugResult.cliFallbackResult !== undefined &&
                      debugResult.cliFallbackResult !== null ? (
                        <div className="tool-section">
                          <div className="tool-section-label">
                            CLI Fallback Result
                          </div>
                          <pre className="code-block">
                            {prettyJson(debugResult.cliFallbackResult)}
                          </pre>
                        </div>
                      ) : null}
                      {debugResult.cliFallbackError !== undefined &&
                      debugResult.cliFallbackError !== null ? (
                        <div className="tool-section">
                          <div className="tool-section-label error-label">
                            CLI Fallback Error
                          </div>
                          <pre className="code-block error-block">
                            {prettyJson(debugResult.cliFallbackError)}
                          </pre>
                        </div>
                      ) : null}
                      {debugResult.error !== undefined ? (
                        <div className="tool-section">
                          <div className="tool-section-label error-label">
                            Raw Error (legacy)
                          </div>
                          <pre className="code-block error-block">
                            {prettyJson(debugResult.error)}
                          </pre>
                        </div>
                      ) : null}
                      {debugResult.raw !== undefined ? (
                        <div className="tool-section">
                          <div className="tool-section-label">
                            Raw Composio Response (legacy)
                          </div>
                          <pre className="code-block">
                            {prettyJson(debugResult.raw)}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  </details>
                </div>
              </>
            ) : (
              <div className="response empty" style={{ marginTop: 12 }}>
                Click <strong>Test GitHub Repo Tool</strong> above to call
                Composio directly without Anthropic.
              </div>
            )}
          </div>

          <div className="card">
            <h2>Tool calls ({toolCalls.length})</h2>
            {toolCalls.length === 0 ? (
              <div className="response empty">No tool calls yet.</div>
            ) : (
              <div className="tool-list">
                {toolCalls.map((call) => (
                  <div
                    key={call.toolCallId}
                    className={`tool-pill${call.error !== undefined ? ' tool-pill-error' : ''}`}
                  >
                    <div className="tool-pill-head">
                      <div className="name">{call.toolName}</div>
                      <div className="meta mono small">id: {call.toolCallId}</div>
                    </div>

                    <div className="tool-section">
                      <div className="tool-section-label">Args</div>
                      <pre className="code-block">{prettyJson(call.args)}</pre>
                    </div>

                    <div className="tool-section">
                      <div className="tool-section-label">Raw Tool Result</div>
                      {call.result === undefined ? (
                        <div className="response empty">No result returned.</div>
                      ) : (
                        <pre className="code-block">{prettyJson(call.result)}</pre>
                      )}
                    </div>

                    {call.error !== undefined ? (
                      <div className="tool-section">
                        <div className="tool-section-label error-label">Error</div>
                        <pre className="code-block error-block">
                          {prettyJson(call.error)}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <aside className="section">
          <div className="card">
            <h2>Status</h2>
            <div className="status-row">
              <span className={statusDotClass} />
              <span>{statusLabel}</span>
            </div>
            <div className="status-row">
              <span className="status-dot ok" />
              <span>API: /api/agent</span>
            </div>
            <div className="status-row">
              <span className="status-dot ok" />
              <span>Provider: Anthropic + Vercel AI SDK</span>
            </div>
          </div>

          <div className="card">
            <h2>Available tools ({availableTools.length})</h2>
            {availableTools.length === 0 ? (
              <div className="response empty">
                Tools load when you run the agent.
              </div>
            ) : (
              <div className="tool-list">
                {availableTools.map((name) => (
                  <div key={name} className="tool-pill">
                    <div className="name">{name}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <h2>Logs</h2>
        <div className="logs" ref={logsRef}>
          {logs.length === 0 ? (
            <div className="log-line info">
              <span className="ts">--:--:--</span>
              <span className="msg">Waiting for first run…</span>
            </div>
          ) : (
            logs.map((log, i) => (
              <div key={i} className={`log-line ${log.level}`}>
                <span className="ts">{formatTime(log.ts)}</span>
                <span className="msg">{log.msg}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </main>
  );
}
