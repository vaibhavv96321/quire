import type { Block, Change, Page } from "../server/db.ts";

export type { Block, Change, Page };
export type PageSummary = Pick<Page, "id" | "parentId" | "title" | "icon" | "updatedAt">;
export type ChangeSummary = Omit<Change, "before">;

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Request failed (${res.status})`);
  return res.json();
}

export const api = {
  pages: () => call<{ pages: PageSummary[]; changes: ChangeSummary[] }>("GET", "/api/pages"),
  page: (id: string) => call<Page>("GET", `/api/pages/${id}`),
  create: (title: string, parentId: string | null) => call<Page>("POST", "/api/pages", { title, parentId }),
  save: (id: string, patch: Partial<Pick<Page, "title" | "icon" | "blocks">>) => call<Page>("PUT", `/api/pages/${id}`, patch),
  remove: (id: string) => call("DELETE", `/api/pages/${id}`),
  keep: (change: string) => call("POST", `/api/changes/${change}/keep`),
  undo: (change: string) => call("POST", `/api/changes/${change}/undo`),
  agentStatus: () => call<{ ready: boolean; reason?: string }>("GET", "/api/agent"),
};

export type AgentStreamEvent =
  | { type: "session"; id: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: Record<string, unknown> }
  | { type: "tool_done"; name: string; isError: boolean }
  | { type: "done"; change: string }
  | { type: "error"; message: string };

/** Post a chat message and read the server's event stream. */
export async function chat(body: { message: string; pageId?: string; sessionId?: string }, onEvent: (e: AgentStreamEvent) => void, signal: AbortSignal) {
  const res = await fetch("/api/agent/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      if (chunk.startsWith("data: ")) onEvent(JSON.parse(chunk.slice(6)));
    }
  }
}

export const newId = () => crypto.randomUUID().slice(0, 8);
