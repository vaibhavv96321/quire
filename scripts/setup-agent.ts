// Run once: creates (or updates) the Quire agent and its environment on the
// Claude Platform, and saves their ids to .quire-agent.json.
//   npm run setup-agent
import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import { AGENT_FILE, MODEL, SYSTEM_PROMPT, loadAgentIds, toolDefinitions } from "../server/agent.ts";

const ENVIRONMENT_NAME = "quire-notebook";
const client = new Anthropic();

try {
  await setUp();
} catch (error) {
  if (error instanceof Anthropic.APIError && /credit balance/i.test(error.message)) {
    console.error("Your Claude Console account has no API credits. Add some under Plans & Billing at platform.claude.com, then run npm run setup-agent again.");
    process.exit(1);
  }
  throw error;
}

async function setUp() {
  const config = { name: "Quire notebook agent", model: MODEL, system: SYSTEM_PROMPT, tools: toolDefinitions() };
  const saved = loadAgentIds();

  if (saved) {
    const current = await client.beta.agents.retrieve(saved.agentId);
    const agent = await client.beta.agents.update(saved.agentId, { ...config, version: current.version });
    console.log(`Updated agent ${agent.id} to version ${agent.version}.`);
  } else {
    // Reuse the environment from an earlier run that stopped before the agent was made.
    let environment;
    for await (const env of client.beta.environments.list()) {
      if (env.name === ENVIRONMENT_NAME && !env.archived_at) {
        environment = env;
        break;
      }
    }
    // The agent's tools all run in this app, so its cloud workspace needs no network.
    environment ??= await client.beta.environments.create({
      name: ENVIRONMENT_NAME,
      config: { type: "cloud", networking: { type: "limited", allow_package_managers: false, allow_mcp_servers: false } },
    });
    const agent = await client.beta.agents.create(config);
    fs.writeFileSync(AGENT_FILE, JSON.stringify({ agentId: agent.id, environmentId: environment.id }, null, 2));
    console.log(`Created agent ${agent.id} and environment ${environment.id}; saved to .quire-agent.json.`);
  }
}
