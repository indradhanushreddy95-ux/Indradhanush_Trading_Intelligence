import { anthropic } from '@ai-sdk/anthropic';
import { generateText, stepCountIs } from 'ai';
import { Composio } from '@composio/core';
import { VercelProvider } from '@composio/vercel';
import * as dotenv from 'dotenv';

dotenv.config();

/** Entity/user id Composio associates connections with (defaults documented in Composio README examples). */
const COMPOSIO_USER_ID = process.env.COMPOSIO_USER_ID ?? 'default';

async function main() {
  const composio = new Composio({ provider: new VercelProvider() });
  
  console.log("Setting up Composio toolset...");
  
  // Connect GitHub via Composio (e.g. CLI): composio link — uses toolkit slug `github`, not `apps`.
  try {
    const tools = await composio.tools.get(COMPOSIO_USER_ID, {
  tools: ['GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER'],
});

    console.log("Starting conversation with the agent...");
    const result = await generateText({
      model: anthropic('claude-opus-4-6'),
      tools,
      prompt:     'List my GitHub repositories. Show only repository names. Keep it short.',
    });

    console.log('Agent Response:\n', result.text);
  } catch (error) {
    console.error("Error running the agent:");
    console.error(error);
    console.log("\nPlease ensure your API keys are set in the .env file.");
  }
}

main().catch(console.error);
