import { Composio } from '@composio/core';
import { VercelProvider } from '@composio/vercel';

/**
 * Centralized Composio client construction.
 *
 * - Reads toolkit versions from server-only env vars.
 * - Never falls back to "latest" — manual execution requires a pinned version.
 * - Versions are surfaced via {@link getToolkitVersions} so callers can also
 *   pass `version` to `tools.execute()` for belt-and-suspenders.
 */

const GITHUB_VERSION_ENV = 'COMPOSIO_TOOLKIT_VERSION_GITHUB';

/** Strip a leading `v` so the dashboard form (`v20260501_01`) and the API form (`20260501_01`) both work. */
function normalizeVersion(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/^v/i, '');
}

export function getToolkitVersions(): Record<string, string> {
  const versions: Record<string, string> = {};
  const github = normalizeVersion(process.env[GITHUB_VERSION_ENV]);
  if (github) versions.github = github;
  return versions;
}

export function getGithubToolkitVersion(): string | undefined {
  return getToolkitVersions().github;
}

/** Returns the pinned GitHub connected account id if `COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID` is set. */
export function getGithubConnectedAccountId(): string | undefined {
  const raw = process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID;
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

type ProviderOption = 'vercel' | 'default';

/**
 * Build a Composio client with toolkit versions configured globally.
 *
 * @param provider 'vercel' for the agent route (returns Vercel AI SDK tools);
 *                 'default' for direct manual execution debug.
 */
export function createComposio(provider: ProviderOption = 'default') {
  const toolkitVersions = getToolkitVersions();
  const config: ConstructorParameters<typeof Composio>[0] =
    Object.keys(toolkitVersions).length > 0 ? { toolkitVersions } : {};

  if (provider === 'vercel') {
    return new Composio({ ...config, provider: new VercelProvider() });
  }
  return new Composio(config);
}
