import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QuireAgent, loadAgentIds, type AgentEvent } from "./agent.ts";
import { Store } from "./db.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const store = new Store(process.env.QUIRE_DATA ?? path.join(root, "data", "quire.json"));
const port = Number(process.env.PORT ?? 3000);
const app = express();
app.use(express.json({ limit: "5mb" }));

const ids = loadAgentIds();
const agent = ids ? new QuireAgent(store, ids) : null;

// ---------- pages ----------
app.get("/api/pages", (_req, res) => res.json({ pages: store.list(), changes: store.pendingChanges().map(({ before, ...c }) => c) }));
app.get("/api/pages/:id", (req, res) => {
  const page = store.get(req.params.id);
  page ? res.json(page) : res.status(404).json({ error: "This page doesn't exist any more." });
});
app.post("/api/pages", (req, res) => res.json(store.create({ title: req.body.title ?? "Untitled", parentId: req.body.parentId ?? null })));
app.put("/api/pages/:id", (req, res) => {
  const { title, icon, blocks } = req.body;
  res.json(store.put(req.params.id, { title, icon, blocks }));
});
app.delete("/api/pages/:id", (req, res) => (store.remove(req.params.id), res.json({ ok: true })));
app.post("/api/changes/:id/:action", (req, res) => {
  if (req.params.action === "keep") store.keep(req.params.id);
  else if (req.params.action === "undo") store.undo(req.params.id);
  else return res.status(400).json({ error: "Use keep or undo." });
  res.json({ ok: true });
});

// ---------- live updates: every page change is pushed to every open tab ----------
app.get("/api/events", (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (e: { pageId: string }) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  store.events.on("change", send);
  req.on("close", () => (clearInterval(ping), store.events.off("change", send)));
});

// ---------- agent ----------
app.get("/api/agent", (_req, res) =>
  res.json(agent ? { ready: true } : { ready: false, reason: "Run npm run setup-agent, then restart Quire." }),
);
app.post("/api/agent/chat", async (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (e: AgentEvent | { type: "session"; id: string }) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  if (!agent) {
    send({ type: "error", message: "The agent isn't set up yet. Run npm run setup-agent, then restart Quire." });
    return res.end();
  }
  const stop = new AbortController();
  res.on("close", () => stop.abort());
  try {
    const { message, pageId } = req.body as { message: string; pageId?: string; sessionId?: string };
    const sessionId = req.body.sessionId || (await agent.createSession());
    send({ type: "session", id: sessionId });
    const page = pageId ? store.get(pageId) : undefined;
    const context = page ? `(I have the page “${page.title}” open, id ${page.id}.)\n\n` : "";
    await agent.runTurn(sessionId, context + message, send, stop.signal);
  } catch (error) {
    if (!stop.signal.aborted) send({ type: "error", message: explain(error) });
  }
  res.end();
});

function explain(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  if (/api.?key|auth|401|credential/i.test(msg)) return "Quire couldn't sign in to the Claude API. Run ant auth login or set ANTHROPIC_API_KEY, then restart Quire.";
  return `The agent stopped with an error: ${msg}`;
}

// ---------- the app itself ----------
if (process.env.NODE_ENV === "production") {
  app.use(express.static(path.join(root, "dist")));
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(root, "dist", "index.html")));
} else {
  const { createServer } = await import("vite");
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: "spa" });
  app.use(vite.middlewares);
}

app.listen(port, () => console.log(`Quire is running at http://localhost:${port}${agent ? "" : "  (agent not set up: npm run setup-agent)"}`));
