import { NextResponse } from 'next/server';
import { anthropic } from '@ai-sdk/anthropic';
import { generateText, stepCountIs, type ToolSet } from 'ai';
import {
  createComposio,
  getGithubConnectedAccountId,
  getToolkitVersions,
} from '@/lib/composio';
import { executeViaCli } from '@/lib/composio-cli';
import { safeClone, serializeError } from '@/lib/serialize';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const COMPOSIO_USER_ID = process.env.COMPOSIO_USER_ID ?? 'default';
const PRIMARY_TOOL = 'GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER';

type LogEntry = {
  ts: string;
  level: 'info' | 'tool' | 'ok' | 'error';
  msg: string;
};

type ToolCallSummary = {
  toolCallId: string;
  toolName: string;
  args: unknown;
  /** Full raw tool output exactly as the SDK received it. */
  result?: unknown;
  /** Serialized error if the tool call failed. */
  error?: unknown;
};

function logLine(logs: LogEntry[], level: LogEntry['level'], msg: string) {
  logs.push({ ts: new Date().toISOString(), level, msg });
}

export async function POST(request: Request) {
  const logs: LogEntry[] = [];
  try {
    const body = (await request.json().catch(() => ({}))) as { prompt?: string };
    const prompt = (body.prompt ?? '').trim();

    if (!prompt) {
      return NextResponse.json(
        { error: 'Prompt is required.', logs },
        { status: 400 },
      );
    }

    if (!process.env.ANTHROPIC_API_KEY) {
      return NextResponse.json(
        { error: 'ANTHROPIC_API_KEY is not set on the server.', logs },
        { status: 500 },
      );
    }

    if (!process.env.COMPOSIO_API_KEY) {
      return NextResponse.json(
        { error: 'COMPOSIO_API_KEY is not set on the server.', logs },
        { status: 500 },
      );
    }

    logLine(logs, 'info', `Composio user id: ${COMPOSIO_USER_ID}`);

    const envGithubVersion = process.env.COMPOSIO_TOOLKIT_VERSION_GITHUB;
    const toolkitVersions = getToolkitVersions();
    const versionSummary = Object.entries(toolkitVersions)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    if (versionSummary) {
      logLine(logs, 'info', `Toolkit versions: ${versionSummary}`);
    } else {
      logLine(
        logs,
        'error',
        `No toolkit versions configured. process.env.COMPOSIO_TOOLKIT_VERSION_GITHUB = ${
          envGithubVersion === undefined ? '(unset)' : JSON.stringify(envGithubVersion)
        }. After editing .env, fully restart \`next dev\` so Next.js reloads it.`,
      );
    }
    logLine(logs, 'info', 'Loading Composio toolset...');

    const composio = createComposio('vercel');

    const connectedAccountId = getGithubConnectedAccountId();
    if (connectedAccountId) {
      logLine(
        logs,
        'info',
        `Using pinned GitHub connected account: ${connectedAccountId}`,
      );
    }

    /**
     * Modifier passed to `composio.tools.get(..., modifiers)`. The Vercel
     * provider builds the execute body with `{ userId, arguments, ... }` —
     * this hook lets us inject `connectedAccountId` for github tools so the
     * agent flow targets the same connected account as the debug endpoint.
     */
    const githubModifiers = connectedAccountId
      ? {
          beforeExecute: ({
            toolkitSlug,
            params,
          }: {
            toolSlug: string;
            toolkitSlug: string;
            params: Record<string, unknown>;
          }) => {
            if (toolkitSlug === 'github') {
              return { ...params, connectedAccountId };
            }
            return params;
          },
        }
      : undefined;

    let tools: ToolSet = {};
    try {
      const primary = (await composio.tools.get(
        COMPOSIO_USER_ID,
        { tools: [PRIMARY_TOOL] },
        githubModifiers,
      )) as ToolSet;
      tools = { ...tools, ...primary };
      logLine(logs, 'ok', `Loaded primary tool: ${PRIMARY_TOOL}`);
    } catch (err) {
      logLine(
        logs,
        'error',
        `Could not load primary tool ${PRIMARY_TOOL}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      const toolkit = (await composio.tools.get(
        COMPOSIO_USER_ID,
        { toolkits: ['github'], limit: 24 },
        githubModifiers,
      )) as ToolSet;
      tools = { ...toolkit, ...tools };
      logLine(logs, 'ok', `Loaded GitHub toolkit (${Object.keys(toolkit).length} tools)`);
    } catch (err) {
      logLine(
        logs,
        'error',
        `Could not load GitHub toolkit: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    /**
     * Wrap the GitHub list-repos tool's execute fn so the agent flow gets the
     * same CLI fallback as /api/debug-github-repos. If the SDK throws OR
     * returns `{ successful: false }`, we re-run the same call via the
     * Composio CLI and return its parsed envelope to Anthropic.
     */
    let cliFallbackUsed = false;
    const primaryTool = tools[PRIMARY_TOOL];
    if (primaryTool?.execute) {
      const sdkExecute = primaryTool.execute.bind(primaryTool);

      const wrappedExecute: typeof primaryTool.execute = async (
        input,
        options,
      ) => {
        const callInput = (input ?? {}) as Record<string, unknown>;
        try {
          const sdkResult = await sdkExecute(input, options);
          if (
            sdkResult &&
            typeof sdkResult === 'object' &&
            'successful' in (sdkResult as Record<string, unknown>) &&
            (sdkResult as { successful?: boolean }).successful === false
          ) {
            logLine(
              logs,
              'tool',
              `${PRIMARY_TOOL}: SDK returned successful=false → trying CLI fallback`,
            );
            const cli = await executeViaCli(PRIMARY_TOOL, callInput);
            if (cli.kind === 'success' && cli.invocation.parsed !== undefined) {
              cliFallbackUsed = true;
              logLine(logs, 'ok', `${PRIMARY_TOOL}: CLI fallback succeeded`);
              return cli.invocation.parsed;
            }
            logLine(
              logs,
              'error',
              `${PRIMARY_TOOL}: CLI fallback also failed; returning SDK envelope`,
            );
            return sdkResult;
          }
          return sdkResult;
        } catch (sdkErr) {
          const msg = sdkErr instanceof Error ? sdkErr.message : String(sdkErr);
          logLine(
            logs,
            'tool',
            `${PRIMARY_TOOL}: SDK threw (${msg}) → trying CLI fallback`,
          );
          const cli = await executeViaCli(PRIMARY_TOOL, callInput);
          if (cli.kind === 'success' && cli.invocation.parsed !== undefined) {
            cliFallbackUsed = true;
            logLine(logs, 'ok', `${PRIMARY_TOOL}: CLI fallback succeeded`);
            return cli.invocation.parsed;
          }
          logLine(logs, 'error', `${PRIMARY_TOOL}: CLI fallback failed too`);
          throw sdkErr;
        }
      };

      tools = {
        ...tools,
        [PRIMARY_TOOL]: { ...primaryTool, execute: wrappedExecute },
      };
    }

    const toolNames = Object.keys(tools);
    if (toolNames.length === 0) {
      return NextResponse.json(
        {
          error:
            'No GitHub tools available. Make sure the GitHub app is connected in Composio for this user id.',
          logs,
        },
        { status: 502 },
      );
    }

    logLine(logs, 'info', `Calling Anthropic with ${toolNames.length} tool(s)...`);

    const toolCalls: ToolCallSummary[] = [];

    const result = await generateText({
      model: anthropic('claude-opus-4-6'),
      tools,
      prompt,
      stopWhen: stepCountIs(8),
      onStepFinish: (step) => {
        const errors = new Map<string, unknown>();
        for (const part of step.content ?? []) {
          if (part.type === 'tool-error') {
            errors.set(part.toolCallId, part.error);
          }
        }

        for (const call of step.toolCalls ?? []) {
          logLine(logs, 'tool', `tool call: ${call.toolName}`);
          const matchingResult = step.toolResults?.find(
            (r) => r.toolCallId === call.toolCallId,
          );
          const rawError = errors.get(call.toolCallId);

          toolCalls.push({
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            args: safeClone(call.input),
            result: matchingResult
              ? safeClone((matchingResult as { output: unknown }).output)
              : undefined,
            error: rawError !== undefined ? safeClone(serializeError(rawError)) : undefined,
          });

          if (rawError !== undefined) {
            const msg = rawError instanceof Error ? rawError.message : String(rawError);
            logLine(logs, 'error', `tool error: ${call.toolName} — ${msg}`);
          } else if (!matchingResult) {
            logLine(logs, 'info', `no result returned for ${call.toolName} (yet)`);
          }
        }
      },
    });

    logLine(logs, 'ok', `Done. Steps used: ${result.steps.length}`);

    return NextResponse.json({
      text: result.text,
      toolCalls,
      steps: result.steps.length,
      availableTools: toolNames,
      toolkitVersions,
      connectedAccountId: connectedAccountId ?? null,
      cliFallbackUsed,
      logs,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logLine(logs, 'error', message);
    return NextResponse.json({ error: message, logs }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    message: 'POST { prompt: string } to run the agent.',
    primaryTool: PRIMARY_TOOL,
    user: COMPOSIO_USER_ID,
  });
}
