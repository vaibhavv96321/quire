# Quire

A Notion-style notebook prototype: nested pages, a block editor, tables, and a Claude agent that reads and writes your pages. Anything the agent writes is stitched in the margin until you keep it or undo it.

## Run it

Needs Node.js 22.23 or newer.

```bash
npm install
npm run dev          # http://localhost:3000
```

The editor works without the agent. To turn the agent on:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm run setup-agent  # once: creates the agent and its environment, saves the ids to .quire-agent.json
npm run dev
```

Run `npm run setup-agent` again after you change the agent's prompt or tools in `server/agent.ts`; it updates the same agent instead of creating a new one.

## How it's built

- **Editor** (`src/`): React. Each block is a text box; `/` opens the block menu, and `# `, `- `, `[] `, `> `, `---` and ```` ``` ```` turn a line into that block.
- **Storage** (`server/db.ts`): one JSON file in `data/`. Every agent turn is one change per page, with a snapshot taken before it, so Undo puts the page back exactly.
- **Live updates**: the server pushes every page change to open tabs, so you watch the agent write.
- **Agent** (`server/agent.ts`): a Claude Managed Agent (beta) on Claude Opus 5.6. Anthropic runs the agent loop; its only tools are Quire's nine page tools, which this server runs. Pages travel to the agent as Markdown with block ids.

Managed Agents bills session runtime on top of tokens and keeps session history until you delete it. Async tools are on for each session, so the agent can keep working while a tool runs. Claude Opus 5.6 needs 30-day data retention on your Claude Platform account.

## Tests

```bash
npm test         # storage, Markdown, the agent's tools, keep and undo
npm run typecheck
```

## Not in this prototype

One user only (no accounts or sharing); the last write wins if you and the agent edit the same block at once; no drag-and-drop, images, database views or offline sync.
