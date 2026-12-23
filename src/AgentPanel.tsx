import { useEffect, useRef, useState } from "react";
import { api, chat, type AgentStreamEvent } from "./api.ts";

type Turn = { role: "you" | "agent"; text: string; steps: string[]; error?: string };

const STEP: Record<string, (i: Record<string, unknown>) => string> = {
  list_pages: () => "Looked through your pages",
  read_page: () => "Read a page",
  search_pages: (i) => `Searched for “${i.query}”`,
  create_page: (i) => `Created “${i.title}”`,
  add_blocks: () => "Added blocks",
  update_block: () => "Rewrote a block",
  set_todo: (i) => (i.checked ? "Ticked a to-do" : "Unticked a to-do"),
  delete_block: () => "Deleted a block",
  rename_page: (i) => `Renamed a page to “${i.title}”`,
};

const IDEAS = ["Plan a 3-day trip to Lisbon on a new page", "Turn this page into a checklist", "Add a table comparing three note apps"];

export function AgentPanel({ pageId, onOpenPage }: { pageId?: string; onOpenPage: (id: string) => void }) {
  const [status, setStatus] = useState<{ ready: boolean; reason?: string } | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState(() => localStorage.getItem("quire-session") ?? "");
  const stop = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.agentStatus().then(setStatus);
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [turns]);

  const lastAgent = (fn: (t: Turn) => Turn) => setTurns((ts) => [...ts.slice(0, -1), fn(ts[ts.length - 1])]);

  const send = async (message: string) => {
    if (!message.trim() || busy) return;
    setDraft("");
    setBusy(true);
    setTurns((ts) => [...ts, { role: "you", text: message, steps: [] }, { role: "agent", text: "", steps: [] }]);
    stop.current = new AbortController();
    try {
      await chat({ message, pageId, sessionId: sessionId || undefined }, (e: AgentStreamEvent) => {
        if (e.type === "session") setSessionId(e.id), localStorage.setItem("quire-session", e.id);
        else if (e.type === "text") lastAgent((t) => ({ ...t, text: t.text ? `${t.text}\n\n${e.text}` : e.text }));
        else if (e.type === "tool") {
          lastAgent((t) => ({ ...t, steps: [...t.steps, (STEP[e.name] ?? (() => e.name))(e.input ?? {})] }));
          if (e.name === "create_page") setTimeout(() => api.pages().then((d) => {
            const made = d.pages.filter((p) => p.title === e.input.title).sort((a, b) => b.updatedAt - a.updatedAt)[0];
            if (made) onOpenPage(made.id);
          }), 800);
        } else if (e.type === "error") lastAgent((t) => ({ ...t, error: e.message }));
      }, stop.current.signal);
    } catch (err) {
      if (!stop.current.signal.aborted) lastAgent((t) => ({ ...t, error: "Lost the connection to Quire. Check that it's still running." }));
    }
    setBusy(false);
  };

  const newChat = () => {
    stop.current?.abort();
    setTurns([]);
    setSessionId("");
    localStorage.removeItem("quire-session");
  };

  return (
    <aside className="agent" aria-label="Agent">
      <header className="agent-head">
        <div>
          <div className="agent-name">Agent</div>
          <div className="agent-model">Claude Opus 5.6 · edits your pages</div>
        </div>
        {turns.length > 0 && <button className="ghost" onClick={newChat}>New chat</button>}
      </header>

      <div className="agent-log">
        {status && !status.ready && <div className="setup"><strong>Set up the agent first.</strong> {status.reason}</div>}
        {turns.length === 0 && status?.ready && (
          <div className="ideas">
            <p>Ask for something to be written, planned or tidied. The agent edits your pages directly; you keep or undo each change.</p>
            {IDEAS.map((idea) => <button key={idea} className="idea" onClick={() => send(idea)}>{idea}</button>)}
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`turn ${t.role}`}>
            {t.steps.length > 0 && <ul className="steps">{t.steps.map((s, j) => <li key={j}>{s}</li>)}</ul>}
            {t.text && <div className="bubble">{t.text}</div>}
            {t.role === "agent" && !t.text && !t.error && busy && i === turns.length - 1 && <div className="thinking">Working…</div>}
            {t.error && <div className="error">{t.error}</div>}
          </div>
        ))}
        <div ref={end} />
      </div>

      <form className="composer" onSubmit={(e) => (e.preventDefault(), send(draft))}>
        <textarea
          value={draft}
          placeholder={status?.ready ? "Ask the agent to write or change something" : "The agent isn't set up yet"}
          disabled={!status?.ready}
          rows={3}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), send(draft))}
        />
        {busy ? (
          <button type="button" className="ghost" onClick={() => stop.current?.abort()}>Stop</button>
        ) : (
          <button className="primary" disabled={!draft.trim() || !status?.ready}>Send</button>
        )}
      </form>
    </aside>
  );
}
