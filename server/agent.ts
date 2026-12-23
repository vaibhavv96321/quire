// The Quire agent: a Claude Managed Agent whose only tools are the pages in this
// notebook. Anthropic runs the agent loop; this server answers each tool call.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import fs from "node:fs";
import { z } from "zod/v4";
import { fromMarkdown, newId, toMarkdown, type Block, type Store } from "./db.ts";

export const MODEL = "claude-opus-5-6";
export const AGENT_FILE = new URL("../.quire-agent.json", import.meta.url);

export const SYSTEM_PROMPT = `You are the writing and planning partner inside Quire, a notebook made of pages and blocks.

You can see and change the notebook only through your tools. Pages nest under other pages. Every block has an id shown in brackets, like [a1b2c3d4]; use those ids to change or delete one block.

Write content as Markdown: # / ## / ### headings, "- " bullets, "- [ ] " to-dos, "> " quotes, fenced code, "---" dividers and | pipe | tables |.

How to work:
- Read a page before you change it, and change only what the request needs. Add to a page rather than rewriting it unless asked.
- Each user message says which page the person has open. "This page" means that one.
- The person sees your edits live, marked in the margin, and can keep or undo them, so make the edit rather than asking for permission.
- When you finish, say in one or two sentences what you changed and where. Don't repeat the content you wrote.`;

// One schema per tool, shared by the agent definition (setup) and the runtime.
const schemas = {
  list_pages: z.object({}),
  read_page: z.object({ page_id: z.string().describe("Page id") }),
  search_pages: z.object({ query: z.string().describe("Words to find in page titles and text") }),
  create_page: z.object({
    title: z.string(),
    parent_id: z.string().nullable().describe("Page to nest under, or null for a top-level page"),
    icon: z.string().describe("One emoji, or an empty string"),
    markdown: z.string().describe("The page content as Markdown"),
  }),
  add_blocks: z.object({
    page_id: z.string(),
    markdown: z.string().describe("Content to add, as Markdown"),
    after_block_id: z.string().nullable().describe("Insert after this block, or null to add at the end"),
  }),
  update_block: z.object({
    page_id: z.string(),
    block_id: z.string(),
    markdown: z.string().describe("The block's new content as Markdown; may become several blocks"),
  }),
  set_todo: z.object({ page_id: z.string(), block_id: z.string(), checked: z.boolean() }),
  delete_block: z.object({ page_id: z.string(), block_id: z.string() }),
  rename_page: z.object({ page_id: z.string(), title: z.string() }),
};

const descriptions: Record<keyof typeof schemas, string> = {
  list_pages: "List every page: id, title and the id of the page it is nested under.",
  read_page: "Read one page as Markdown, with each block's id in brackets.",
  search_pages: "Find pages whose title or text contains the query.",
  create_page: "Create a new page with Markdown content.",
  add_blocks: "Add Markdown content to a page, at the end or after a given block.",
  update_block: "Replace one block's content.",
  set_todo: "Tick or untick a to-do block.",
  delete_block: "Delete one block.",
  rename_page: "Change a page's title.",
};

/** The custom tool list for agents.create / agents.update. */
export function toolDefinitions() {
  return Object.entries(schemas).map(([name, schema]) => {
    const { $schema, ...input_schema } = z.toJSONSchema(schema) as Record<string, unknown>;
    return { type: "custom" as const, name, description: descriptions[name as keyof typeof schemas], input_schema: input_schema as { type: "object" } };
  });
}

/** The runnable tools for one agent turn; every write is filed under `change`. */
export function makeTools(store: Store, change: string) {
  const mark = (blocks: Block[]) => blocks.map((b) => ({ ...b, change }));
  const findBlock = (pageId: string, blockId: string) => {
    const page = store.get(pageId);
    if (!page) throw new Error(`No page with id ${pageId}. Call list_pages to see the ids.`);
    const i = page.blocks.findIndex((b) => b.id === blockId);
    if (i < 0) throw new Error(`Page ${pageId} has no block ${blockId}. Call read_page to see the ids.`);
    return i;
  };
  const tool = <K extends keyof typeof schemas>(name: K, run: (input: z.infer<(typeof schemas)[K]>) => string) =>
    betaZodTool({ name, description: descriptions[name], inputSchema: schemas[name], run: async (input) => run(input as z.infer<(typeof schemas)[K]>) });

  return [
    tool("list_pages", () => JSON.stringify(store.list().map(({ id, title, parentId }) => ({ id, title, parent_id: parentId })))),
    tool("read_page", ({ page_id }) => {
      const page = store.get(page_id);
      if (!page) throw new Error(`No page with id ${page_id}`);
      return toMarkdown(page);
    }),
    tool("search_pages", ({ query }) => JSON.stringify(store.search(query))),
    tool("create_page", ({ title, parent_id, icon, markdown }) => {
      const page = store.create({ title, parentId: parent_id, icon, blocks: fromMarkdown(markdown) }, change);
      return `Created page ${page.id} with ${page.blocks.length} blocks.`;
    }),
    tool("add_blocks", ({ page_id, markdown, after_block_id }) => {
      const blocks = mark(fromMarkdown(markdown));
      const at = after_block_id ? findBlock(page_id, after_block_id) + 1 : undefined;
      store.agentEdit(page_id, change, `Added ${blocks.length} ${blocks.length === 1 ? "block" : "blocks"}`, (page) => {
        page.blocks.splice(at ?? page.blocks.length, 0, ...blocks);
      });
      return `Added blocks ${blocks.map((b) => b.id).join(", ")}.`;
    }),
    tool("update_block", ({ page_id, block_id, markdown }) => {
      const i = findBlock(page_id, block_id);
      const blocks = mark(fromMarkdown(markdown));
      if (blocks.length === 1) blocks[0].id = block_id;
      store.agentEdit(page_id, change, "Rewrote a block", (page) => page.blocks.splice(i, 1, ...blocks));
      return `Updated block ${block_id}.`;
    }),
    tool("set_todo", ({ page_id, block_id, checked }) => {
      const i = findBlock(page_id, block_id);
      store.agentEdit(page_id, change, checked ? "Ticked a to-do" : "Unticked a to-do", (page) => {
        Object.assign(page.blocks[i], { checked, change });
      });
      return "Done.";
    }),
    tool("delete_block", ({ page_id, block_id }) => {
      const i = findBlock(page_id, block_id);
      store.agentEdit(page_id, change, "Deleted a block", (page) => page.blocks.splice(i, 1));
      return `Deleted block ${block_id}.`;
    }),
    tool("rename_page", ({ page_id, title }) => {
      store.agentEdit(page_id, change, `Renamed the page to “${title}”`, (page) => (page.title = title));
      return "Renamed.";
    }),
  ];
}

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: unknown }
  | { type: "tool_done"; name: string; isError: boolean }
  | { type: "done"; change: string }
  | { type: "error"; message: string };

interface AgentIds { agentId: string; environmentId: string }

export function loadAgentIds(): AgentIds | null {
  return fs.existsSync(AGENT_FILE) ? JSON.parse(fs.readFileSync(AGENT_FILE, "utf8")) : null;
}

type StreamEvent = Anthropic.Beta.Sessions.BetaManagedAgentsStreamSessionEvents;

export class QuireAgent {
  private client = new Anthropic();
  constructor(private store: Store, private ids: AgentIds) {}

  async createSession() {
    const session = await this.client.beta.sessions.create({
      agent: this.ids.agentId,
      environment_id: this.ids.environmentId,
      async_tools: { type: "enabled" },
      title: "Quire notebook chat",
    });
    return session.id;
  }

  /** Send one message and stream the turn until the agent is done. */
  async runTurn(sessionId: string, text: string, onEvent: (e: AgentEvent) => void, signal: AbortSignal) {
    const change = newId();
    const sessions = this.client.beta.sessions;

    // Everything already in the session belongs to earlier turns.
    const seen = new Set<string>();
    for await (const event of sessions.events.list(sessionId)) if ("id" in event) seen.add(event.id);

    const runner = sessions.events.toolRunner(sessionId, { tools: makeTools(this.store, change), maxIdleMs: 0, signal });
    const tools = (async () => {
      for await (const call of runner) onEvent({ type: "tool_done", name: call.name, isError: call.isError });
    })();

    let done = false;
    const handle = (event: StreamEvent) => {
      if (!("id" in event) || seen.has(event.id)) return;
      seen.add(event.id);
      switch (event.type) {
        case "agent.message":
          for (const block of event.content) if (block.type === "text") onEvent({ type: "text", text: block.text });
          break;
        case "agent.custom_tool_use":
          onEvent({ type: "tool", name: event.name, input: event.input });
          break;
        case "session.error":
          onEvent({ type: "error", message: JSON.stringify(event.error ?? event) });
          break;
        case "session.status_idle":
          if (event.stop_reason.type !== "requires_action") done = true;
          break;
        case "session.status_terminated":
          done = true;
          break;
      }
    };

    try {
      let first = true;
      while (!done && !signal.aborted) {
        // Open the stream before sending (or before reading history on a reconnect),
        // so no event falls in between.
        const stream = await sessions.events.stream(sessionId, {}, { signal });
        try {
          if (first) {
            first = false;
            await sessions.events.send(sessionId, { events: [{ type: "user.message", content: [{ type: "text", text }] }] }, { signal });
          } else {
            await new Promise((r) => setTimeout(r, 1000));
            for await (const event of sessions.events.list(sessionId)) handle(event);
          }
          for await (const event of stream) {
            handle(event);
            if (done) break;
          }
        } catch (error) {
          if (signal.aborted) throw error;
          console.warn("Agent stream dropped, reconnecting:", error);
        } finally {
          stream.controller.abort();
        }
      }
    } finally {
      runner.abort();
      await tools.catch(() => {});
    }
    onEvent({ type: "done", change });
  }
}
