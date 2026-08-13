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
import { privacyIdleRemaining } from "./privacy.mjs";
import {
  canMoveNote,
  moveNote,
  orderPinnedNotes,
  parseBackup,
  parseStoredNotes,
  reorderNote,
  sanitizeStoredNotesValue,
  serializeBackup,
  serializeStoredNotes,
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

type StoredNotes = {
  version: 1;
  revision: number;
  activeId: string;
  notes: Note[];
};

type BackupNotes = Omit<StoredNotes, "revision">;

type SaveState = "loading" | "dirty" | "saved" | "error";
type AccessMode =
  | "checking"
  | "write"
  | "read"
  | "unsupported"
  | "blocked";

type DeletedNote = {
  note: Note;
  index: number;
  replacementId: string | null;
  replacementCreatedAt: number | null;
  expiresAt: number;
};

const STORAGE_KEY = "zancun-local-notes-v2";
const LEGACY_STORAGE_KEY = "zancun-local-notes-v1";
const WRITER_LOCK_NAME = "zancun-local-notes-writer";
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

function formatSavedAt(timestamp: number, language: "zh" | "en") {
  return new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timestamp));
}

export default function Home() {
  const [language, setLanguage] = useState<"zh" | "en">("en");
  const text = UI_TEXT[language];
  const [notes, setNotes] = useState<Note[]>([firstNote]);
  const [activeId, setActiveId] = useState(firstNote.id);
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("loading");
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [accessMode, setAccessMode] = useState<AccessMode>("checking");
  const [deletedNote, setDeletedNote] = useState<DeletedNote | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [compactLayout, setCompactLayout] = useState(false);
  const [privacyMasked, setPrivacyMasked] = useState(false);

  const editorRef = useRef<HTMLElement>(null);
  const textRef = useRef(text);
  const manageDialogRef = useRef<HTMLDialogElement>(null);
  const notesDialogRef = useRef<HTMLDialogElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const privacyMaskRef = useRef<HTMLButtonElement>(null);
  const editorNoteIdRef = useRef<string | null>(null);
  const composingRef = useRef(false);
  const draggedNoteIdRef = useRef<string | null>(null);
  const tabRefs = useRef<Array<HTMLDivElement | null>>([]);
  const notesRef = useRef(notes);
  const activeIdRef = useRef(activeId);
  const revisionRef = useRef(0);
  const lastStoredValueRef = useRef<string | null>(null);
  const readyRef = useRef(false);
  const dirtyRef = useRef(false);
  const writeAccessRef = useRef(false);
  const exclusiveLockRef = useRef(false);
  const writerEpochRef = useRef(0);
  const canonicalValidatedRef = useRef(false);
  const deletedNoteRef = useRef<DeletedNote | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const deleteTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const privacyMaskedRef = useRef(false);
  const lastActivityAtRef = useRef(0);
  const privacyTimerRef = useRef<number | null>(null);

  const activeNote = useMemo(
    () => notes.find((note) => note.id === activeId) ?? notes[0],
    [activeId, notes],
  );
  const persistSnapshot = useCallback(
    (nextNotes: Note[], nextActiveId: string) => {
      if (!readyRef.current || !writeAccessRef.current) return false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      try {
        const currentStoredValue = localStorage.getItem(STORAGE_KEY);
        if (currentStoredValue !== lastStoredValueRef.current) {
          setSaveState("error");
          return false;
        }
        const nextRevision = revisionRef.current + 1;
        const stored: StoredNotes = {
          version: 1,
          revision: nextRevision,
          activeId: nextActiveId,
          notes: nextNotes,
        };
        const serialized = serializeStoredNotes(stored);
        localStorage.setItem(STORAGE_KEY, serialized);
        if (localStorage.getItem(STORAGE_KEY) !== serialized) {
          throw new Error("Local storage verification failed");
        }
        revisionRef.current = nextRevision;
        lastStoredValueRef.current = serialized;
        canonicalValidatedRef.current = true;
        dirtyRef.current = false;
        setLastSavedAt(Date.now());
        setSaveState("saved");
        return true;
      } catch {
        setSaveState("error");
        return false;
      }
    },
    [],
  );

  const persistNow = useCallback(
    () => persistSnapshot(notesRef.current, activeIdRef.current),
    [persistSnapshot],
  );

  const queueSave = useCallback(() => {
    if (!readyRef.current || !writeAccessRef.current) return;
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
        if (writeAccessRef.current) persistNow();
        applyState(notesRef.current, id, writeAccessRef.current);
      }
      if (options.focusEditor && !compactLayout) {
        focusWritingArea();
      }
    },
    [applyState, compactLayout, focusWritingArea, persistNow],
  );

  const addNote = useCallback(() => {
    if (!writeAccessRef.current) return;
    persistNow();
    const note = makeNote();
    applyState([...notesRef.current, note], note.id);
    focusWritingArea();
  }, [applyState, focusWritingArea, persistNow]);

  const updateActiveNote = useCallback(
    (updates: Partial<Pick<Note, "title" | "content">>) => {
      if (!writeAccessRef.current) return;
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
      if (!writeAccessRef.current) return;
      const currentNotes = notesRef.current;
      const index = currentNotes.findIndex((item) => item.id === note.id);
      if (index < 0) return;
      const currentNote = currentNotes[index];
      if (
        currentNotes.length === 1 &&
        fieldsToDocumentText(currentNote) === ""
      ) {
        showFeedback(textRef.current.alreadyBlank);
        return;
      }

      const remaining = currentNotes.filter(
        (item) => item.id !== currentNote.id,
      );
      const replacement = remaining.length === 0 ? makeNote() : null;
      const nextNotes = replacement ? [replacement] : remaining;
      const deletingActive = activeIdRef.current === currentNote.id;
      const nextActiveId = deletingActive
        ? nextNotes[Math.min(index, nextNotes.length - 1)].id
        : activeIdRef.current;
      const expiresAt = Date.now() + 8000;
      const deleted: DeletedNote = {
        note: currentNote,
        index,
        replacementId: replacement?.id ?? null,
        replacementCreatedAt: replacement?.updatedAt ?? null,
        expiresAt,
      };

      if (!persistSnapshot(nextNotes, nextActiveId)) {
        showFeedback(textRef.current.deleteFailed);
        return;
      }

      updateDeletedNote(deleted);
      applyState(nextNotes, nextActiveId, false);

      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
      }
      deleteTimerRef.current = window.setTimeout(() => {
        updateDeletedNote(null);
        deleteTimerRef.current = null;
      }, 8000);

      if (!compactLayout) {
        const selectedIndex = nextNotes.findIndex(
          (item) => item.id === nextActiveId,
        );
        window.setTimeout(() => tabRefs.current[selectedIndex]?.focus(), 0);
      }
    },
    [
      applyState,
      compactLayout,
      persistSnapshot,
      showFeedback,
      updateDeletedNote,
    ],
  );

  const undoDelete = useCallback(() => {
    if (!writeAccessRef.current) return;
    const deleted = deletedNoteRef.current;
    if (!deleted) return;
    if (Date.now() >= deleted.expiresAt) {
      updateDeletedNote(null);
      showFeedback(textRef.current.undoExpired);
      return;
    }

    let currentNotes = notesRef.current;
    if (deleted.replacementId && deleted.replacementCreatedAt !== null) {
      currentNotes = currentNotes.filter((note) => {
        const isUntouchedPlaceholder =
          note.id === deleted.replacementId &&
          note.updatedAt === deleted.replacementCreatedAt &&
          note.pinned !== true &&
          fieldsToDocumentText(note) === "";
        return !isUntouchedPlaceholder;
      });
    }
    currentNotes = [...currentNotes];
    currentNotes.splice(
      Math.min(deleted.index, currentNotes.length),
      0,
      deleted.note,
    );
    const nextNotes = orderPinnedNotes(currentNotes);
    if (!persistSnapshot(nextNotes, deleted.note.id)) {
      showFeedback(textRef.current.restoreFailed);
      return;
    }
    editorNoteIdRef.current = null;
    applyState(nextNotes, deleted.note.id, false);
    updateDeletedNote(null);
    if (deleteTimerRef.current !== null) {
      window.clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = null;
    }
    showFeedback(textRef.current.restored);
    if (!compactLayout) focusWritingArea();
  }, [
    applyState,
    compactLayout,
    focusWritingArea,
    persistSnapshot,
    showFeedback,
    updateDeletedNote,
  ]);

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
    if (!writeAccessRef.current) return;
    const backup = serializeBackup({
      version: 1,
      activeId: activeIdRef.current,
      notes: notesRef.current,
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
      if (!writeAccessRef.current) return;
      const writerEpoch = writerEpochRef.current;
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      if (file.size > MAX_BACKUP_SIZE) {
        showFeedback(textRef.current.backupTooLarge);
        return;
      }

      try {
        const restored = parseBackup(await file.text()) as BackupNotes | null;
        if (
          !writeAccessRef.current ||
          document.visibilityState === "hidden" ||
          writerEpochRef.current !== writerEpoch
        ) {
          showFeedback(textRef.current.restoreInterrupted);
          return;
        }
        if (!restored) {
          showFeedback(textRef.current.backupInvalid);
          return;
        }
        if (
          !window.confirm(
            textRef.current.restoreConfirm(restored.notes.length),
          )
        ) {
          return;
        }
        if (
          !writeAccessRef.current ||
          document.visibilityState === "hidden" ||
          writerEpochRef.current !== writerEpoch
        ) {
          showFeedback(textRef.current.restoreInterrupted);
          return;
        }

        const saved = persistSnapshot(restored.notes, restored.activeId);
        if (saved) {
          if (deleteTimerRef.current !== null) {
            window.clearTimeout(deleteTimerRef.current);
            deleteTimerRef.current = null;
          }
          updateDeletedNote(null);
          editorNoteIdRef.current = null;
          applyState(restored.notes, restored.activeId, false);
        }
        manageDialogRef.current?.close();
        showFeedback(
          saved
            ? textRef.current.backupRestored
            : textRef.current.saveFailed,
        );
        if (!compactLayout) focusWritingArea();
      } catch {
        showFeedback(textRef.current.backupInvalid);
      }
    },
    [
      applyState,
      compactLayout,
      focusWritingArea,
      persistSnapshot,
      showFeedback,
      updateDeletedNote,
    ],
  );

  const toggleNotePin = useCallback((noteId: string) => {
    if (!writeAccessRef.current) return;
    const current = notesRef.current.find((note) => note.id === noteId);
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
      if (!writeAccessRef.current) return;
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
      if (!writeAccessRef.current) return;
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

  const loadStoredNotes = useCallback((normalizeValue: boolean) => {
    try {
      const currentStoredValue = localStorage.getItem(STORAGE_KEY);
      const sourceValue =
        currentStoredValue ?? localStorage.getItem(LEGACY_STORAGE_KEY);
      const sanitizedStoredValue = sanitizeStoredNotesValue(sourceValue);
      const stored = parseStoredNotes(sanitizedStoredValue) as StoredNotes | null;
      if (stored) {
        const initialSerialized = serializeStoredNotes(stored);
        const normalizedStored =
          normalizeValue && initialSerialized !== currentStoredValue
            ? { ...stored, revision: stored.revision + 1 }
            : stored;
        const serialized = serializeStoredNotes(normalizedStored);
        if (normalizeValue) {
          localStorage.setItem(STORAGE_KEY, serialized);
          if (localStorage.getItem(STORAGE_KEY) !== serialized) {
            throw new Error("Local storage verification failed");
          }
          localStorage.removeItem(LEGACY_STORAGE_KEY);
          canonicalValidatedRef.current = true;
        } else {
          canonicalValidatedRef.current = currentStoredValue !== null;
        }
        notesRef.current = normalizedStored.notes;
        activeIdRef.current = normalizedStored.activeId;
        revisionRef.current = normalizedStored.revision;
        lastStoredValueRef.current = normalizeValue
          ? serialized
          : currentStoredValue;
        editorNoteIdRef.current = null;
        setNotes(normalizedStored.notes);
        setActiveId(normalizedStored.activeId);
      } else {
        revisionRef.current = 0;
        lastStoredValueRef.current = currentStoredValue;
        if (sourceValue !== null) {
          canonicalValidatedRef.current = false;
          setSaveState("error");
          return false;
        }
        if (normalizeValue) {
          const initial: StoredNotes = {
            version: 1,
            revision: 1,
            activeId: activeIdRef.current,
            notes: notesRef.current,
          };
          const serialized = serializeStoredNotes(initial);
          localStorage.setItem(STORAGE_KEY, serialized);
          if (localStorage.getItem(STORAGE_KEY) !== serialized) {
            throw new Error("Local storage verification failed");
          }
          revisionRef.current = initial.revision;
          lastStoredValueRef.current = serialized;
          canonicalValidatedRef.current = true;
        } else {
          canonicalValidatedRef.current = false;
        }
      }
      if (normalizeValue) setLastSavedAt(Date.now());
      setSaveState("saved");
      return true;
    } catch {
      canonicalValidatedRef.current = false;
      setSaveState("error");
      return false;
    }
  }, []);

  useEffect(() => {
    const applySystemLanguage = () => {
      let systemLocale = "";
      try {
        systemLocale = Intl.DateTimeFormat().resolvedOptions().locale;
      } catch {
        systemLocale = navigator.language;
      }
      const nextLanguage = getInterfaceLanguage(
        systemLocale || navigator.language || navigator.languages?.[0],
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
    const compactQuery = window.matchMedia("(max-width: 45rem)");
    const applyCompactLayout = () => setCompactLayout(compactQuery.matches);

    applyCompactLayout();
    compactQuery.addEventListener("change", applyCompactLayout);
    return () => {
      compactQuery.removeEventListener("change", applyCompactLayout);
    };
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    const updateViewportHeight = () => {
      const height = viewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty(
        "--visual-viewport-height",
        `${Math.round(height)}px`,
      );
    };

    updateViewportHeight();
    viewport?.addEventListener("resize", updateViewportHeight);
    window.addEventListener("resize", updateViewportHeight);
    return () => {
      viewport?.removeEventListener("resize", updateViewportHeight);
      window.removeEventListener("resize", updateViewportHeight);
      document.documentElement.style.removeProperty(
        "--visual-viewport-height",
      );
    };
  }, []);

  useEffect(() => {
    loadStoredNotes(false);
    readyRef.current = true;
    setReady(true);
  }, [loadStoredNotes]);

  useEffect(() => {
    if (!ready) return;

    if (!("locks" in navigator)) {
      setAccessMode("unsupported");
      setSaveState("error");
      return;
    }

    let active = true;
    let lockFailed = false;
    let controller: AbortController | null = null;
    let releaseLock: (() => void) | null = null;
    let waitingTimer: number | null = null;
    let holdingLock = false;

    const discardUndo = () => {
      updateDeletedNote(null);
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = null;
      }
    };

    const startLockRequest = () => {
      if (!active || document.visibilityState === "hidden" || controller) {
        return;
      }

      const requestController = new AbortController();
      controller = requestController;
      let waitingWasShown = false;
      const holdLock = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      waitingTimer = window.setTimeout(() => {
        if (!active || holdingLock) return;
        waitingWasShown = true;
        setAccessMode("read");
      }, 120);

      void navigator.locks
        .request(
          WRITER_LOCK_NAME,
          { mode: "exclusive", signal: requestController.signal },
          async () => {
            if (!active || document.visibilityState === "hidden") return;
            if (waitingTimer !== null) {
              window.clearTimeout(waitingTimer);
              waitingTimer = null;
            }
            holdingLock = true;
            writeAccessRef.current = true;
            exclusiveLockRef.current = true;
            writerEpochRef.current += 1;
            if (!loadStoredNotes(true)) {
              lockFailed = true;
              writerEpochRef.current += 1;
              writeAccessRef.current = false;
              exclusiveLockRef.current = false;
              setAccessMode("blocked");
              return;
            }
            setAccessMode("write");
            if (waitingWasShown) {
              showFeedback(textRef.current.editingAvailable);
            }
            await holdLock;
          },
        )
        .catch((error: unknown) => {
          if (
            active &&
            !(error instanceof DOMException && error.name === "AbortError")
          ) {
            if (waitingTimer !== null) {
              window.clearTimeout(waitingTimer);
              waitingTimer = null;
            }
            lockFailed = true;
            setAccessMode("unsupported");
            setSaveState("error");
          }
        })
        .finally(() => {
          if (controller === requestController) {
            controller = null;
            releaseLock = null;
            holdingLock = false;
          }
          if (
            active &&
            !lockFailed &&
            document.visibilityState !== "hidden"
          ) {
            startLockRequest();
          }
        });
    };

    const releaseCurrentRequest = () => {
      discardUndo();
      if (holdingLock && writeAccessRef.current) {
        composingRef.current = false;
        const current = notesRef.current.find(
          (note) => note.id === activeIdRef.current,
        );
        const fields =
          editorNoteIdRef.current === activeIdRef.current
            ? documentTextToFields(readEditorText(editorRef.current))
            : null;
        if (
          current &&
          fields &&
          (current.title !== fields.title || current.content !== fields.content)
        ) {
          updateActiveNote(fields);
        }
        if (dirtyRef.current && !persistNow()) return false;
      }
      if (waitingTimer !== null) {
        window.clearTimeout(waitingTimer);
        waitingTimer = null;
      }
      writerEpochRef.current += 1;
      writeAccessRef.current = false;
      exclusiveLockRef.current = false;
      setAccessMode("checking");
      if (holdingLock) releaseLock?.();
      else controller?.abort();
      return true;
    };

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        releaseCurrentRequest();
      } else {
        startLockRequest();
      }
    };

    startLockRequest();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", handleVisibility);
      if (waitingTimer !== null) window.clearTimeout(waitingTimer);
      discardUndo();
      if (writeAccessRef.current && dirtyRef.current) persistNow();
      writerEpochRef.current += 1;
      writeAccessRef.current = false;
      exclusiveLockRef.current = false;
      if (holdingLock) releaseLock?.();
      else controller?.abort();
    };
  }, [
    loadStoredNotes,
    persistNow,
    ready,
    showFeedback,
    updateActiveNote,
    updateDeletedNote,
  ]);

  useEffect(() => {
    if (!ready || editorNoteIdRef.current === activeNote.id) return;
    writeEditorText(editorRef.current, fieldsToDocumentText(activeNote));
    editorNoteIdRef.current = activeNote.id;
  }, [activeNote, ready]);

  useEffect(() => {
    if (!compactLayout) return;
    const activeIndex = notesRef.current.findIndex(
      (note) => note.id === activeId,
    );
    tabRefs.current[activeIndex]?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [activeId, compactLayout]);

  useEffect(() => {
    const discardTransientDelete = () => {
      updateDeletedNote(null);
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
        deleteTimerRef.current = null;
      }
    };
    const flushWhenLeaving = () => {
      discardTransientDelete();
      if (
        writeAccessRef.current &&
        editorNoteIdRef.current === activeIdRef.current
      ) {
        composingRef.current = false;
        const current = notesRef.current.find(
          (note) => note.id === activeIdRef.current,
        );
        const fields = documentTextToFields(readEditorText(editorRef.current));
        if (
          current &&
          (current.title !== fields.title || current.content !== fields.content)
        ) {
          updateActiveNote(fields);
        }
      }
      persistNow();
    };
    window.addEventListener("pagehide", flushWhenLeaving);
    return () => {
      window.removeEventListener("pagehide", flushWhenLeaving);
    };
  }, [persistNow, updateActiveNote, updateDeletedNote]);

  useEffect(() => {
    const syncAnotherWindow = (event: StorageEvent) => {
      if (event.key === LEGACY_STORAGE_KEY) {
        try {
          const canonicalValue = localStorage.getItem(STORAGE_KEY);
          if (
            canonicalValidatedRef.current &&
            parseStoredNotes(sanitizeStoredNotesValue(canonicalValue))
          ) {
            localStorage.removeItem(LEGACY_STORAGE_KEY);
          }
        } catch {
          setSaveState("error");
        }
        return;
      }
      if (event.key !== STORAGE_KEY) return;

      const sanitizedValue = sanitizeStoredNotesValue(event.newValue);
      const incoming = parseStoredNotes(sanitizedValue) as StoredNotes | null;

      if (exclusiveLockRef.current && writeAccessRef.current) {
        try {
          const current = notesRef.current.find(
            (note) => note.id === activeIdRef.current,
          );
          const fields =
            editorNoteIdRef.current === activeIdRef.current
              ? documentTextToFields(readEditorText(editorRef.current))
              : null;
          if (
            current &&
            fields &&
            (current.title !== fields.title || current.content !== fields.content)
          ) {
            updateActiveNote(fields);
          }
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          const repaired: StoredNotes = {
            version: 1,
            revision:
              Math.max(revisionRef.current, incoming?.revision ?? 0) + 1,
            activeId: activeIdRef.current,
            notes: notesRef.current,
          };
          const serialized = serializeStoredNotes(repaired);
          localStorage.setItem(STORAGE_KEY, serialized);
          if (localStorage.getItem(STORAGE_KEY) !== serialized) {
            throw new Error("Local storage verification failed");
          }
          localStorage.removeItem(LEGACY_STORAGE_KEY);
          revisionRef.current = repaired.revision;
          lastStoredValueRef.current = serialized;
          canonicalValidatedRef.current = true;
          dirtyRef.current = false;
          setLastSavedAt(Date.now());
          setSaveState("saved");
          showFeedback(textRef.current.staleWindowIgnored);
        } catch {
          setSaveState("error");
        }
        return;
      }

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      dirtyRef.current = false;
      updateDeletedNote(null);
      editorNoteIdRef.current = null;

      if (event.newValue === null) {
        const blankNote = makeNote();
        revisionRef.current = 0;
        lastStoredValueRef.current = null;
        canonicalValidatedRef.current = false;
        applyState([blankNote], blankNote.id, false);
        setSaveState("saved");
        showFeedback(textRef.current.anotherWindowSynced);
        return;
      }

      if (!incoming) {
        lastStoredValueRef.current = sanitizedValue;
        canonicalValidatedRef.current = false;
        setSaveState("error");
        return;
      }

      const serialized = serializeStoredNotes(incoming);
      if (incoming.revision < revisionRef.current) return;
      if (incoming.revision === revisionRef.current) {
        if (serialized !== lastStoredValueRef.current) {
          canonicalValidatedRef.current = false;
          setSaveState("error");
          showFeedback(textRef.current.windowConflict);
        } else {
          canonicalValidatedRef.current = true;
        }
        return;
      }
      revisionRef.current = incoming.revision;
      lastStoredValueRef.current = serialized;
      canonicalValidatedRef.current = true;
      applyState(incoming.notes, incoming.activeId, false);
      setSaveState("saved");
      showFeedback(textRef.current.anotherWindowSynced);
    };

    window.addEventListener("storage", syncAnotherWindow);
    return () => window.removeEventListener("storage", syncAnotherWindow);
  }, [applyState, showFeedback, updateActiveNote, updateDeletedNote]);

  useEffect(() => {
    const handleGlobalKeys = (event: globalThis.KeyboardEvent) => {
      if (privacyMaskedRef.current) return;
      if (event.isComposing || composingRef.current) return;
      const command = event.metaKey || event.ctrlKey;
      if (
        writeAccessRef.current &&
        command &&
        event.key.toLowerCase() === "n"
      ) {
        event.preventDefault();
        addNote();
      }
      if (
        writeAccessRef.current &&
        command &&
        event.key.toLowerCase() === "s"
      ) {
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
      if (readyRef.current && dirtyRef.current) {
        persistNow();
      } else if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      if (deleteTimerRef.current !== null) {
        window.clearTimeout(deleteTimerRef.current);
      }
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, [persistNow]);

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLDivElement>,
    index: number,
  ) => {
    const previousKey = compactLayout ? "ArrowLeft" : "ArrowUp";
    const nextKey = compactLayout ? "ArrowRight" : "ArrowDown";

    if (
      writeAccessRef.current &&
      event.shiftKey &&
      event.key === "Enter"
    ) {
      event.preventDefault();
      toggleNotePin(notes[index].id);
      return;
    }

    if (
      writeAccessRef.current &&
      event.altKey &&
      (event.key === previousKey || event.key === nextKey)
    ) {
      event.preventDefault();
      const current = notes[index];
      const direction = event.key === previousKey ? -1 : 1;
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
    if (event.key === nextKey) nextIndex = (index + 1) % notes.length;
    if (event.key === previousKey) {
      nextIndex = (index - 1 + notes.length) % notes.length;
    }
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = notes.length - 1;
    if (nextIndex === null) return;

    event.preventDefault();
    const note = notes[nextIndex];
    if (writeAccessRef.current) persistNow();
    applyState(notesRef.current, note.id, writeAccessRef.current);
    window.setTimeout(() => tabRefs.current[nextIndex]?.focus(), 0);
  };

  const syncEditor = useCallback(
    (force = false) => {
      if (composingRef.current && !force) return;
      updateActiveNote(documentTextToFields(readEditorText(editorRef.current)));
    },
    [updateActiveNote],
  );

  const maskForPrivacy = useCallback(() => {
    if (privacyMaskedRef.current) return;

    if (manageDialogRef.current?.open) {
      manageDialogRef.current.close();
    }
    if (notesDialogRef.current?.open) {
      notesDialogRef.current.close();
    }
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    composingRef.current = false;
    syncEditor(true);
    persistNow();
    privacyMaskedRef.current = true;
    setPrivacyMasked(true);
  }, [persistNow, syncEditor]);

  const revealPrivacy = useCallback(() => {
    if (!privacyMaskedRef.current) return;

    privacyMaskedRef.current = false;
    lastActivityAtRef.current = Date.now();
    setPrivacyMasked(false);
    if (!compactLayout) focusWritingArea();
  }, [compactLayout, focusWritingArea]);

  useEffect(() => {
    if (!ready) return;

    if (privacyMasked) {
      privacyMaskRef.current?.focus();
      const revealFromKey = (event: globalThis.KeyboardEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        revealPrivacy();
      };

      window.addEventListener("keydown", revealFromKey, true);
      return () => window.removeEventListener("keydown", revealFromKey, true);
    }

    if (lastActivityAtRef.current === 0) {
      lastActivityAtRef.current = Date.now();
    }

    const clearPrivacyTimer = () => {
      if (privacyTimerRef.current !== null) {
        window.clearTimeout(privacyTimerRef.current);
        privacyTimerRef.current = null;
      }
    };

    const checkInactivity = () => {
      clearPrivacyTimer();
      const remaining = privacyIdleRemaining(
        lastActivityAtRef.current,
        Date.now(),
      );

      if (remaining === 0) {
        maskForPrivacy();
        return;
      }

      privacyTimerRef.current = window.setTimeout(
        checkInactivity,
        remaining,
      );
    };

    const recordActivity = () => {
      if (!privacyMaskedRef.current) {
        lastActivityAtRef.current = Date.now();
      }
    };
    const checkWhenVisible = () => {
      if (document.visibilityState === "visible") {
        checkInactivity();
      }
    };

    window.addEventListener("pointerdown", recordActivity);
    window.addEventListener("pointermove", recordActivity);
    window.addEventListener("keydown", recordActivity);
    window.addEventListener("wheel", recordActivity);
    window.addEventListener("input", recordActivity);
    document.addEventListener("scroll", recordActivity, true);
    document.addEventListener("visibilitychange", checkWhenVisible);
    checkInactivity();

    return () => {
      clearPrivacyTimer();
      window.removeEventListener("pointerdown", recordActivity);
      window.removeEventListener("pointermove", recordActivity);
      window.removeEventListener("keydown", recordActivity);
      window.removeEventListener("wheel", recordActivity);
      window.removeEventListener("input", recordActivity);
      document.removeEventListener("scroll", recordActivity, true);
      document.removeEventListener("visibilitychange", checkWhenVisible);
    };
  }, [maskForPrivacy, privacyMasked, ready, revealPrivacy]);

  const formattedSavedTime =
    lastSavedAt === null ? null : formatSavedAt(lastSavedAt, language);
  const saveMessage = {
    loading: text.loading,
    dirty: text.saving,
    saved:
      formattedSavedTime === null
        ? text.local
        : text.savedAt(formattedSavedTime),
    error: text.saveError,
  }[saveState];
  const accessMessage = {
    checking: text.checkingEditor,
    write: saveMessage,
    read: text.anotherWindowReadOnly,
    unsupported: text.safeEditingUnavailable,
    blocked: text.localDataUnavailable,
  }[accessMode];
  const compactAccessMessage =
    accessMode === "write" &&
    saveState === "saved" &&
    formattedSavedTime !== null
      ? text.savedAtCompact(formattedSavedTime)
      : accessMessage;
  const canWrite = accessMode === "write";
  const characterCount = fieldsToDocumentText(activeNote).replace(/\s/g, "").length;
  const openNotesDialog = () => {
    const dialog = notesDialogRef.current;
    if (!dialog) return;

    dialog.showModal();
    window.requestAnimationFrame(() => {
      dialog
        .querySelector<HTMLElement>(
          '.notes-dialog-select[aria-current="true"]',
        )
        ?.scrollIntoView({ block: "nearest" });
    });
  };

  return (
    <>
    <main
      className="app-shell"
      aria-busy={!ready}
      inert={privacyMasked}
      aria-hidden={privacyMasked ? true : undefined}
    >
      <aside
        id="notes-sidebar"
        className="sidebar"
        aria-label={text.notesList}
      >
        <header className="sidebar-header">
          <strong className="app-name">{text.appName}</strong>
          <small className="note-count" aria-label={text.count(notes.length)}>
            {notes.length}
          </small>
          <button
            type="button"
            className="mobile-note-picker"
            aria-label={text.openNotesList(
              displayTitle(activeNote.title, text.unnamed),
              notes.length,
            )}
            aria-haspopup="dialog"
            onClick={openNotesDialog}
          >
            <span className="mobile-note-picker-title">
              {displayTitle(activeNote.title, text.unnamed)}
            </span>
            <span className="mobile-note-picker-meta">
              {text.characters(characterCount)} · {compactAccessMessage}
            </span>
          </button>
          <button
            type="button"
            className="manage-note-button"
            aria-label={text.manage}
            title={text.manage}
            onClick={() => manageDialogRef.current?.showModal()}
          >
            {text.manage}
          </button>
          <button
            type="button"
            className="new-note-button"
            aria-label={text.newNote}
            title={text.newNote}
            disabled={!canWrite}
            onClick={addNote}
          >
            {text.newShort}
          </button>
        </header>

        <div
          className="note-list"
          role="tablist"
          aria-label={text.tabsLabel}
          aria-orientation={compactLayout ? "horizontal" : "vertical"}
        >
          {notes.map((note, index) => {
            const selected = note.id === activeNote.id;
            const tabId = noteTabId(note.id);

            return (
              <div
                className="note-row"
                role="presentation"
                key={note.id}
              >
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
                  aria-keyshortcuts="Shift+Enter"
                  title={
                    note.pinned === true
                      ? text.unpinWithTripleClick
                      : text.pinWithTripleClick
                  }
                  draggable={canWrite && !compactLayout}
                  onMouseDown={(event) => {
                    if (event.detail > 1) event.preventDefault();
                  }}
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
                  onClick={(event) => {
                    if (event.detail === 1) {
                      selectNote(note.id, { focusEditor: true });
                      return;
                    }
                    if (event.detail === 3) {
                      event.preventDefault();
                      selectNote(note.id);
                      toggleNotePin(note.id);
                    }
                  }}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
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

                {selected && (
                  <div
                    className="note-order-controls"
                    role="group"
                    aria-label={text.orderControls(
                      displayTitle(note.title, text.unnamed),
                    )}
                  >
                    <button
                      type="button"
                      aria-label={
                        compactLayout
                          ? text.moveNoteEarlier(
                              displayTitle(note.title, text.unnamed),
                            )
                          : text.moveNoteUp(
                              displayTitle(note.title, text.unnamed),
                            )
                      }
                      title={compactLayout ? text.moveEarlier : text.moveUp}
                      disabled={
                        !canWrite || !canMoveNote(notes, note.id, -1)
                      }
                      onClick={() => moveActiveNote(-1)}
                    >
                      {compactLayout ? "←" : "↑"}
                    </button>
                    <button
                      type="button"
                      aria-label={
                        compactLayout
                          ? text.moveNoteLater(
                              displayTitle(note.title, text.unnamed),
                            )
                          : text.moveNoteDown(
                              displayTitle(note.title, text.unnamed),
                            )
                      }
                      title={compactLayout ? text.moveLater : text.moveDown}
                      disabled={
                        !canWrite || !canMoveNote(notes, note.id, 1)
                      }
                      onClick={() => moveActiveNote(1)}
                    >
                      {compactLayout ? "→" : "↓"}
                    </button>
                  </div>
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
              contentEditable={canWrite ? "plaintext-only" : false}
              suppressContentEditableWarning
              role="textbox"
              aria-label={text.editorLabel}
              aria-placeholder={text.editorPlaceholder}
              aria-multiline="true"
              aria-readonly={!canWrite}
              data-placeholder={text.editorPlaceholder}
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
          <span className="status-message" aria-live="polite">
            {deletedNote ? text.deleted : feedback ?? accessMessage}
          </span>
          {deletedNote && (
            <button
              type="button"
              className="footer-action"
              onClick={undoDelete}
            >
              {text.undo}
            </button>
          )}
          <span className="footer-character-count">
            {text.characters(characterCount)}
          </span>
          <button
            type="button"
            className="footer-action"
            onClick={copyCurrentNote}
          >
            {text.copy}
          </button>
          <button
            type="button"
            className="footer-action"
            disabled={!canWrite}
            onClick={() => removeNote(activeNote)}
          >
            {text.remove}
          </button>
        </footer>

        {(feedback || deletedNote) && (
          <div className="mobile-feedback" role="status" aria-live="polite">
            <span className="status-message">
              {deletedNote ? text.deleted : feedback}
            </span>
            {deletedNote && (
              <button
                type="button"
                className="footer-action"
                onClick={undoDelete}
              >
                {text.undo}
              </button>
            )}
          </div>
        )}
      </section>

      <dialog
        ref={notesDialogRef}
        className="notes-dialog"
        aria-labelledby="notes-dialog-title"
      >
        <form method="dialog" className="dialog-layout notes-dialog-layout">
          <header className="dialog-header">
            <strong id="notes-dialog-title">{text.notesDialogTitle}</strong>
            <button value="close">{text.close}</button>
          </header>

          <div className="notes-dialog-list">
            {notes.map((note, index) => {
              const selected = note.id === activeNote.id;
              const title = displayTitle(note.title, text.unnamed);
              return (
                <div
                  key={note.id}
                  className="notes-dialog-item"
                  data-current={selected ? "true" : undefined}
                >
                  <button
                    type="button"
                    className="notes-dialog-select"
                    aria-current={selected ? "true" : undefined}
                    aria-label={text.noteListItemLabel(
                      title,
                      index + 1,
                      notes.length,
                      note.pinned === true,
                    )}
                    onClick={() => {
                      selectNote(note.id);
                      notesDialogRef.current?.close();
                    }}
                  >
                    {selected ? <strong>{title}</strong> : <span>{title}</span>}
                    {note.pinned === true && <small>{text.pinnedMark}</small>}
                  </button>
                </div>
              );
            })}
          </div>

          <section
            className="notes-dialog-current"
            aria-labelledby="notes-dialog-current-title"
          >
            <p id="notes-dialog-current-title">
              {text.currentNote}: {displayTitle(activeNote.title, text.unnamed)}
            </p>
            <div className="notes-dialog-actions">
              <button
                type="button"
                aria-pressed={activeNote.pinned === true}
                disabled={!canWrite}
                onClick={() => toggleNotePin(activeNote.id)}
              >
                {activeNote.pinned === true ? text.unpin : text.pin}
              </button>
              <button
                type="button"
                disabled={!canWrite || !canMoveNote(notes, activeNote.id, -1)}
                onClick={() => moveActiveNote(-1)}
              >
                {text.moveEarlier}
              </button>
              <button
                type="button"
                disabled={!canWrite || !canMoveNote(notes, activeNote.id, 1)}
                onClick={() => moveActiveNote(1)}
              >
                {text.moveLater}
              </button>
              <button
                type="button"
                onClick={() => {
                  notesDialogRef.current?.close();
                  void copyCurrentNote();
                }}
              >
                {text.copy}
              </button>
              <button
                type="button"
                disabled={!canWrite}
                onClick={() => {
                  notesDialogRef.current?.close();
                  removeNote(activeNote);
                }}
              >
                {text.remove}
              </button>
            </div>
          </section>
        </form>
      </dialog>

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
                disabled={!canWrite}
                onClick={() => toggleNotePin(activeNote.id)}
              >
                {activeNote.pinned === true ? text.unpin : text.pin}
              </button>
            </div>
          </section>

          <section className="dialog-section">
            <p>{text.localData}</p>
            <div className="dialog-actions">
              <button
                type="button"
                disabled={!canWrite}
                onClick={exportBackup}
              >
                {text.exportBackup}
              </button>
              <button
                type="button"
                disabled={!canWrite}
                onClick={() => backupInputRef.current?.click()}
              >
                {text.restoreBackup}
              </button>
            </div>
          </section>

          <input
            ref={backupInputRef}
            type="file"
            accept="application/json,.json"
            aria-label={text.backupFileLabel}
            disabled={!canWrite}
            onChange={handleBackupFile}
            hidden
          />
        </form>
      </dialog>
    </main>

      {privacyMasked && (
        <button
          ref={privacyMaskRef}
          type="button"
          className="privacy-mask"
          autoFocus
          aria-labelledby="privacy-mask-title"
          aria-describedby="privacy-mask-description"
          onClick={revealPrivacy}
        >
          <span className="privacy-mask-content">
            <strong id="privacy-mask-title">{text.privacyHidden}</strong>
            <small id="privacy-mask-description">{text.privacyReveal}</small>
          </span>
        </button>
      )}
    </>
  );
}
