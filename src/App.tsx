import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentPanel } from "./AgentPanel.tsx";
import { api, type ChangeSummary, type Page, type PageSummary } from "./api.ts";
import { Editor } from "./Editor.tsx";

export function App() {
  const [pages, setPages] = useState<PageSummary[]>([]);
  const [changes, setChanges] = useState<ChangeSummary[]>([]);
  const [currentId, setCurrentId] = useState(() => location.hash.slice(1) || "welcome");
  const [page, setPage] = useState<Page | null>(null);
  const [missing, setMissing] = useState(false);
  const [agentOpen, setAgentOpen] = useState(true);
  const dirtyRef = useRef(0); // time of your last unsaved keystroke

  const refreshList = useCallback(async () => {
    const data = await api.pages();
    setPages(data.pages);
    setChanges(data.changes);
  }, []);

  const loadPage = useCallback(async (id: string) => {
    try {
      setPage(await api.page(id));
      setMissing(false);
    } catch {
      setMissing(true);
      setPage(null);
    }
  }, []);

  useEffect(() => {
    refreshList();
  }, [refreshList]);
  useEffect(() => {
    location.hash = currentId;
    void loadPage(currentId);
  }, [currentId, loadPage]);
  useEffect(() => {
    const onHash = () => setCurrentId(location.hash.slice(1) || "welcome");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Live updates: the agent (or another tab) changed a page.
  const currentRef = useRef(currentId);
  currentRef.current = currentId;
  useEffect(() => {
    const source = new EventSource("/api/events");
    source.onmessage = (msg) => {
      const { pageId } = JSON.parse(msg.data);
      void refreshList();
      // Don't pull the page out from under you while you're typing.
      if (pageId === currentRef.current && Date.now() - dirtyRef.current > 1500) void loadPage(pageId);
    };
    return () => source.close();
  }, [refreshList, loadPage]);

  const addPage = async (parentId: string | null) => {
    const created = await api.create("Untitled", parentId);
    await refreshList();
    setCurrentId(created.id);
  };

  const deletePage = async (id: string) => {
    const doomed = pages.find((p) => p.id === id);
    if (!confirm(`Delete “${doomed?.title || "Untitled"}” and every page inside it?`)) return;
    await api.remove(id);
    await refreshList();
    if (id === currentId) setCurrentId(doomed?.parentId ?? pages.find((p) => p.id !== id)?.id ?? "welcome");
  };

  const pageChanges = useMemo(() => changes.filter((c) => c.pageId === currentId), [changes, currentId]);
  const trail = useMemo(() => {
    const out: PageSummary[] = [];
    for (let p = pages.find((x) => x.id === currentId); p; p = pages.find((x) => x.id === p!.parentId)) out.unshift(p);
    return out;
  }, [pages, currentId]);

  return (
    <div className={`shell ${agentOpen ? "with-agent" : ""}`}>
      <Sidebar pages={pages} changes={changes} currentId={currentId} onOpen={setCurrentId} onAdd={addPage} onDelete={deletePage} />
      <main className="desk">
        <header className="topbar">
          <nav className="trail" aria-label="Page path">
            {trail.map((p, i) => (
              <span key={p.id}>
                {i > 0 && <span className="sep">/</span>}
                <button onClick={() => setCurrentId(p.id)}>{p.icon} {p.title || "Untitled"}</button>
              </span>
            ))}
          </nav>
          <button className="ghost" onClick={() => setAgentOpen((o) => !o)}>{agentOpen ? "Hide agent" : "Ask the agent"}</button>
        </header>
        {missing && (
          <div className="empty">
            <p>This page doesn't exist any more.</p>
            <button className="primary" onClick={() => setCurrentId(pages[0]?.id ?? "welcome")}>Open the first page</button>
          </div>
        )}
        {page && (
          <Editor
            key={page.id}
            page={page}
            changes={pageChanges}
            onDirty={() => (dirtyRef.current = Date.now())}
            onSaved={refreshList}
            onAddSubpage={() => addPage(page.id)}
            onResolve={async (change, action) => {
              await (action === "keep" ? api.keep(change) : api.undo(change));
              await refreshList();
              await loadPage(currentId);
            }}
          />
        )}
      </main>
      {agentOpen && <AgentPanel pageId={page?.id} onOpenPage={setCurrentId} />}
    </div>
  );
}

function Sidebar(props: {
  pages: PageSummary[];
  changes: ChangeSummary[];
  currentId: string;
  onOpen: (id: string) => void;
  onAdd: (parentId: string | null) => void;
  onDelete: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const marked = new Set(props.changes.map((c) => c.pageId));
  const children = (id: string | null) => props.pages.filter((p) => p.parentId === id).sort((a, b) => a.title.localeCompare(b.title));
  const matches = query ? props.pages.filter((p) => p.title.toLowerCase().includes(query.toLowerCase())) : null;

  const row = (p: PageSummary, depth: number) => {
    const kids = children(p.id);
    const open = !closed.has(p.id);
    return (
      <li key={p.id}>
        <div className={`row ${p.id === props.currentId ? "active" : ""}`} style={{ paddingLeft: 8 + depth * 14 }}>
          <button
            className="twisty"
            aria-label={open ? "Collapse" : "Expand"}
            style={{ visibility: kids.length ? "visible" : "hidden" }}
            onClick={() => setClosed((s) => (s.delete(p.id) ? new Set(s) : new Set(s.add(p.id))))}
          >
            {open ? "▾" : "▸"}
          </button>
          <button className="title" onClick={() => props.onOpen(p.id)}>
            <span className="icon">{p.icon || "·"}</span>
            {p.title || "Untitled"}
            {marked.has(p.id) && <span className="stitch-dot" title="The agent changed this page" />}
          </button>
          <button className="mini" aria-label="Add a page inside" title="Add a page inside" onClick={() => props.onAdd(p.id)}>+</button>
          <button className="mini" aria-label="Delete page" title="Delete page" onClick={() => props.onDelete(p.id)}>×</button>
        </div>
        {open && kids.length > 0 && <ul>{kids.map((k) => row(k, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <aside className="sidebar">
      <div className="brand">Quire</div>
      <input className="search" placeholder="Find a page" value={query} onChange={(e) => setQuery(e.target.value)} />
      <ul className="tree">{matches ? matches.map((p) => row(p, 0)) : children(null).map((p) => row(p, 0))}</ul>
      <button className="add-page" onClick={() => props.onAdd(null)}>+ New page</button>
    </aside>
  );
}
