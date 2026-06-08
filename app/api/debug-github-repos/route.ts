import { NextResponse } from 'next/server';
import { Composio } from '@composio/core';
import {
  envelopeFromCli,
  executeViaCli,
  type ComposioExecuteEnvelope,
} from '@/lib/composio-cli';
import { safeClone, serializeError } from '@/lib/serialize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const COMPOSIO_USER_ID = process.env.COMPOSIO_USER_ID ?? 'default';
const TOOL_SLUG = 'GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER';

const DEFAULT_ARGS = {
  page: 1,
  per_page: 10,
  type: 'all' as const,
  sort: 'updated' as const,
  direction: 'desc' as const,
};

function readGithubToolkitVersion(): {
  raw: string | undefined;
  normalized: string | undefined;
  error: string | undefined;
} {
  const raw = process.env.COMPOSIO_TOOLKIT_VERSION_GITHUB;
  if (!raw || !raw.trim()) {
    return {
      raw,
      normalized: undefined,
      error:
        'COMPOSIO_TOOLKIT_VERSION_GITHUB is not set on the server. After editing .env, fully restart `next dev` / `next start`.',
    };
  }
  const normalized = raw.trim().replace(/^v/i, '');
  if (normalized.toLowerCase() === 'latest') {
    return {
      raw,
      normalized: undefined,
      error:
        'COMPOSIO_TOOLKIT_VERSION_GITHUB cannot be "latest" — manual execution requires a pinned version.',
    };
  }
  return { raw, normalized, error: undefined };
}

function readGithubConnectedAccountId(): string | undefined {
  const raw = process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

type SdkOutcome =
  | { kind: 'success'; envelope: ComposioExecuteEnvelope; raw: unknown }
  | { kind: 'error'; error: unknown };

async function runViaSdk(args: {
  toolkitVersion: string;
  connectedAccountId: string | undefined;
  toolArguments: Record<string, unknown>;
}): Promise<SdkOutcome> {
  try {
    const composio = new Composio({
      toolkitVersions: { github: args.toolkitVersion },
    });

    const raw = await composio.tools.execute(TOOL_SLUG, {
      userId: COMPOSIO_USER_ID,
      arguments: args.toolArguments,
      version: args.toolkitVersion,
      ...(args.connectedAccountId
        ? { connectedAccountId: args.connectedAccountId }
        : {}),
    });

    const cloned = safeClone(raw) as ComposioExecuteEnvelope | undefined;
    return {
      kind: 'success',
      envelope: cloned ?? {},
      raw: cloned,
    };
  } catch (err) {
    return { kind: 'error', error: safeClone(serializeError(err)) };
  }
}

/**
 * Lightweight repository projection used by the dashboard table. We pass
 * everything else from the upstream payload through unchanged via
 * `cliFallbackResult` for power users.
 */
type RepoSummary = {
  name: string | null;
  full_name: string | null;
  visibility: string | null;
  language: string | null;
  updated_at: string | null;
  html_url: string | null;
  private: boolean | null;
  description: string | null;
};

function extractRepositories(envelope: ComposioExecuteEnvelope | undefined): RepoSummary[] {
  if (!envelope || envelope.successful === false) return [];
  const data = envelope.data as Record<string, unknown> | undefined;
  const list = (data?.repositories ?? data?.items ?? data) as unknown;
  if (!Array.isArray(list)) return [];
  return list.map((entry) => {
    const r = entry as Record<string, unknown>;
    const visibility =
      typeof r.visibility === 'string'
        ? r.visibility
        : typeof r.private === 'boolean'
        ? r.private
          ? 'private'
          : 'public'
        : null;
    return {
      name: typeof r.name === 'string' ? r.name : null,
      full_name: typeof r.full_name === 'string' ? r.full_name : null,
      visibility,
      language: typeof r.language === 'string' ? r.language : null,
      updated_at: typeof r.updated_at === 'string' ? r.updated_at : null,
      html_url: typeof r.html_url === 'string' ? r.html_url : null,
      private: typeof r.private === 'boolean' ? r.private : null,
      description: typeof r.description === 'string' ? r.description : null,
    };
  });
}

export async function POST(request: Request) {
  const startedAt = Date.now();

  if (!process.env.COMPOSIO_API_KEY) {
    return NextResponse.json(
      { ok: false, error: 'COMPOSIO_API_KEY is not set on the server.' },
      { status: 500 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    arguments?: Record<string, unknown>;
  };
  const toolArguments = { ...DEFAULT_ARGS, ...(body.arguments ?? {}) };

  const version = readGithubToolkitVersion();
  const connectedAccountId = readGithubConnectedAccountId();

  const diagnostics = {
    userId: COMPOSIO_USER_ID,
    toolkitVersion: version.normalized ?? null,
    toolkitVersionEnvName: 'COMPOSIO_TOOLKIT_VERSION_GITHUB',
    toolkitVersionEnvValue: version.raw ?? null,
    connectedAccountId: connectedAccountId ?? null,
    connectedAccountEnvName: 'COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID',
  };

  if (!version.normalized) {
    return NextResponse.json(
      {
        ok: false,
        mode: 'none' as const,
        tool: TOOL_SLUG,
        arguments: toolArguments,
        durationMs: Date.now() - startedAt,
        diagnostics,
        sdkResult: null,
        sdkError: { code: 'MISSING_TOOLKIT_VERSION', message: version.error },
        cliFallbackResult: null,
        cliFallbackError: null,
        repositories: [] as RepoSummary[],
      },
      { status: 500 },
    );
  }

  const sdkOutcome = await runViaSdk({
    toolkitVersion: version.normalized,
    connectedAccountId,
    toolArguments,
  });

  const sdkSucceeded =
    sdkOutcome.kind === 'success' && sdkOutcome.envelope.successful !== false;
  const sdkResult = sdkOutcome.kind === 'success' ? sdkOutcome.raw : null;
  const sdkError =
    sdkOutcome.kind === 'error'
      ? sdkOutcome.error
      : sdkOutcome.kind === 'success' && sdkOutcome.envelope.successful === false
      ? safeClone({
          name: 'ComposioExecuteUnsuccessful',
          message: sdkOutcome.envelope.error ?? 'Composio returned successful=false',
          envelope: sdkOutcome.envelope,
        })
      : null;

  let cliFallbackResult: {
    command: string[];
    stdout: string;
    stderr: string;
    parsed: unknown;
  } | null = null;
  let cliFallbackError: {
    command: string[];
    error: unknown;
    stdout: string | null;
    stderr: string | null;
  } | null = null;
  let cliEnvelope: ComposioExecuteEnvelope | undefined;
  let cliSucceeded = false;

  if (!sdkSucceeded) {
    const cli = await executeViaCli(TOOL_SLUG, toolArguments);
    if (cli.kind === 'success') {
      cliFallbackResult = {
        command: cli.invocation.command,
        stdout: cli.invocation.stdout,
        stderr: cli.invocation.stderr,
        parsed: cli.invocation.parsed,
      };
      cliEnvelope = envelopeFromCli(cli.invocation);
      cliSucceeded = cliEnvelope?.successful === true;
    } else {
      cliFallbackError = {
        command: cli.command,
        error: cli.error,
        stdout: cli.stdout,
        stderr: cli.stderr,
      };
    }
  }

  const overallOk = sdkSucceeded || cliSucceeded;
  const mode: 'sdk' | 'cli' | 'none' = sdkSucceeded
    ? 'sdk'
    : cliSucceeded
    ? 'cli'
    : 'none';

  const repositories = sdkSucceeded
    ? extractRepositories(sdkOutcome.kind === 'success' ? sdkOutcome.envelope : undefined)
    : extractRepositories(cliEnvelope);

  return NextResponse.json(
    {
      ok: overallOk,
      mode,
      tool: TOOL_SLUG,
      arguments: toolArguments,
      durationMs: Date.now() - startedAt,
      diagnostics,
      repositories,
      sdkResult,
      sdkError,
      cliFallbackResult,
      cliFallbackError,
    },
    { status: overallOk ? 200 : 502 },
  );
}

export async function GET() {
  const version = readGithubToolkitVersion();
  return NextResponse.json({
    ok: true,
    message: `POST to run ${TOOL_SLUG} via Composio without Anthropic.`,
    tool: TOOL_SLUG,
    userId: COMPOSIO_USER_ID,
    defaultArguments: DEFAULT_ARGS,
    diagnostics: {
      userId: COMPOSIO_USER_ID,
      toolkitVersion: version.normalized ?? null,
      toolkitVersionEnvValue: version.raw ?? null,
      connectedAccountId: readGithubConnectedAccountId() ?? null,
    },
  });
}
