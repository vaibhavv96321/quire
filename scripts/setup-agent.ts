// Run once: creates (or updates) the Quire agent and its environment on the
// Claude Platform, and saves their ids to .quire-agent.json.
//   npm run setup-agent
import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import { AGENT_FILE, MODEL, SYSTEM_PROMPT, loadAgentIds, toolDefinitions } from "../server/agent.ts";

const client = new Anthropic();
const config = { name: "Quire notebook agent", model: MODEL, system: SYSTEM_PROMPT, tools: toolDefinitions() };
const saved = loadAgentIds();

if (saved) {
  const current = await client.beta.agents.retrieve(saved.agentId);
  const agent = await client.beta.agents.update(saved.agentId, { ...config, version: current.version });
  console.log(`Updated agent ${agent.id} to version ${agent.version}.`);
} else {
  // The agent's tools all run in this app, so its cloud workspace needs no network.
  const environment = await client.beta.environments.create({
    name: "quire-notebook",
    config: { type: "cloud", networking: { type: "limited", allow_package_managers: false, allow_mcp_servers: false } },
  });
  const agent = await client.beta.agents.create(config);
  fs.writeFileSync(AGENT_FILE, JSON.stringify({ agentId: agent.id, environmentId: environment.id }, null, 2));
  console.log(`Created agent ${agent.id} and environment ${environment.id}; saved to .quire-agent.json.`);
}
