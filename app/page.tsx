"use client";

/* eslint-disable react-hooks/set-state-in-effect -- device-local notes hydrate after SSR */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  documentTextToFields,
  fieldsToDocumentText,
} from "./note-text.mjs";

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

type SaveState = "loading" | "dirty" | "saved" | "error";

type DeletedNote = {
  note: Note;
  index: number;
  replacementId: string | null;
};

const STORAGE_KEY = "zancun-local-notes-v1";

const firstNote: Note = {
  id: "first-note",
  title: "",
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
    title: "",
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
  return title.trim() || "未命名文本";
}

function noteTabId(id: string) {
  return `note-tab-${encodeURIComponent(id).replaceAll("%", "_")}`;
}

function readEditorText(element: HTMLElement | null) {
  if (!element) return "";
  return (element.innerText ?? element.textContent ?? "").replace(/\r\n?/g, "\n");
}

function writeEditorText(element: HTMLElement | null, value: string) {
  if (!element) return;

  const fragment = document.createDocumentFragment();
  value.split("\n").forEach((line, index) => {
    if (index > 0) fragment.append(document.createElement("br"));
    if (line) fragment.append(document.createTextNode(line));
  });
  element.replaceChildren(fragment);
}

function focusEditor(element: HTMLElement | null) {
  if (!element) return;
  element.focus();

  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

export default function Home() {
  const [notes, setNotes] = useState<Note[]>([firstNote]);
  const [activeId, setActiveId] = useState(firstNote.id);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("loading");
  const [deletedNote, setDeletedNote] = useState<DeletedNote | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const editorRef = useRef<HTMLElement>(null);
  const editorNoteIdRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  const tabRefs = useRef<Array<HTMLDivElement | null>>([]);
  const notesRef = useRef(notes);
  const activeIdRef = useRef(activeId);
  const readyRef = useRef(false);
  const dirtyRef = useRef(false);
  const deletedNoteRef = useRef<DeletedNote | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const deleteTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const activeNote = useMemo(
    () => notes.find((note) => note.id === activeId) ?? notes[0],
    [activeId, notes],
  );
  const persistNow = useCallback(() => {
    if (!readyRef.current) return false;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    try {
      const stored: StoredNotes = {
        version: 1,
        activeId: activeIdRef.current,
        notes: notesRef.current,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
      dirtyRef.current = false;
      setSaveState("saved");
      return true;
    } catch {
      setSaveState("error");
      return false;
    }
  }, []);

  const queueSave = useCallback(() => {
    if (!readyRef.current) return;
    dirtyRef.current = true;
    setSaveState("dirty");
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(persistNow, 300);
  }, [persistNow]);

  const applyState = useCallback(
    (nextNotes: Note[], nextActiveId: string, shouldSave = true) => {
      notesRef.current = nextNotes;
      activeIdRef.current = nextActiveId;
      setNotes(nextNotes);
      setActiveId(nextActiveId);
      if (shouldSave) queueSave();
    },
    [queueSave],
  );

  const updateDeletedNote = useCallback((value: DeletedNote | null) => {
    deletedNoteRef.current = value;
    setDeletedNote(value);
  }, []);

  const showFeedback = useCallback((message: string, duration = 2600) => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    setFeedback(message);
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, duration);
  }, []);

  const focusWritingArea = useCallback(() => {
    window.setTimeout(() => {
      focusEditor(editorRef.current);
    }, 0);
  }, []);

  const selectNote = useCallback(
    (
      id: string,
      options: { focusEditor?: boolean } = {},
    ) => {
      if (id !== activeIdRef.current) {
        persistNow();
        applyState(notesRef.current, id);
      }
      if (options.focusEditor) {
        focusWritingArea();
      }
    },
    [applyState, focusWritingArea, persistNow],
  );

  const addNote = useCallback(() => {
    persistNow();
    const note = makeNote();
    applyState([...notesRef.current, note], note.id);
    focusWritingArea();
  }, [applyState, focusWritingArea, persistNow]);

  const updateActiveNote = useCallback(
    (updates: Partial<Pick<Note, "title" | "content">>) => {
      const currentId = activeIdRef.current;
      const nextNotes = notesRef.current.map((note) =>
        note.id === currentId
          ? { ...note, ...updates, updatedAt: Date.now() }
          : note,
      );

      if (deletedNoteRef.current?.replacementId === currentId) {
        updateDeletedNote(null);
      }
      applyState(nextNotes, currentId);
    },
    [applyState, updateDeletedNote],
  );

  const removeNote = useCallback(
    (note: Note) => {
      const currentNotes = notesRef.current;
      const index = currentNotes.findIndex((item) => item.id === note.id);
      if (index < 0) return;

      const remaining = currentNotes.filter((item) => item.id !== note.id);
      const replacement = remaining.length === 0 ? makeNote() : null;
      const nextNotes = replacement ? [replacement] : remaining;
      const deletingActive = activeIdRef.current === note.id;
      const nextActiveId = deletingActive
        ? nextNotes[Math.min(index, nextNotes.length - 1)].id
        : activeIdRef.current;
      const deleted: DeletedNote = {
        note,
        index,
        replacementId: replacement?.id ?? null,
      };

      updateDeletedNote(deleted);
      applyState(nextNotes, nextActiveId);

      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
      }
      deleteTimerRef.current = window.setTimeout(() => {
        updateDeletedNote(null);
        deleteTimerRef.current = null;
      }, 8000);

      const selectedIndex = nextNotes.findIndex(
        (item) => item.id === nextActiveId,
      );
      window.setTimeout(() => tabRefs.current[selectedIndex]?.focus(), 0);
    },
    [applyState, updateDeletedNote],
  );

  const undoDelete = useCallback(() => {
    const deleted = deletedNoteRef.current;
    if (!deleted) return;

    const currentNotes = deleted.replacementId
      ? notesRef.current.filter((note) => note.id !== deleted.replacementId)
      : [...notesRef.current];
    currentNotes.splice(
      Math.min(deleted.index, currentNotes.length),
      0,
      deleted.note,
    );
    applyState(currentNotes, deleted.note.id);
    updateDeletedNote(null);
    if (deleteTimerRef.current !== null) {
      window.clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = null;
    }
    showFeedback("已恢复文本");
    focusWritingArea();
  }, [applyState, focusWritingArea, showFeedback, updateDeletedNote]);

  const copyCurrentNote = useCallback(async () => {
    const note = notesRef.current.find(
      (item) => item.id === activeIdRef.current,
    );
    if (!note) return;
    const value = fieldsToDocumentText(note);

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const temporary = document.createElement("textarea");
        temporary.value = value;
        temporary.setAttribute("readonly", "");
        temporary.style.position = "fixed";
        temporary.style.left = "-9999px";
        document.body.appendChild(temporary);
        temporary.select();
        const copied = document.execCommand("copy");
        temporary.remove();
        if (!copied) throw new Error("copy failed");
      }
      showFeedback("已复制全文");
    } catch {
      showFeedback("复制失败，请手动选择文字");
    }
  }, [showFeedback]);

  useEffect(() => {
    try {
      const stored = readStoredNotes(localStorage.getItem(STORAGE_KEY));
      if (stored) {
        notesRef.current = stored.notes;
        activeIdRef.current = stored.activeId;
        setNotes(stored.notes);
        setActiveId(stored.activeId);
      }
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
    readyRef.current = true;
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready || editorNoteIdRef.current === activeNote.id) return;
    writeEditorText(editorRef.current, fieldsToDocumentText(activeNote));
    editorNoteIdRef.current = activeNote.id;
  }, [activeNote, ready]);

  useEffect(() => {
    const flushWhenLeaving = () => persistNow();
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") persistNow();
    };

    window.addEventListener("pagehide", flushWhenLeaving);
    document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      window.removeEventListener("pagehide", flushWhenLeaving);
      document.removeEventListener("visibilitychange", flushWhenHidden);
    };
  }, [persistNow]);

  useEffect(() => {
    const warnAboutAnotherWindow = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      showFeedback("检测到另一个窗口的修改，请避免同时编辑");
    };

    window.addEventListener("storage", warnAboutAnotherWindow);
    return () => window.removeEventListener("storage", warnAboutAnotherWindow);
  }, [showFeedback]);

  useEffect(() => {
    const handleGlobalKeys = (event: globalThis.KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "n") {
        event.preventDefault();
        addNote();
      }
      if (command && event.key.toLowerCase() === "s") {
        event.preventDefault();
        const saved = persistNow();
        showFeedback(saved ? "已保存到本机" : "未能保存到本机");
      }
      const target = event.target;
      const editing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (
        command &&
        !event.shiftKey &&
        event.key.toLowerCase() === "z" &&
        deletedNoteRef.current &&
        !editing
      ) {
        event.preventDefault();
        undoDelete();
      }
    };

    window.addEventListener("keydown", handleGlobalKeys);
    return () => window.removeEventListener("keydown", handleGlobalKeys);
  }, [addNote, persistNow, showFeedback, undoDelete]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      if (readyRef.current && dirtyRef.current) {
        try {
          const stored: StoredNotes = {
            version: 1,
            activeId: activeIdRef.current,
            notes: notesRef.current,
          };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
        } catch {
          // The page is already leaving; the visible save state handled the error.
        }
      }
      if (deleteTimerRef.current !== null) window.clearTimeout(deleteTimerRef.current);
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    index: number,
  ) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectNote(notes[index].id, { focusEditor: true });
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = (index + 1) % notes.length;
    if (event.key === "ArrowUp") {
      nextIndex = (index - 1 + notes.length) % notes.length;
    }
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = notes.length - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    const note = notes[nextIndex];
    persistNow();
    applyState(notesRef.current, note.id);
    window.setTimeout(() => tabRefs.current[nextIndex]?.focus(), 0);
  };

  const syncEditor = useCallback(
    (force = false) => {
      if (composingRef.current && !force) return;
      updateActiveNote(documentTextToFields(readEditorText(editorRef.current)));
    },
    [updateActiveNote],
  );

  const saveMessage = {
    loading: "读取中…",
    dirty: "保存中…",
    saved: "本机",
    error: "无法保存，请先复制内容",
  }[saveState];
  const characterCount = fieldsToDocumentText(activeNote).replace(/\s/g, "").length;
  return (
    <main className="app-shell" aria-busy={!ready}>
      <aside id="notes-sidebar" className="sidebar" aria-label="文本列表">
        <header className="sidebar-header">
          <strong>暂存</strong>
          <small aria-label={`${notes.length} 篇文本`}>{notes.length}</small>
          <button
            type="button"
            className="new-note-button"
            aria-label="新建文本"
            title="新建文本"
            onClick={addNote}
          >
            ＋
          </button>
        </header>

        <div
          className="note-list"
          role="tablist"
          aria-label="文本标签"
          aria-orientation="vertical"
        >
          {notes.map((note, index) => {
            const selected = note.id === activeNote.id;
            const tabId = noteTabId(note.id);

            return (
              <div
                ref={(element) => {
                  tabRefs.current[index] = element;
                }}
                className="note-tab"
                id={tabId}
                role="tab"
                tabIndex={selected ? 0 : -1}
                aria-selected={selected}
                aria-controls="writing-panel"
                onClick={(event) =>
                  selectNote(note.id, {
                    focusEditor: event.detail > 0,
                  })
                }
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                key={note.id}
              >
                {selected ? (
                  <strong className="note-label">{displayTitle(note.title)}</strong>
                ) : (
                  <span className="note-label">{displayTitle(note.title)}</span>
                )}
              </div>
            );
          })}
        </div>

        <small className="local-note">仅保存在此浏览器</small>
      </aside>

      <section className="workspace">
        <div
          className="writing-area"
          role="tabpanel"
          id="writing-panel"
          aria-labelledby={noteTabId(activeNote.id)}
        >
          {ready ? (
            <article
              key={activeNote.id}
              ref={editorRef}
              className="document-editor"
              contentEditable="plaintext-only"
              suppressContentEditableWarning
              role="textbox"
              aria-label="文本内容，第一行会作为标签标题"
              aria-multiline="true"
              spellCheck="true"
              onInput={() => syncEditor()}
              onBlur={() => syncEditor(true)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
                syncEditor();
              }}
            />
          ) : (
            <p>读取中…</p>
          )}
        </div>

        <footer className="workspace-footer">
          <span aria-live="polite">
            {deletedNote
              ? `已删除“${displayTitle(deletedNote.note.title)}”`
              : feedback ?? saveMessage}
          </span>
          {deletedNote && (
            <button type="button" onClick={undoDelete}>
              撤销
            </button>
          )}
          <span>{characterCount} 字</span>
          <button type="button" onClick={copyCurrentNote}>
            复制
          </button>
          <button
            type="button"
            onClick={() => removeNote(activeNote)}
          >
            删除
          </button>
        </footer>
      </section>
    </main>
  );
}
