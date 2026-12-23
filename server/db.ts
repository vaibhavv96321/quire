// Quire's storage: one JSON file, pages made of blocks, plus the history that
// lets you undo whatever the agent changed.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

export type BlockType =
  | "p" | "h1" | "h2" | "h3" | "todo" | "bullet" | "quote" | "code" | "divider" | "table";

export interface Block {
  id: string;
  type: BlockType;
  text: string;
  checked?: boolean;
  rows?: string[][];
  /** Set while an agent edit is waiting for you to keep or undo it. */
  change?: string;
}

export interface Page {
  id: string;
  parentId: string | null;
  title: string;
  icon: string;
  blocks: Block[];
  updatedAt: number;
}

/** One agent turn's edits to one page, with what the page looked like before. */
export interface Change {
  id: string;
  pageId: string;
  before: Page | null; // null: the agent created this page
  at: number;
  summary: string[];
}

interface Data {
  pages: Page[];
  changes: Change[];
}

export const newId = () => randomUUID().slice(0, 8);
const clone = <T>(v: T): T => structuredClone(v);

export class Store {
  readonly events = new EventEmitter();
  private data: Data;

  constructor(private file: string) {
    this.data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : seed();
    this.save();
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  private touch(page: Page) {
    page.updatedAt = Date.now();
    this.save();
    this.events.emit("change", { pageId: page.id });
  }

  list() {
    return this.data.pages.map(({ id, parentId, title, icon, updatedAt }) => ({ id, parentId, title, icon, updatedAt }));
  }

  get(id: string) {
    return this.data.pages.find((p) => p.id === id);
  }

  pendingChanges() {
    return this.data.changes;
  }

  create(input: { title: string; parentId?: string | null; icon?: string; blocks?: Block[] }, change?: string) {
    if (input.parentId && !this.get(input.parentId)) throw new Error(`No page with id ${input.parentId}`);
    const page: Page = {
      id: newId(),
      parentId: input.parentId ?? null,
      title: input.title,
      icon: input.icon ?? "",
      blocks: input.blocks?.length ? input.blocks : [{ id: newId(), type: "p", text: "" }],
      updatedAt: Date.now(),
    };
    if (change) {
      this.recordChange(change, page.id, null, `Created page “${page.title}”`);
      page.blocks.forEach((b) => (b.change = change));
    }
    this.data.pages.push(page);
    this.touch(page);
    return page;
  }

  /** Your own edits from the editor: replace the page's title, icon and blocks. */
  put(id: string, patch: Partial<Pick<Page, "title" | "icon" | "blocks" | "parentId">>) {
    const page = this.require(id);
    Object.assign(page, clone(patch));
    this.touch(page);
    return page;
  }

  /** An agent edit: snapshot the page once per change, then apply the edit. */
  agentEdit(id: string, change: string, summary: string, edit: (page: Page) => void) {
    const page = this.require(id);
    this.recordChange(change, id, clone(page), summary);
    edit(page);
    this.touch(page);
    return page;
  }

  remove(id: string) {
    const doomed = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const p of this.data.pages) if (p.parentId && doomed.has(p.parentId) && !doomed.has(p.id)) doomed.add(p.id), (grew = true);
    }
    this.data.pages = this.data.pages.filter((p) => !doomed.has(p.id));
    this.data.changes = this.data.changes.filter((c) => !doomed.has(c.pageId));
    this.save();
    this.events.emit("change", { pageId: id });
  }

  /** Keep the agent's edits: clear the marks, forget the snapshot. */
  keep(changeId: string) {
    for (const c of this.data.changes.filter((c) => c.id === changeId)) {
      const page = this.get(c.pageId);
      if (page) page.blocks.forEach((b) => b.change === changeId && delete b.change), this.touch(page);
    }
    this.data.changes = this.data.changes.filter((c) => c.id !== changeId);
    this.save();
  }

  /** Undo the agent's edits: put every touched page back as it was. */
  undo(changeId: string) {
    for (const c of this.data.changes.filter((c) => c.id === changeId)) {
      if (c.before === null) {
        this.data.pages = this.data.pages.filter((p) => p.id !== c.pageId);
        this.events.emit("change", { pageId: c.pageId });
      } else {
        const i = this.data.pages.findIndex((p) => p.id === c.pageId);
        if (i >= 0) this.data.pages[i] = c.before;
        else this.data.pages.push(c.before);
        this.touch(c.before);
      }
    }
    this.data.changes = this.data.changes.filter((c) => c.id !== changeId);
    this.save();
  }

  search(query: string) {
    const q = query.toLowerCase();
    return this.data.pages
      .map((p) => {
        const hit = [p.title, ...p.blocks.map(blockText)].find((t) => t.toLowerCase().includes(q));
        return hit === undefined ? null : { id: p.id, title: p.title, match: hit.slice(0, 160) };
      })
      .filter((r) => r !== null);
  }

  private recordChange(change: string, pageId: string, before: Page | null, summary: string) {
    const existing = this.data.changes.find((c) => c.id === change && c.pageId === pageId);
    if (existing) existing.summary.push(summary);
    else this.data.changes.push({ id: change, pageId, before, at: Date.now(), summary: [summary] });
  }

  private require(id: string) {
    const page = this.get(id);
    if (!page) throw new Error(`No page with id ${id}`);
    return page;
  }
}

export const blockText = (b: Block) => (b.type === "table" ? (b.rows ?? []).map((r) => r.join(" | ")).join("\n") : b.text);

// ---------- Markdown in and out, so the agent can read and write pages as text ----------

export function toMarkdown(page: Page) {
  const lines = page.blocks.map((b) => {
    const tag = `[${b.id}]`;
    switch (b.type) {
      case "h1": return `${tag} # ${b.text}`;
      case "h2": return `${tag} ## ${b.text}`;
      case "h3": return `${tag} ### ${b.text}`;
      case "todo": return `${tag} - [${b.checked ? "x" : " "}] ${b.text}`;
      case "bullet": return `${tag} - ${b.text}`;
      case "quote": return `${tag} > ${b.text}`;
      case "code": return `${tag} \`\`\`\n${b.text}\n\`\`\``;
      case "divider": return `${tag} ---`;
      case "table": return `${tag} table:\n${(b.rows ?? []).map((r) => `| ${r.join(" | ")} |`).join("\n")}`;
      default: return `${tag} ${b.text}`;
    }
  });
  return `# ${page.title} (page ${page.id})\n\n${lines.join("\n")}`;
}

export function fromMarkdown(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      const body: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith("```")) body.push(lines[i]);
      blocks.push({ id: newId(), type: "code", text: body.join("\n") });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
        const cells = lines[i].trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      }
      i--;
      const width = Math.max(...rows.map((r) => r.length));
      blocks.push({ id: newId(), type: "table", text: "", rows: rows.map((r) => [...r, ...Array(width - r.length).fill("")]) });
      continue;
    }
    if (!line.trim()) continue;
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) blocks.push({ id: newId(), type: (`h${m[1].length}` as BlockType), text: m[2] });
    else if ((m = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/))) blocks.push({ id: newId(), type: "todo", text: m[2], checked: m[1] !== " " });
    else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) blocks.push({ id: newId(), type: "bullet", text: m[1] });
    else if ((m = line.match(/^>\s?(.*)$/))) blocks.push({ id: newId(), type: "quote", text: m[1] });
    else if (/^\s*(---|\*\*\*)\s*$/.test(line)) blocks.push({ id: newId(), type: "divider", text: "" });
    else blocks.push({ id: newId(), type: "p", text: line });
  }
  return blocks;
}

function seed(): Data {
  const welcome: Page = {
    id: "welcome",
    parentId: null,
    title: "Welcome to Quire",
    icon: "📓",
    updatedAt: Date.now(),
    blocks: fromMarkdown(`Quire is a notebook made of blocks. Click anywhere and start typing.
## Try these
- [ ] Type / on an empty line to pick a block type
- [ ] Start a line with # , - , [] or > for headings, lists, to-dos and quotes
- [ ] Add a page under this one from the sidebar
- [ ] Ask the agent on the right to plan something for you
> Anything the agent writes gets a marigold stitch in the margin until you keep it or undo it.`),
  };
  const reading: Page = {
    id: "reading",
    parentId: "welcome",
    title: "Reading list",
    icon: "📚",
    updatedAt: Date.now(),
    blocks: fromMarkdown(`| Title | Author | Status |
|---|---|---|
| The Design of Everyday Things | Don Norman | Reading |
| Thinking in Systems | Donella Meadows | Next |`),
  };
  return { pages: [welcome, reading], changes: [] };
}
