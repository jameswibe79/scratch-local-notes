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

export default function Home() {
  const [notes, setNotes] = useState<Note[]>([firstNote]);
  const [activeId, setActiveId] = useState(firstNote.id);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("loading");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [deletedNote, setDeletedNote] = useState<DeletedNote | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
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
  const activeIndex = Math.max(
    0,
    notes.findIndex((note) => note.id === activeNote.id),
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
      if (preferTitle || !titleInputRef.current?.value.trim()) {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
        return;
      }
      bodyInputRef.current?.focus();
    }, 0);
  }, []);

  const selectNote = useCallback(
    (
      id: string,
      options: { closeSidebar?: boolean; focusEditor?: boolean } = {},
    ) => {
      if (id !== activeIdRef.current) {
        persistNow();
        applyState(notesRef.current, id);
      }
      if (options.closeSidebar) {
        setSidebarOpen(false);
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
    setSidebarOpen(false);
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
      if (isMobile) {
        focusWritingArea(false);
      } else {
        window.setTimeout(() => tabRefs.current[selectedIndex]?.focus(), 0);
      }
    },
    [applyState, focusWritingArea, isMobile, updateDeletedNote],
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
        temporary.style.opacity = "0";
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
    const query = window.matchMedia("(max-width: 45rem)");
    const updateViewport = () => {
      setIsMobile(query.matches);
      if (!query.matches) setSidebarOpen(false);
    };
    updateViewport();
    query.addEventListener("change", updateViewport);
    return () => query.removeEventListener("change", updateViewport);
  }, []);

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
      if (event.key === "Escape" && sidebarOpen) {
        setSidebarOpen(false);
        menuButtonRef.current?.focus();
      }
    };

    window.addEventListener("keydown", handleGlobalKeys);
    return () => window.removeEventListener("keydown", handleGlobalKeys);
  }, [addNote, persistNow, showFeedback, sidebarOpen, undoDelete]);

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

  const handleTitleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      bodyInputRef.current?.focus();
      bodyInputRef.current?.setSelectionRange(0, 0);
    }
    if (
      event.key === "ArrowDown" &&
      event.currentTarget.selectionStart === event.currentTarget.value.length
    ) {
      event.preventDefault();
      bodyInputRef.current?.focus();
      bodyInputRef.current?.setSelectionRange(0, 0);
    }
  };

  const handleBodyKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (
      (event.key === "Backspace" || event.key === "ArrowUp") &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0
    ) {
      event.preventDefault();
      titleInputRef.current?.focus();
      const length = titleInputRef.current?.value.length ?? 0;
      titleInputRef.current?.setSelectionRange(length, length);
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

  const handleTitlePaste = (event: ReactClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text.includes("\n") && !text.includes("\r")) return;

    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? activeNote.title.length;
    const end = input.selectionEnd ?? start;
    const pasted = splitPastedText(text);
    const nextTitle =
      activeNote.title.slice(0, start) +
      pasted.title +
      activeNote.title.slice(end);
    const nextBody = pasted.body
      ? `${pasted.body}${activeNote.content ? `\n${activeNote.content}` : ""}`
      : activeNote.content;

    updateActiveNote({ title: nextTitle, content: nextBody });
    if (pasted.body) {
      showFeedback("第一行已作为标题，其余内容已放入正文");
      window.setTimeout(() => {
        bodyInputRef.current?.focus();
        bodyInputRef.current?.setSelectionRange(
          pasted.body.length,
          pasted.body.length,
        );
      }, 0);
    } else {
      window.setTimeout(() => {
        const caret = start + pasted.title.length;
        titleInputRef.current?.focus();
        titleInputRef.current?.setSelectionRange(caret, caret);
      }, 0);
    }
  };

  const handleBodyPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    if (activeNote.title || activeNote.content) return;
    const text = event.clipboardData.getData("text/plain");
    if (!text) {
      showFeedback("暂存目前只保存文字");
      return;
    }

    event.preventDefault();
    const pasted = splitPastedText(text);
    updateActiveNote({ title: pasted.title, content: pasted.body });
    showFeedback("第一行已作为标题");
    window.setTimeout(() => {
      bodyInputRef.current?.focus();
      bodyInputRef.current?.setSelectionRange(pasted.body.length, pasted.body.length);
    }, 0);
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
  const sidebarHidden = isMobile && !sidebarOpen;

  const closeSidebar = () => {
    setSidebarOpen(false);
    window.setTimeout(() => menuButtonRef.current?.focus(), 0);
  };

  const handleSidebarKeyDown = (
    event: ReactKeyboardEvent<HTMLElement>,
  ) => {
    if (!isMobile || !sidebarOpen || event.key !== "Tab") return;
    const focusable = Array.from(
      sidebarRef.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled]), [href], input, textarea, [tabindex]",
      ) ?? [],
    ).filter((element) => element.tabIndex >= 0);
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <main className="app-shell" aria-busy={!ready}>
      <button
        type="button"
        className={`sidebar-backdrop ${sidebarOpen ? "is-visible" : ""}`}
        aria-label="关闭文本列表"
        onClick={closeSidebar}
      />

      <aside
        ref={sidebarRef}
        id="notes-sidebar"
        className={`sidebar ${sidebarOpen ? "is-open" : ""}`}
        aria-label="文本列表"
        aria-hidden={sidebarHidden || undefined}
        aria-modal={isMobile && sidebarOpen ? true : undefined}
        role={isMobile ? "dialog" : undefined}
        inert={sidebarHidden || undefined}
        onKeyDown={handleSidebarKeyDown}
      >
        <div className="sidebar-header">
          <div className="sidebar-heading">
            <div>
              <h1>暂存</h1>
              <p>{notes.length} 篇文本</p>
            </div>
            <button
              type="button"
              className="sidebar-close"
              onClick={closeSidebar}
            >
              关闭
            </button>
          </div>
          <button type="button" className="primary-button" onClick={addNote}>
            ＋ 新建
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
              <div
                className="note-row"
                data-selected={selected ? "true" : "false"}
                role="presentation"
                key={note.id}
              >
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
                      closeSidebar: isMobile,
                      focusEditor: isMobile || event.detail > 0,
                    })
                  }
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                >
                  <span className="note-title">{displayTitle(note.title)}</span>
                  <span className="note-preview">{notePreview(note.content)}</span>
                  <span className="note-time">{formatUpdatedAt(note.updatedAt)}</span>
                </button>
              </div>
            );
          })}
        </div>

        <p className="local-note">所有内容只保存在这个浏览器中</p>
      </aside>

      <section
        className="workspace"
        aria-hidden={isMobile && sidebarOpen ? true : undefined}
        inert={isMobile && sidebarOpen ? true : undefined}
      >
        <button
          ref={menuButtonRef}
          type="button"
          className="mobile-menu-button"
          aria-expanded={sidebarOpen}
          aria-controls="notes-sidebar"
          onClick={() => {
            setSidebarOpen(true);
            window.setTimeout(() => tabRefs.current[activeIndex]?.focus(), 0);
          }}
        >
          文本列表
        </button>

        <div className="writing-area">
          <section
            className="writing-page"
            role="tabpanel"
            id="writing-panel"
            aria-labelledby={noteTabId(activeNote.id)}
          >
            <label className="sr-only" htmlFor="note-title-input">
              第一行（标题）
            </label>
            <input
              ref={titleInputRef}
              id="note-title-input"
              className="title-line"
              value={activeNote.title}
              placeholder="第一行就是标题"
              autoComplete="off"
              onChange={(event) => updateActiveNote({ title: event.target.value })}
              onKeyDown={handleTitleKeyDown}
              onPaste={handleTitlePaste}
            />

            <label className="sr-only" htmlFor="note-body-input">
              正文
            </label>
            <textarea
              ref={bodyInputRef}
              id="note-body-input"
              className="body-text"
              value={activeNote.content}
              placeholder="从这里继续写，或者直接粘贴一段文字…"
              spellCheck="true"
              onChange={(event) => updateActiveNote({ content: event.target.value })}
              onKeyDown={handleBodyKeyDown}
              onPaste={handleBodyPaste}
            />
          </section>
        </div>

        <footer className="workspace-footer">
          <span aria-live="polite">{saveMessage}</span>
          <span>{characterCount} 字</span>
          <button type="button" className="text-button" onClick={copyCurrentNote}>
            复制全文
          </button>
          <button
            type="button"
            className="text-button"
            onClick={() => removeNote(activeNote)}
          >
            删除当前
          </button>
        </footer>
      </section>

      {(deletedNote || feedback) && (
        <div className="toast" role="status" aria-live="polite">
          <span>
            {deletedNote
              ? `已删除“${displayTitle(deletedNote.note.title)}”`
              : feedback}
          </span>
          {deletedNote && (
            <button type="button" onClick={undoDelete}>
              撤销
            </button>
          )}
        </div>
      )}
    </main>
  );
}
