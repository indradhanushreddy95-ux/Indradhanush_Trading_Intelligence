import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { safeClone, serializeError } from './serialize';

const execFileAsync = promisify(execFile);

export type CliInvocation = {
  command: string[];
  stdout: string;
  stderr: string;
  parsed: unknown;
};

export type CliOutcome =
  | { kind: 'success'; invocation: CliInvocation }
  | {
      kind: 'error';
      command: string[];
      error: unknown;
      stdout: string | null;
      stderr: string | null;
    };

/**
 * Best-effort JSON extraction from CLI stdout. The CLI prints pure JSON for
 * `composio execute`, but we still tolerate stray banners/log lines by
 * grabbing the first balanced object.
 */
function tryParseJson(stdout: string): unknown {
  if (!stdout) return undefined;
  try {
    return JSON.parse(stdout);
  } catch {
    /* fall through */
  }
  const firstBrace = stdout.indexOf('{');
  const lastBrace = stdout.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      return JSON.parse(stdout.slice(firstBrace, lastBrace + 1));
    } catch {
      /* fall through */
    }
  }
  return undefined;
}

/**
 * Invoke `composio execute <slug> -d <json>` as a child process and return a
 * structured outcome. The child inherits the parent process env (so the
 * Composio CLI's own credentials are used).
 */
export async function executeViaCli(
  slug: string,
  args: Record<string, unknown> | undefined,
  opts: { timeoutMs?: number; maxBufferBytes?: number } = {},
): Promise<CliOutcome> {
  const command = ['composio', 'execute', slug, '-d', JSON.stringify(args ?? {})];
  try {
    const { stdout, stderr } = await execFileAsync(command[0]!, command.slice(1), {
      timeout: opts.timeoutMs ?? 30_000,
      maxBuffer: opts.maxBufferBytes ?? 16 * 1024 * 1024,
      env: process.env,
    });
    return {
      kind: 'success',
      invocation: { command, stdout, stderr, parsed: tryParseJson(stdout) },
    };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    return {
      kind: 'error',
      command,
      error: safeClone(serializeError(err)),
      stdout: e.stdout ?? null,
      stderr: e.stderr ?? null,
    };
  }
}

/**
 * The expected shape of a Composio `tools.execute()` response — the CLI
 * returns the same shape, so we use this for both code paths.
 */
export type ComposioExecuteEnvelope = {
  successful?: boolean;
  error?: string | null;
  data?: unknown;
  logId?: string;
  sessionInfo?: unknown;
};

export function envelopeFromCli(invocation: CliInvocation): ComposioExecuteEnvelope | undefined {
  const parsed = invocation.parsed;
  if (parsed && typeof parsed === 'object') {
    return parsed as ComposioExecuteEnvelope;
  }
  return undefined;
}
