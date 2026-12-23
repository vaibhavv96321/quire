import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { makeTools, toolDefinitions } from "./agent.ts";
import { Store, fromMarkdown, toMarkdown } from "./db.ts";

const fresh = () => new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "quire-")), "db.json"));
const run = async (tools: ReturnType<typeof makeTools>, name: string, input: object) => {
  const tool = tools.find((t) => t.name === name)!;
  return String(await tool.run(input as never));
};

test("Markdown becomes the right blocks", () => {
  const blocks = fromMarkdown("# Title\n- [x] done\n- [ ] open\n- item\n> quote\n---\n```\ncode line\n```\n| A | B |\n|---|---|\n| 1 | 2 |\nplain");
  assert.deepEqual(blocks.map((b) => b.type), ["h1", "todo", "todo", "bullet", "quote", "divider", "code", "table", "p"]);
  assert.equal(blocks[1].checked, true);
  assert.equal(blocks[6].text, "code line");
  assert.deepEqual(blocks[7].rows, [["A", "B"], ["1", "2"]]);
});

test("pages read back as Markdown with block ids", () => {
  const store = fresh();
  const md = toMarkdown(store.get("welcome")!);
  assert.match(md, /^# Welcome to Quire \(page welcome\)/);
  assert.match(md, /\[[0-9a-f]{8}\] - \[ \] Type \//);
});

test("agent edits are marked, and undo puts the page back", async () => {
  const store = fresh();
  const before = structuredClone(store.get("welcome")!.blocks);
  const tools = makeTools(store, "chg1");
  await run(tools, "add_blocks", { page_id: "welcome", markdown: "## Added\n- one", after_block_id: null });
  const first = store.get("welcome")!.blocks[0].id;
  await run(tools, "update_block", { page_id: "welcome", block_id: first, markdown: "Rewritten intro" });

  const page = store.get("welcome")!;
  assert.equal(page.blocks[0].text, "Rewritten intro");
  assert.equal(page.blocks[0].id, first, "a one-block rewrite keeps its id");
  assert.equal(page.blocks.filter((b) => b.change === "chg1").length, 3);
  assert.equal(store.pendingChanges().length, 1, "one change per page per turn");
  assert.equal(store.pendingChanges()[0].summary.length, 2);

  store.undo("chg1");
  assert.deepEqual(store.get("welcome")!.blocks, before);
  assert.equal(store.pendingChanges().length, 0);
});

test("keep clears the marks and the snapshot", async () => {
  const store = fresh();
  await run(makeTools(store, "chg2"), "add_blocks", { page_id: "reading", markdown: "New line", after_block_id: null });
  store.keep("chg2");
  assert.ok(store.get("reading")!.blocks.every((b) => !b.change));
  assert.equal(store.pendingChanges().length, 0);
  assert.equal(store.get("reading")!.blocks.at(-1)!.text, "New line");
});

test("undoing a created page deletes it", async () => {
  const store = fresh();
  const out = await run(makeTools(store, "chg3"), "create_page", { title: "Trip", parent_id: "welcome", icon: "✈️", markdown: "# Day 1\n- [ ] Pack" });
  const id = out.match(/page (\w+)/)![1];
  assert.equal(store.get(id)!.parentId, "welcome");
  store.undo("chg3");
  assert.equal(store.get(id), undefined);
});

test("bad ids come back as errors the agent can act on", async () => {
  const store = fresh();
  await assert.rejects(() => run(makeTools(store, "x"), "delete_block", { page_id: "welcome", block_id: "nope" }), /read_page/);
  await assert.rejects(() => run(makeTools(store, "x"), "read_page", { page_id: "nope" }), /No page/);
});

test("deleting a page deletes the pages inside it", () => {
  const store = fresh();
  store.remove("welcome");
  assert.equal(store.get("reading"), undefined);
});

test("tool definitions match the runnable tools", () => {
  const defs = toolDefinitions();
  const runnable = makeTools(fresh(), "x").map((t) => t.name);
  assert.deepEqual(defs.map((d) => d.name), runnable);
  for (const d of defs) assert.equal(d.input_schema.type, "object");
});
