"use client";

/* eslint-disable react-hooks/set-state-in-effect -- device-local notes hydrate after SSR */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ClipboardEvent as ReactClipboardEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from "react";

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

function notePreview(content: string) {
  const firstContentLine = content
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  return firstContentLine || "空白文本";
}

function formatUpdatedAt(timestamp: number) {
  if (!timestamp) return "刚刚";

  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  return new Intl.DateTimeFormat("zh-CN", sameDay
    ? { hour: "2-digit", minute: "2-digit", hour12: false }
    : { month: "numeric", day: "numeric" }
  ).format(date);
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

function selectionOffsetsWithin(element: HTMLElement) {
  const fallback = readEditorText(element).length;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return { start: fallback, end: fallback };
  }

  const range = selection.getRangeAt(0);
  if (
    !element.contains(range.startContainer) ||
    !element.contains(range.endContainer)
  ) {
    return { start: fallback, end: fallback };
  }

  const beforeStart = document.createRange();
  beforeStart.selectNodeContents(element);
  beforeStart.setEnd(range.startContainer, range.startOffset);
  const beforeEnd = document.createRange();
  beforeEnd.selectNodeContents(element);
  beforeEnd.setEnd(range.endContainer, range.endOffset);

  return {
    start: beforeStart.toString().length,
    end: beforeEnd.toString().length,
  };
}

function focusEditor(element: HTMLElement | null, atStart = false) {
  if (!element) return;
  element.focus();

  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(element);
  range.collapse(atStart);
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

  const titleEditorRef = useRef<HTMLHeadingElement>(null);
  const bodyEditorRef = useRef<HTMLDivElement>(null);
  const editorNoteIdRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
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

  const focusWritingArea = useCallback((preferTitle = false) => {
    window.setTimeout(() => {
      if (preferTitle || !readEditorText(titleEditorRef.current).trim()) {
        focusEditor(titleEditorRef.current);
        return;
      }
      focusEditor(bodyEditorRef.current);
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
        focusWritingArea(false);
      }
    },
    [applyState, focusWritingArea, persistNow],
  );

  const addNote = useCallback(() => {
    persistNow();
    const note = makeNote();
    applyState([...notesRef.current, note], note.id);
    focusWritingArea(true);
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
    focusWritingArea(false);
  }, [applyState, focusWritingArea, showFeedback, updateDeletedNote]);

  const copyCurrentNote = useCallback(async () => {
    const note = notesRef.current.find(
      (item) => item.id === activeIdRef.current,
    );
    if (!note) return;
    const value = note.title
      ? `${note.title}${note.content ? `\n${note.content}` : ""}`
      : note.content;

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
    writeEditorText(titleEditorRef.current, activeNote.title);
    writeEditorText(bodyEditorRef.current, activeNote.content);
    editorNoteIdRef.current = activeNote.id;
  }, [activeNote.content, activeNote.id, activeNote.title, ready]);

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
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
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

  const syncEditors = useCallback(() => {
    if (composingRef.current) return;

    const rawTitle = readEditorText(titleEditorRef.current);
    const title = rawTitle.replace(/\n+/g, " ");
    const content = readEditorText(bodyEditorRef.current);
    if (title !== rawTitle) {
      writeEditorText(titleEditorRef.current, title);
      focusEditor(titleEditorRef.current);
    }
    updateActiveNote({ title, content });
  }, [updateActiveNote]);

  const handleTitleKeyDown = (event: ReactKeyboardEvent<HTMLHeadingElement>) => {
    if (event.nativeEvent.isComposing || composingRef.current) return;
    if (event.key === "Enter") {
      event.preventDefault();
      focusEditor(bodyEditorRef.current, true);
    }
    const selection = selectionOffsetsWithin(event.currentTarget);
    if (event.key === "ArrowDown" && selection.end === readEditorText(event.currentTarget).length) {
      event.preventDefault();
      focusEditor(bodyEditorRef.current, true);
    }
  };

  const handleBodyKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || composingRef.current) return;
    const selection = selectionOffsetsWithin(event.currentTarget);
    if (
      (event.key === "Backspace" || event.key === "ArrowUp") &&
      selection.start === 0 &&
      selection.end === 0
    ) {
      event.preventDefault();
      focusEditor(titleEditorRef.current);
    }
  };

  const splitPastedText = (text: string) => {
    const normalized = text.replace(/\r\n?/g, "\n");
    const lines = normalized.split("\n");
    const titleIndex = lines.findIndex((line) => line.trim().length > 0);
    if (titleIndex < 0) return { title: "", body: normalized };
    return {
      title: lines[titleIndex],
      body: [...lines.slice(0, titleIndex), ...lines.slice(titleIndex + 1)].join(
        "\n",
      ),
    };
  };

  const handleTitlePaste = (event: ReactClipboardEvent<HTMLHeadingElement>) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text.includes("\n") && !text.includes("\r")) return;

    event.preventDefault();
    const currentTitle = readEditorText(event.currentTarget).replace(/\n+/g, " ");
    const currentBody = readEditorText(bodyEditorRef.current);
    const { start, end } = selectionOffsetsWithin(event.currentTarget);
    const pasted = splitPastedText(text);
    const nextTitle =
      currentTitle.slice(0, start) +
      pasted.title +
      currentTitle.slice(end);
    const nextBody = pasted.body
      ? `${pasted.body}${currentBody ? `\n${currentBody}` : ""}`
      : currentBody;

    writeEditorText(titleEditorRef.current, nextTitle);
    writeEditorText(bodyEditorRef.current, nextBody);
    updateActiveNote({ title: nextTitle, content: nextBody });
    if (pasted.body) {
      showFeedback("第一行已作为标题，其余内容已放入正文");
      window.setTimeout(() => focusEditor(bodyEditorRef.current), 0);
    } else {
      window.setTimeout(() => focusEditor(titleEditorRef.current), 0);
    }
  };

  const handleBodyPaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    const currentTitle = readEditorText(titleEditorRef.current);
    const currentBody = readEditorText(bodyEditorRef.current);
    if (currentTitle || currentBody) return;
    const text = event.clipboardData.getData("text/plain");
    if (!text) {
      showFeedback("暂存目前只保存文字");
      return;
    }

    event.preventDefault();
    const pasted = splitPastedText(text);
    writeEditorText(titleEditorRef.current, pasted.title);
    writeEditorText(bodyEditorRef.current, pasted.body);
    updateActiveNote({ title: pasted.title, content: pasted.body });
    showFeedback("第一行已作为标题");
    window.setTimeout(() => focusEditor(bodyEditorRef.current), 0);
  };

  const saveMessage = {
    loading: "正在读取本机内容…",
    dirty: "正在保存…",
    saved: "已保存到本机",
    error: "未能保存到本机，请复制内容后检查浏览器设置",
  }[saveState];
  const characterCount = `${activeNote.title}${activeNote.content}`.replace(
    /\s/g,
    "",
  ).length;
  return (
    <main className="app-shell" aria-busy={!ready}>
      <aside id="notes-sidebar" className="sidebar" aria-label="文本列表">
        <div className="sidebar-header">
          <div className="sidebar-heading">
            <div>
              <h2>暂存</h2>
              <p>{notes.length} 篇文本</p>
            </div>
          </div>
          <button type="button" onClick={addNote}>
            新建文本
          </button>
        </div>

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
              <div className="note-row" role="presentation" key={note.id}>
                <button
                  ref={(element) => {
                    tabRefs.current[index] = element;
                  }}
                  type="button"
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
                >
                  <span aria-hidden="true">{selected ? "当前" : ""}</span>
                  <span className="note-copy">
                    <strong>{displayTitle(note.title)}</strong>
                    <span>{notePreview(note.content)}</span>
                  </span>
                  <span>{formatUpdatedAt(note.updatedAt)}</span>
                </button>
              </div>
            );
          })}
        </div>

        <p className="local-note">所有内容只保存在这个浏览器中</p>
      </aside>

      <section className="workspace">
        <div className="writing-area">
          {ready ? (
            <article
              key={activeNote.id}
              className="writing-page"
              role="tabpanel"
              id="writing-panel"
              aria-labelledby={noteTabId(activeNote.id)}
            >
              <h1
                ref={titleEditorRef}
                className="title-line"
                contentEditable="plaintext-only"
                suppressContentEditableWarning
                role="textbox"
                aria-label="第一行（标题）"
                aria-multiline="false"
                onInput={syncEditors}
                onCompositionStart={() => {
                  composingRef.current = true;
                }}
                onCompositionEnd={() => {
                  composingRef.current = false;
                  syncEditors();
                }}
                onBeforeInput={(event) => {
                  const inputType = (event.nativeEvent as InputEvent).inputType;
                  if (inputType === "insertParagraph" || inputType === "insertLineBreak") {
                    event.preventDefault();
                    focusEditor(bodyEditorRef.current, true);
                  }
                }}
                onKeyDown={handleTitleKeyDown}
                onPaste={handleTitlePaste}
              />

              <div
                ref={bodyEditorRef}
                className="body-text"
                contentEditable="plaintext-only"
                suppressContentEditableWarning
                role="textbox"
                aria-label="正文"
                aria-multiline="true"
                spellCheck="true"
                onInput={syncEditors}
                onCompositionStart={() => {
                  composingRef.current = true;
                }}
                onCompositionEnd={() => {
                  composingRef.current = false;
                  syncEditors();
                }}
                onKeyDown={handleBodyKeyDown}
                onPaste={handleBodyPaste}
              />
            </article>
          ) : (
            <p>正在读取本机内容…</p>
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
            复制全文
          </button>
          <button
            type="button"
            onClick={() => removeNote(activeNote)}
          >
            删除当前
          </button>
        </footer>
      </section>
    </main>
  );
}
