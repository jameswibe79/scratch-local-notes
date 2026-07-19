"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type Note = {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
};

type StoredNotes = {
  version: 1;
  activeId: string;
  notes: Note[];
};

const STORAGE_KEY = "zancun-local-notes-v1";

const firstNote: Note = {
  id: "first-note",
  title: "未命名",
  content: "",
  updatedAt: 0,
};

function makeNote(): Note {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  return {
    id,
    title: "未命名",
    content: "",
    updatedAt: Date.now(),
  };
}

function readStoredNotes(value: string | null): StoredNotes | null {
  if (!value) return null;

  try {
    const parsed = JSON.parse(value) as Partial<StoredNotes>;
    if (!Array.isArray(parsed.notes) || parsed.notes.length === 0) return null;

    const notes = parsed.notes
      .filter(
        (note): note is Note =>
          typeof note === "object" &&
          note !== null &&
          typeof note.id === "string" &&
          note.id.length > 0 &&
          typeof note.title === "string" &&
          typeof note.content === "string",
      )
      .map((note) => ({
        ...note,
        updatedAt:
          typeof note.updatedAt === "number" ? note.updatedAt : Date.now(),
      }));

    if (notes.length === 0) return null;

    const activeId = notes.some((note) => note.id === parsed.activeId)
      ? (parsed.activeId as string)
      : notes[0].id;

    return { version: 1, activeId, notes };
  } catch {
    return null;
  }
}

function displayTitle(title: string) {
  return title.trim() || "未命名";
}

export default function Home() {
  const [notes, setNotes] = useState<Note[]>([firstNote]);
  const [activeId, setActiveId] = useState(firstNote.id);
  const [ready, setReady] = useState(false);
  const [saveStatus, setSaveStatus] = useState("正在读取本地文本…");
  const titleInputRef = useRef<HTMLInputElement>(null);

  const activeNote = useMemo(
    () => notes.find((note) => note.id === activeId) ?? notes[0],
    [activeId, notes],
  );

  useEffect(() => {
    const stored = readStoredNotes(localStorage.getItem(STORAGE_KEY));
    if (stored) {
      setNotes(stored.notes);
      setActiveId(stored.activeId);
    }
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;

    try {
      const stored: StoredNotes = { version: 1, activeId, notes };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
      setSaveStatus(
        `已自动保存在本机 · ${new Intl.DateTimeFormat("zh-CN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }).format(new Date())}`,
      );
    } catch {
      setSaveStatus("浏览器未允许本地保存，内容仅保留在当前页面");
    }
  }, [activeId, notes, ready]);

  useEffect(() => {
    if (!ready) return;

    const syncFromAnotherWindow = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const stored = readStoredNotes(event.newValue);
      if (!stored) return;
      setNotes(stored.notes);
      setActiveId(stored.activeId);
      setSaveStatus("已同步本机上的最新内容");
    };

    window.addEventListener("storage", syncFromAnotherWindow);
    return () => window.removeEventListener("storage", syncFromAnotherWindow);
  }, [ready]);

  const updateActiveNote = (updates: Partial<Pick<Note, "title" | "content">>) => {
    setNotes((current) =>
      current.map((note) =>
        note.id === activeNote.id
          ? { ...note, ...updates, updatedAt: Date.now() }
          : note,
      ),
    );
  };

  const addNote = () => {
    const note = makeNote();
    setNotes((current) => [...current, note]);
    setActiveId(note.id);
    window.setTimeout(() => titleInputRef.current?.select(), 0);
  };

  const removeNote = (note: Note) => {
    const isBlank =
      note.content.trim() === "" && displayTitle(note.title) === "未命名";
    if (!isBlank && !window.confirm(`删除“${displayTitle(note.title)}”？`)) {
      return;
    }

    const index = notes.findIndex((item) => item.id === note.id);
    const remaining = notes.filter((item) => item.id !== note.id);
    const nextNotes = remaining.length > 0 ? remaining : [makeNote()];

    setNotes(nextNotes);
    if (activeId === note.id) {
      setActiveId(nextNotes[Math.min(index, nextNotes.length - 1)].id);
    }
  };

  const characterCount = activeNote.content.replace(/\s/g, "").length;

  return (
    <main className="app" aria-busy={!ready}>
      <header className="page-header">
        <div>
          <h1>暂存</h1>
          <p>内容仅保存在当前浏览器。</p>
        </div>
        <button type="button" onClick={addNote}>
          新建标签
        </button>
      </header>

      <div className="tabs" role="tablist" aria-label="文本标签">
        {notes.map((note, index) => {
          const selected = note.id === activeNote.id;
          const tabId = `note-tab-${index}`;
          const panelId = `note-panel-${index}`;

          return (
            <div className="tab" key={note.id}>
              <button
                type="button"
                id={tabId}
                role="tab"
                aria-selected={selected}
                aria-controls={panelId}
                onClick={() => setActiveId(note.id)}
              >
                {displayTitle(note.title)}
              </button>
              <button
                type="button"
                aria-label={`删除标签：${displayTitle(note.title)}`}
                onClick={() => removeNote(note)}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      <section
        className="editor"
        role="tabpanel"
        id={`note-panel-${notes.findIndex((note) => note.id === activeNote.id)}`}
        aria-labelledby={`note-tab-${notes.findIndex((note) => note.id === activeNote.id)}`}
      >
        <label className="field">
          <span>标题</span>
          <input
            ref={titleInputRef}
            value={activeNote.title}
            placeholder="未命名"
            onChange={(event) => updateActiveNote({ title: event.target.value })}
            onBlur={() => {
              if (!activeNote.title.trim()) updateActiveNote({ title: "未命名" });
            }}
          />
        </label>

        <label className="field content-field">
          <span>正文</span>
          <textarea
            value={activeNote.content}
            placeholder="在这里输入或粘贴文本…"
            onChange={(event) => updateActiveNote({ content: event.target.value })}
            spellCheck="true"
          />
        </label>
      </section>

      <footer className="status-line">
        <span aria-live="polite">{saveStatus}</span>
        <span>{characterCount} 字</span>
      </footer>
    </main>
  );
}
