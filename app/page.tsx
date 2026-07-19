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
  ChangeEvent as ReactChangeEvent,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  documentTextToFields,
  fieldsToDocumentText,
} from "./note-text.mjs";
import {
  canMoveNote,
  moveNote,
  orderPinnedNotes,
  parseBackup,
  parseStoredNotes,
  reorderNote,
  serializeBackup,
  setNotePinned,
} from "./note-store.mjs";
import { getInterfaceLanguage, UI_TEXT } from "./ui-text.mjs";

type Note = {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
  pinned?: boolean;
};

type TrashedNote = {
  id: string;
  note: Note;
  deletedAt: number;
  index: number;
  replacementId: string | null;
  replacementCreatedAt: number | null;
};

type StoredNotes = {
  version: 1;
  activeId: string;
  notes: Note[];
  trash: TrashedNote[];
};

type SaveState = "loading" | "dirty" | "saved" | "error";

type DeletedNote = {
  trashId: string;
  note: Note;
  index: number;
  replacementId: string | null;
};

const STORAGE_KEY = "zancun-local-notes-v1";
const MAX_BACKUP_SIZE = 5 * 1024 * 1024;

const firstNote: Note = {
  id: "first-note",
  title: "",
  content: "",
  updatedAt: 0,
  pinned: false,
};

function makeId() {
  return (
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

function makeNote(): Note {
  return {
    id: makeId(),
    title: "",
    content: "",
    updatedAt: Date.now(),
    pinned: false,
  };
}

function displayTitle(title: string, unnamed: string) {
  return title.trim() || unnamed;
}

function noteTabId(id: string) {
  return `note-tab-${encodeURIComponent(id).replaceAll("%", "_")}`;
}

function formatDeletedDate(timestamp: number, language: "zh" | "en") {
  return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en", {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(timestamp));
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
  const [language, setLanguage] = useState<"zh" | "en">("zh");
  const text = UI_TEXT[language];
  const [notes, setNotes] = useState<Note[]>([firstNote]);
  const [activeId, setActiveId] = useState(firstNote.id);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("loading");
  const [trash, setTrash] = useState<TrashedNote[]>([]);
  const [deletedNote, setDeletedNote] = useState<DeletedNote | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const editorRef = useRef<HTMLElement>(null);
  const textRef = useRef(text);
  const manageDialogRef = useRef<HTMLDialogElement>(null);
  const trashDialogRef = useRef<HTMLDialogElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const editorNoteIdRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  const draggedNoteIdRef = useRef<string | null>(null);
  const tabRefs = useRef<Array<HTMLDivElement | null>>([]);
  const notesRef = useRef(notes);
  const trashRef = useRef(trash);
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
        trash: trashRef.current,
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

  const applySnapshot = useCallback(
    (
      nextNotes: Note[],
      nextActiveId: string,
      nextTrash: TrashedNote[],
      shouldSave = true,
    ) => {
      notesRef.current = nextNotes;
      activeIdRef.current = nextActiveId;
      trashRef.current = nextTrash;
      setNotes(nextNotes);
      setActiveId(nextActiveId);
      setTrash(nextTrash);
      if (shouldSave) queueSave();
    },
    [queueSave],
  );

  const applyState = useCallback(
    (nextNotes: Note[], nextActiveId: string, shouldSave = true) => {
      applySnapshot(
        nextNotes,
        nextActiveId,
        trashRef.current,
        shouldSave,
      );
    },
    [applySnapshot],
  );

  const applyTrash = useCallback(
    (nextTrash: TrashedNote[], shouldSave = true) => {
      applySnapshot(
        notesRef.current,
        activeIdRef.current,
        nextTrash,
        shouldSave,
      );
    },
    [applySnapshot],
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
      if (currentNotes.length === 1 && fieldsToDocumentText(note) === "") {
        showFeedback(textRef.current.alreadyBlank);
        return;
      }

      const remaining = currentNotes.filter((item) => item.id !== note.id);
      const replacement = remaining.length === 0 ? makeNote() : null;
      const nextNotes = replacement ? [replacement] : remaining;
      const deletingActive = activeIdRef.current === note.id;
      const nextActiveId = deletingActive
        ? nextNotes[Math.min(index, nextNotes.length - 1)].id
        : activeIdRef.current;
      const trashEntry: TrashedNote = {
        id: makeId(),
        note,
        deletedAt: Date.now(),
        index,
        replacementId: replacement?.id ?? null,
        replacementCreatedAt: replacement?.updatedAt ?? null,
      };
      const deleted: DeletedNote = {
        trashId: trashEntry.id,
        note,
        index,
        replacementId: replacement?.id ?? null,
      };

      updateDeletedNote(deleted);
      applySnapshot(
        nextNotes,
        nextActiveId,
        [trashEntry, ...trashRef.current],
      );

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
    [applySnapshot, showFeedback, updateDeletedNote],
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
    const nextNotes = orderPinnedNotes(currentNotes);
    applySnapshot(
      nextNotes,
      deleted.note.id,
      trashRef.current.filter((entry) => entry.id !== deleted.trashId),
    );
    updateDeletedNote(null);
    if (deleteTimerRef.current !== null) {
      window.clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = null;
    }
    showFeedback(textRef.current.restored);
    focusWritingArea();
  }, [applySnapshot, focusWritingArea, showFeedback, updateDeletedNote]);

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
      showFeedback(textRef.current.copied);
    } catch {
      showFeedback(textRef.current.copyFailed);
    }
  }, [showFeedback]);

  const exportBackup = useCallback(() => {
    const backup = serializeBackup({
      version: 1,
      activeId: activeIdRef.current,
      notes: notesRef.current,
      trash: trashRef.current,
    });
    const blob = new Blob([backup], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `zancun-backup-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    manageDialogRef.current?.close();
    showFeedback(textRef.current.backupExported);
  }, [showFeedback]);

  const handleBackupFile = useCallback(
    async (event: ReactChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      if (file.size > MAX_BACKUP_SIZE) {
        showFeedback(textRef.current.backupTooLarge);
        return;
      }

      try {
        const restored = parseBackup(await file.text()) as StoredNotes | null;
        if (!restored) {
          showFeedback(textRef.current.backupInvalid);
          return;
        }
        if (
          !window.confirm(
            textRef.current.restoreConfirm(
              restored.notes.length,
              restored.trash.length,
            ),
          )
        ) {
          return;
        }

        if (saveTimerRef.current !== null) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        if (deleteTimerRef.current !== null) {
          window.clearTimeout(deleteTimerRef.current);
          deleteTimerRef.current = null;
        }
        updateDeletedNote(null);
        editorNoteIdRef.current = null;
        applySnapshot(
          restored.notes,
          restored.activeId,
          restored.trash,
          false,
        );
        const saved = persistNow();
        manageDialogRef.current?.close();
        showFeedback(
          saved
            ? textRef.current.backupRestored
            : textRef.current.saveFailed,
        );
        focusWritingArea();
      } catch {
        showFeedback(textRef.current.backupInvalid);
      }
    },
    [
      applySnapshot,
      focusWritingArea,
      persistNow,
      showFeedback,
      updateDeletedNote,
    ],
  );

  const toggleActivePin = useCallback(() => {
    const current = notesRef.current.find(
      (note) => note.id === activeIdRef.current,
    );
    if (!current) return;
    const pinned = current.pinned !== true;
    applyState(
      setNotePinned(notesRef.current, current.id, pinned),
      current.id,
    );
    showFeedback(pinned ? textRef.current.pinned : textRef.current.unpinned);
  }, [applyState, showFeedback]);

  const moveActiveNote = useCallback(
    (direction: -1 | 1) => {
      const currentId = activeIdRef.current;
      const nextNotes = moveNote(notesRef.current, currentId, direction);
      if (nextNotes === notesRef.current) return;
      applyState(nextNotes, currentId);
      showFeedback(textRef.current.moved);
    },
    [applyState, showFeedback],
  );

  const handleNoteDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>, targetId: string) => {
      event.preventDefault();
      const draggedId = draggedNoteIdRef.current;
      draggedNoteIdRef.current = null;
      if (!draggedId) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      const placeAfter = event.clientY > bounds.top + bounds.height / 2;
      const nextNotes = reorderNote(
        notesRef.current,
        draggedId,
        targetId,
        placeAfter,
      );
      if (nextNotes === notesRef.current) return;
      applyState(nextNotes, activeIdRef.current);
      showFeedback(textRef.current.moved);
    },
    [applyState, showFeedback],
  );

  const openTrash = useCallback(() => {
    manageDialogRef.current?.close();
    window.setTimeout(() => trashDialogRef.current?.showModal(), 0);
  }, []);

  const restoreTrashEntry = useCallback(
    (trashId: string) => {
      const entry = trashRef.current.find((item) => item.id === trashId);
      if (!entry) return;

      let restoredNote = entry.note;
      let restoredAsCopy = false;
      if (notesRef.current.some((note) => note.id === restoredNote.id)) {
        restoredNote = { ...restoredNote, id: makeId() };
        restoredAsCopy = true;
      }

      let currentNotes = notesRef.current;
      if (entry.replacementId && entry.replacementCreatedAt !== null) {
        currentNotes = currentNotes.filter((note) => {
          const isUntouchedPlaceholder =
            note.id === entry.replacementId &&
            note.updatedAt === entry.replacementCreatedAt &&
            note.pinned !== true &&
            fieldsToDocumentText(note) === "";
          return !isUntouchedPlaceholder;
        });
      }

      const inserted = [...currentNotes];
      inserted.splice(
        Math.min(entry.index, inserted.length),
        0,
        restoredNote,
      );
      const nextNotes = orderPinnedNotes(inserted);
      const nextTrash = trashRef.current.filter((item) => item.id !== trashId);
      editorNoteIdRef.current = null;
      applySnapshot(nextNotes, restoredNote.id, nextTrash);
      updateDeletedNote(null);
      trashDialogRef.current?.close();
      showFeedback(
        restoredAsCopy
          ? textRef.current.restoredAsCopy
          : textRef.current.restored,
      );
      focusWritingArea();
    },
    [
      applySnapshot,
      focusWritingArea,
      showFeedback,
      updateDeletedNote,
    ],
  );

  const permanentlyDeleteTrashEntry = useCallback(
    (trashId: string) => {
      const entry = trashRef.current.find((item) => item.id === trashId);
      if (!entry) return;
      if (
        !window.confirm(
          textRef.current.deleteForeverConfirm(
            displayTitle(entry.note.title, textRef.current.unnamed),
          ),
        )
      ) {
        return;
      }
      applyTrash(trashRef.current.filter((item) => item.id !== trashId));
      if (deletedNoteRef.current?.trashId === trashId) updateDeletedNote(null);
      showFeedback(textRef.current.deletedForever);
    },
    [applyTrash, showFeedback, updateDeletedNote],
  );

  const clearTrash = useCallback(() => {
    if (trashRef.current.length === 0) return;
    if (
      !window.confirm(
        textRef.current.clearTrashConfirm(trashRef.current.length),
      )
    ) {
      return;
    }
    applyTrash([]);
    updateDeletedNote(null);
    trashDialogRef.current?.close();
    showFeedback(textRef.current.trashCleared);
  }, [applyTrash, showFeedback, updateDeletedNote]);

  useEffect(() => {
    const applySystemLanguage = () => {
      const nextLanguage = getInterfaceLanguage(
        navigator.languages?.length ? navigator.languages : navigator.language,
      ) as "zh" | "en";
      textRef.current = UI_TEXT[nextLanguage];
      setLanguage(nextLanguage);
      document.documentElement.lang = nextLanguage === "zh" ? "zh-CN" : "en";
      document.title = UI_TEXT[nextLanguage].appName;
    };

    applySystemLanguage();
    window.addEventListener("languagechange", applySystemLanguage);
    return () => {
      window.removeEventListener("languagechange", applySystemLanguage);
    };
  }, []);

  useEffect(() => {
    try {
      const stored = parseStoredNotes(
        localStorage.getItem(STORAGE_KEY),
      ) as StoredNotes | null;
      if (stored) {
        notesRef.current = stored.notes;
        trashRef.current = stored.trash;
        activeIdRef.current = stored.activeId;
        setNotes(stored.notes);
        setTrash(stored.trash);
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
      showFeedback(textRef.current.anotherWindow);
    };

    window.addEventListener("storage", warnAboutAnotherWindow);
    return () => window.removeEventListener("storage", warnAboutAnotherWindow);
  }, [showFeedback]);

  useEffect(() => {
    const handleGlobalKeys = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || composingRef.current) return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "n") {
        event.preventDefault();
        addNote();
      }
      if (command && event.key.toLowerCase() === "s") {
        event.preventDefault();
        const saved = persistNow();
        showFeedback(
          saved ? textRef.current.savedNow : textRef.current.saveFailed,
        );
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
            trash: trashRef.current,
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
    if (
      event.altKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      event.preventDefault();
      const current = notes[index];
      const direction = event.key === "ArrowUp" ? -1 : 1;
      const nextNotes = moveNote(notesRef.current, current.id, direction);
      if (nextNotes === notesRef.current) return;
      applyState(nextNotes, current.id);
      showFeedback(textRef.current.moved);
      const nextIndex = nextNotes.findIndex((note) => note.id === current.id);
      window.setTimeout(() => tabRefs.current[nextIndex]?.focus(), 0);
      return;
    }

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
    loading: text.loading,
    dirty: text.saving,
    saved: text.local,
    error: text.saveError,
  }[saveState];
  const characterCount = fieldsToDocumentText(activeNote).replace(/\s/g, "").length;
  return (
    <main className="app-shell" aria-busy={!ready}>
      <aside
        id="notes-sidebar"
        className="sidebar"
        aria-label={text.notesList}
      >
        <header className="sidebar-header">
          <strong>{text.appName}</strong>
          <small aria-label={text.count(notes.length)}>{notes.length}</small>
          <button
            type="button"
            className="manage-note-button"
            aria-label={text.manage}
            title={text.manage}
            onClick={() => manageDialogRef.current?.showModal()}
          >
            ⋯
          </button>
          <button
            type="button"
            className="new-note-button"
            aria-label={text.newNote}
            title={text.newNote}
            onClick={addNote}
          >
            ＋
          </button>
        </header>

        <div
          className="note-list"
          role="tablist"
          aria-label={text.tabsLabel}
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
                draggable
                onDragStart={(event) => {
                  draggedNoteIdRef.current = note.id;
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", note.id);
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }}
                onDrop={(event) => handleNoteDrop(event, note.id)}
                onDragEnd={() => {
                  draggedNoteIdRef.current = null;
                }}
                onClick={(event) =>
                  selectNote(note.id, {
                    focusEditor: event.detail > 0,
                  })
                }
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                key={note.id}
              >
                {selected ? (
                  <strong className="note-label">
                    {displayTitle(note.title, text.unnamed)}
                  </strong>
                ) : (
                  <span className="note-label">
                    {displayTitle(note.title, text.unnamed)}
                  </span>
                )}
                {note.pinned === true && (
                  <small className="pin-mark">{text.pinnedMark}</small>
                )}
              </div>
            );
          })}
        </div>

        <small className="local-note">{text.localOnly}</small>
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
              aria-label={text.editorLabel}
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
            <p>{text.loading}</p>
          )}
        </div>

        <footer className="workspace-footer">
          <span aria-live="polite">
            {deletedNote
              ? text.deleted(
                  displayTitle(deletedNote.note.title, text.unnamed),
                )
              : feedback ?? saveMessage}
          </span>
          {deletedNote && (
            <button type="button" onClick={undoDelete}>
              {text.undo}
            </button>
          )}
          <span>{text.characters(characterCount)}</span>
          <button type="button" onClick={copyCurrentNote}>
            {text.copy}
          </button>
          <button
            type="button"
            onClick={() => removeNote(activeNote)}
          >
            {text.remove}
          </button>
        </footer>
      </section>

      <dialog
        ref={manageDialogRef}
        className="manage-dialog"
        aria-labelledby="manage-dialog-title"
      >
        <form method="dialog" className="dialog-layout">
          <header className="dialog-header">
            <strong id="manage-dialog-title">{text.manage}</strong>
            <button value="close">{text.close}</button>
          </header>

          <section className="dialog-section">
            <p>
              {text.currentNote}: {displayTitle(activeNote.title, text.unnamed)}
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                aria-pressed={activeNote.pinned === true}
                onClick={toggleActivePin}
              >
                {activeNote.pinned === true ? text.unpin : text.pin}
              </button>
              <button
                type="button"
                disabled={!canMoveNote(notes, activeNote.id, -1)}
                onClick={() => moveActiveNote(-1)}
              >
                {text.moveUp}
              </button>
              <button
                type="button"
                disabled={!canMoveNote(notes, activeNote.id, 1)}
                onClick={() => moveActiveNote(1)}
              >
                {text.moveDown}
              </button>
            </div>
          </section>

          <section className="dialog-section">
            <p>{text.localData}</p>
            <div className="dialog-actions">
              <button type="button" onClick={exportBackup}>
                {text.exportBackup}
              </button>
              <button
                type="button"
                onClick={() => backupInputRef.current?.click()}
              >
                {text.restoreBackup}
              </button>
              <button type="button" onClick={openTrash}>
                {text.trashCount(trash.length)}
              </button>
            </div>
          </section>

          <input
            ref={backupInputRef}
            type="file"
            accept="application/json,.json"
            aria-label={text.backupFileLabel}
            onChange={handleBackupFile}
            hidden
          />
        </form>
      </dialog>

      <dialog
        ref={trashDialogRef}
        className="trash-dialog"
        aria-labelledby="trash-dialog-title"
      >
        <form method="dialog" className="dialog-layout">
          <header className="dialog-header">
            <strong id="trash-dialog-title">{text.trashTitle}</strong>
            <button value="close">{text.close}</button>
          </header>

          {trash.length === 0 ? (
            <p className="empty-trash">{text.trashEmpty}</p>
          ) : (
            <div className="trash-list">
              {trash.map((entry) => (
                <article className="trash-row" key={entry.id}>
                  <div className="trash-copy">
                    <span>{displayTitle(entry.note.title, text.unnamed)}</span>
                    <small>
                      {text.deletedDate(
                        formatDeletedDate(entry.deletedAt, language),
                      )}
                    </small>
                  </div>
                  <div className="trash-actions">
                    <button
                      type="button"
                      onClick={() => restoreTrashEntry(entry.id)}
                    >
                      {text.restore}
                    </button>
                    <button
                      type="button"
                      onClick={() => permanentlyDeleteTrashEntry(entry.id)}
                    >
                      {text.deleteForever}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}

          {trash.length > 0 && (
            <div className="dialog-actions">
              <button type="button" onClick={clearTrash}>
                {text.clearTrash}
              </button>
            </div>
          )}
        </form>
      </dialog>
    </main>
  );
}
