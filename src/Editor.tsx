import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, newId, type Block, type ChangeSummary, type Page } from "./api.ts";

type BlockType = Block["type"];
type Focus = { id: string; at: "start" | "end" | number } | null;

const KINDS: { type: BlockType; label: string; hint: string }[] = [
  { type: "p", label: "Text", hint: "Plain writing" },
  { type: "h1", label: "Heading 1", hint: "#" },
  { type: "h2", label: "Heading 2", hint: "##" },
  { type: "h3", label: "Heading 3", hint: "###" },
  { type: "todo", label: "To-do", hint: "[]" },
  { type: "bullet", label: "Bulleted list", hint: "-" },
  { type: "quote", label: "Quote", hint: ">" },
  { type: "code", label: "Code", hint: "```" },
  { type: "table", label: "Table", hint: "Rows and columns" },
  { type: "divider", label: "Divider", hint: "---" },
];

const SHORTCUTS: [RegExp, BlockType][] = [
  [/^###\s/, "h3"], [/^##\s/, "h2"], [/^#\s/, "h1"], [/^\[\]\s?/, "todo"], [/^[-*]\s/, "bullet"], [/^>\s/, "quote"], [/^```$/, "code"], [/^---$/, "divider"],
];

const isText = (t: BlockType) => t !== "divider" && t !== "table";

export function Editor(props: {
  page: Page;
  changes: ChangeSummary[];
  onDirty: () => void;
  onSaved: () => void;
  onAddSubpage: () => void;
  onResolve: (change: string, action: "keep" | "undo") => void;
}) {
  const [blocks, setBlocks] = useState<Block[]>(props.page.blocks);
  const [title, setTitle] = useState(props.page.title);
  const [icon, setIcon] = useState(props.page.icon);
  const [focus, setFocus] = useState<Focus>(null);
  const [slash, setSlash] = useState<{ id: string; query: string; index: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ blocks, title, icon });
  latest.current = { blocks, title, icon };

  // A newer copy of this page arrived (the agent edited it): take it.
  useEffect(() => {
    setBlocks(props.page.blocks);
    setTitle(props.page.title);
    setIcon(props.page.icon);
  }, [props.page]);

  const save = () => {
    props.onDirty();
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      await api.save(props.page.id, latest.current);
      props.onSaved();
    }, 400);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const update = (fn: (bs: Block[]) => Block[]) => {
    setBlocks((bs) => {
      const next = fn(bs);
      return next.length ? next : [{ id: newId(), type: "p", text: "" }];
    });
    save();
  };
  const patch = (id: string, p: Partial<Block>) => update((bs) => bs.map((b) => (b.id === id ? { ...b, ...p } : b)));

  const insertAfter = (id: string, block: Block) => {
    update((bs) => {
      const i = bs.findIndex((b) => b.id === id);
      return [...bs.slice(0, i + 1), block, ...bs.slice(i + 1)];
    });
    setFocus({ id: block.id, at: "start" });
  };

  const turnInto = (id: string, type: BlockType) => {
    setSlash(null);
    if (type === "divider" || type === "table") {
      const extra: Block = { id: newId(), type: "p", text: "" };
      update((bs) =>
        bs.flatMap((b) => (b.id === id ? [{ id: b.id, type, text: "", ...(type === "table" ? { rows: [["", ""], ["", ""]] } : {}) }, extra] : [b])),
      );
      setFocus({ id: extra.id, at: "start" });
    } else {
      patch(id, { type, text: "", ...(type === "todo" ? { checked: false } : {}) });
      setFocus({ id, at: "start" });
    }
  };

  const onText = (b: Block, text: string) => {
    if (b.type === "p") {
      for (const [re, type] of SHORTCUTS) {
        if (re.test(text)) return turnInto(b.id, type), setTimeout(() => patch(b.id, { text: text.replace(re, "") }));
      }
    }
    if (text.startsWith("/") && !text.includes(" ") && text.length < 16) setSlash({ id: b.id, query: text.slice(1), index: 0 });
    else if (slash?.id === b.id) setSlash(null);
    patch(b.id, { text });
  };

  const options = slash ? KINDS.filter((k) => k.label.toLowerCase().includes(slash.query.toLowerCase())) : [];

  const onKey = (b: Block, e: React.KeyboardEvent<HTMLElement>, caret: number, length: number) => {
    if (slash?.id === b.id && options.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setSlash({ ...slash, index: (slash.index + step + options.length) % options.length });
        return;
      }
      if (e.key === "Enter") return e.preventDefault(), turnInto(b.id, options[slash.index].type);
      if (e.key === "Escape") return setSlash(null);
    }
    const i = blocks.findIndex((x) => x.id === b.id);
    if (e.key === "Enter" && !e.shiftKey && b.type !== "code") {
      e.preventDefault();
      const listy = b.type === "bullet" || b.type === "todo";
      if (listy && !b.text) return patch(b.id, { type: "p" });
      patch(b.id, { text: b.text.slice(0, caret) });
      insertAfter(b.id, { id: newId(), type: listy ? b.type : "p", text: b.text.slice(caret), ...(b.type === "todo" ? { checked: false } : {}) });
    } else if (e.key === "Backspace" && caret === 0 && window.getSelection()?.isCollapsed) {
      if (b.type !== "p") return e.preventDefault(), patch(b.id, { type: "p" });
      const prev = blocks.slice(0, i).reverse().find((x) => isText(x.type));
      if (!prev && b.text) return;
      e.preventDefault();
      if (!prev) return;
      const joint = prev.text.length;
      update((bs) => bs.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, text: x.text + b.text } : x)));
      setFocus({ id: prev.id, at: joint });
    } else if (e.key === "ArrowUp" && caret === 0) {
      const prev = blocks.slice(0, i).reverse().find((x) => isText(x.type));
      if (prev) e.preventDefault(), setFocus({ id: prev.id, at: "end" });
    } else if (e.key === "ArrowDown" && caret === length) {
      const next = blocks.slice(i + 1).find((x) => isText(x.type));
      if (next) e.preventDefault(), setFocus({ id: next.id, at: "start" });
    }
  };

  const activeChanges = props.changes;

  return (
    <article className="page">
      <div className="page-head">
        <input
          className="page-icon"
          value={icon}
          placeholder="＋"
          aria-label="Page icon"
          maxLength={4}
          onChange={(e) => (setIcon(e.target.value), save())}
        />
        <input
          className="page-title"
          value={title}
          placeholder="Untitled"
          aria-label="Page title"
          onChange={(e) => (setTitle(e.target.value), save())}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), setFocus({ id: blocks[0].id, at: "start" }))}
        />
      </div>

      {activeChanges.map((c) => (
        <div className="change-bar" key={c.id} role="status">
          <span className="stitch-swatch" aria-hidden />
          <div className="change-text">
            <strong>The agent edited this page.</strong> {c.summary.slice(0, 3).join(" · ")}
            {c.summary.length > 3 && ` · ${c.summary.length - 3} more`}
          </div>
          <button className="ghost" onClick={() => props.onResolve(c.id, "undo")}>Undo</button>
          <button className="primary" onClick={() => props.onResolve(c.id, "keep")}>Keep</button>
        </div>
      ))}

      <div className="blocks">
        {blocks.map((b, i) => (
          <div key={b.id} className={`block-row ${b.change ? "stitched" : ""}`}>
            <button className="block-x" aria-label="Delete block" tabIndex={-1} onClick={() => update((bs) => bs.filter((x) => x.id !== b.id))}>×</button>
            <BlockView
              block={b}
              index={i}
              numbered={blocks}
              focus={focus?.id === b.id ? focus.at : null}
              onFocused={() => setFocus(null)}
              onText={(t) => onText(b, t)}
              onKey={(e, caret, len) => onKey(b, e, caret, len)}
              onPatch={(p) => patch(b.id, p)}
            />
            {slash?.id === b.id && options.length > 0 && (
              <ul className="slash" role="listbox" aria-label="Turn into">
                {options.map((o, n) => (
                  <li key={o.type} role="option" aria-selected={n === slash.index}>
                    <button onMouseDown={(e) => (e.preventDefault(), turnInto(b.id, o.type))}>
                      <span>{o.label}</span>
                      <kbd>{o.hint}</kbd>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
      <div className="page-foot">
        <button className="ghost" onClick={() => insertAfter(blocks[blocks.length - 1].id, { id: newId(), type: "p", text: "" })}>+ Add a block</button>
        <button className="ghost" onClick={props.onAddSubpage}>+ Add a page inside</button>
      </div>
    </article>
  );
}

function caretOffset(el: HTMLElement) {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !el.contains(sel.anchorNode)) return 0;
  const range = sel.getRangeAt(0).cloneRange();
  range.selectNodeContents(el);
  range.setEnd(sel.anchorNode!, sel.anchorOffset);
  return range.toString().length;
}

function placeCaret(el: HTMLElement, at: "start" | "end" | number) {
  el.focus();
  const sel = window.getSelection()!;
  const range = document.createRange();
  const node = el.firstChild;
  const len = node?.textContent?.length ?? 0;
  const pos = at === "start" ? 0 : at === "end" ? len : Math.min(at, len);
  if (node) range.setStart(node, pos);
  else range.setStart(el, 0);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function BlockView(props: {
  block: Block;
  index: number;
  numbered: Block[];
  focus: "start" | "end" | number | null;
  onFocused: () => void;
  onText: (t: string) => void;
  onKey: (e: React.KeyboardEvent<HTMLElement>, caret: number, length: number) => void;
  onPatch: (p: Partial<Block>) => void;
}) {
  const { block: b } = props;
  const ref = useRef<HTMLDivElement>(null);

  // The DOM owns the text while you type; sync it only when it changed elsewhere.
  useLayoutEffect(() => {
    if (ref.current && ref.current.textContent !== b.text) ref.current.textContent = b.text;
  }, [b.text, b.type]);
  useLayoutEffect(() => {
    if (props.focus !== null && ref.current) placeCaret(ref.current, props.focus), props.onFocused();
  }, [props.focus]);

  if (b.type === "divider") return <hr className="divider" />;
  if (b.type === "table") return <TableView rows={b.rows ?? [[""]]} onChange={(rows) => props.onPatch({ rows })} />;

  const editable = (
    <div
      ref={ref}
      className={`text t-${b.type} ${b.checked ? "done" : ""}`}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={KINDS.find((k) => k.type === b.type)?.label}
      data-placeholder={props.index === 0 ? "Start writing, or press / for blocks" : b.type === "p" ? "" : KINDS.find((k) => k.type === b.type)?.label}
      onInput={(e) => props.onText((e.target as HTMLElement).textContent ?? "")}
      onKeyDown={(e) => props.onKey(e, caretOffset(e.currentTarget), e.currentTarget.textContent?.length ?? 0)}
      onPaste={(e) => {
        e.preventDefault();
        document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
      }}
    />
  );

  // One wrapper for every text block, so changing a block's type never remounts
  // the text box (which would drop the caret mid-sentence).
  return (
    <div className={`line l-${b.type}`}>
      {b.type === "todo" && (
        <input type="checkbox" checked={!!b.checked} aria-label="Done" onChange={(e) => props.onPatch({ checked: e.target.checked })} />
      )}
      {b.type === "bullet" && <span className="dot" aria-hidden>•</span>}
      {editable}
    </div>
  );
}

function TableView({ rows, onChange }: { rows: string[][]; onChange: (rows: string[][]) => void }) {
  const set = (r: number, c: number, v: string) => onChange(rows.map((row, i) => (i === r ? row.map((cell, j) => (j === c ? v : cell)) : row)));
  return (
    <div className="table-wrap">
      <table className="grid">
        <tbody>
          {rows.map((row, r) => (
            <tr key={r} className={r === 0 ? "head" : ""}>
              {row.map((cell, c) => (
                <td key={c}>
                  <input value={cell} aria-label={`Row ${r + 1}, column ${c + 1}`} onChange={(e) => set(r, c, e.target.value)} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="table-tools">
        <button className="ghost" onClick={() => onChange([...rows, rows[0].map(() => "")])}>+ Row</button>
        <button className="ghost" onClick={() => onChange(rows.map((row) => [...row, ""]))}>+ Column</button>
        {rows.length > 1 && <button className="ghost" onClick={() => onChange(rows.slice(0, -1))}>− Row</button>}
        {rows[0].length > 1 && <button className="ghost" onClick={() => onChange(rows.map((row) => row.slice(0, -1)))}>− Column</button>}
      </div>
    </div>
  );
}
