export const BACKUP_FORMAT = "zancun-local-notes-backup";

function isRecord(value) {
  return typeof value === "object" && value !== null;
}

function normalizeNote(value, strict = false) {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    typeof value.title !== "string" ||
    typeof value.content !== "string"
  ) {
    return null;
  }
  if (strict && "pinned" in value && typeof value.pinned !== "boolean") {
    return null;
  }
  if (
    strict &&
    (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt))
  ) {
    return null;
  }

  return {
    id: value.id,
    title: value.title,
    content: value.content,
    updatedAt:
      typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt)
        ? value.updatedAt
        : Date.now(),
    pinned: value.pinned === true,
  };
}

function normalizeTrashEntry(value, strict = false) {
  if (!isRecord(value)) return null;
  const note = normalizeNote(value.note, strict);
  if (!note) return null;
  const hasReplacementId =
    typeof value.replacementId === "string" && value.replacementId.length > 0;
  const hasReplacementCreatedAt =
    typeof value.replacementCreatedAt === "number" &&
    Number.isFinite(value.replacementCreatedAt);
  if (
    strict &&
    (typeof value.id !== "string" ||
      value.id.length === 0 ||
      typeof value.deletedAt !== "number" ||
      !Number.isFinite(value.deletedAt) ||
      typeof value.index !== "number" ||
      !Number.isSafeInteger(value.index) ||
      value.index < 0 ||
      !(
        value.replacementId === null ||
        hasReplacementId
      ) ||
      !(
        value.replacementCreatedAt === undefined ||
        value.replacementCreatedAt === null ||
        hasReplacementCreatedAt
      ) ||
      hasReplacementId !== hasReplacementCreatedAt)
  ) {
    return null;
  }

  return {
    id:
      typeof value.id === "string" && value.id.length > 0
        ? value.id
        : `legacy-${note.id}`,
    note,
    deletedAt:
      typeof value.deletedAt === "number" && Number.isFinite(value.deletedAt)
        ? value.deletedAt
        : Date.now(),
    index:
      typeof value.index === "number" && Number.isInteger(value.index)
        ? Math.max(0, value.index)
        : 0,
    replacementId:
      typeof value.replacementId === "string"
        ? value.replacementId
        : null,
    replacementCreatedAt:
      typeof value.replacementCreatedAt === "number" &&
      Number.isFinite(value.replacementCreatedAt)
        ? value.replacementCreatedAt
        : null,
  };
}

export function orderPinnedNotes(notes) {
  return [
    ...notes.filter((note) => note.pinned === true),
    ...notes.filter((note) => note.pinned !== true),
  ];
}

function normalizeStore(value, strict = false) {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.notes)) {
    return null;
  }

  const noteIds = new Set();
  const normalizedNotes = [];
  for (const candidate of value.notes) {
    const note = normalizeNote(candidate, strict);
    if (!note || noteIds.has(note.id)) {
      if (strict) return null;
      continue;
    }
    noteIds.add(note.id);
    normalizedNotes.push(note);
  }
  const notes = orderPinnedNotes(normalizedNotes);
  if (notes.length === 0) return null;

  const trashIds = new Set();
  const trashNoteIds = new Set();
  const trash = [];
  if (value.trash !== undefined && !Array.isArray(value.trash)) {
    if (strict) return null;
  } else if (Array.isArray(value.trash)) {
    for (const candidate of value.trash) {
      const entry = normalizeTrashEntry(candidate, strict);
      if (
        !entry ||
        trashIds.has(entry.id) ||
        trashNoteIds.has(entry.note.id) ||
        noteIds.has(entry.note.id)
      ) {
        if (strict) return null;
        continue;
      }
      trashIds.add(entry.id);
      trashNoteIds.add(entry.note.id);
      trash.push(entry);
    }
  }
  const hasActiveNote = notes.some((note) => note.id === value.activeId);
  if (strict && !hasActiveNote) return null;
  const activeId = hasActiveNote ? value.activeId : notes[0].id;

  return { version: 1, activeId, notes, trash };
}

export function parseStoredNotes(value) {
  if (!value) return null;
  try {
    return normalizeStore(JSON.parse(value));
  } catch {
    return null;
  }
}

export function parseBackup(value) {
  try {
    const parsed = JSON.parse(value);
    if (
      !isRecord(parsed) ||
      parsed.format !== BACKUP_FORMAT ||
      typeof parsed.exportedAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.exportedAt))
    ) {
      return null;
    }
    return normalizeStore(parsed, true);
  } catch {
    return null;
  }
}

export function serializeBackup(store) {
  return JSON.stringify(
    {
      format: BACKUP_FORMAT,
      exportedAt: new Date().toISOString(),
      version: 1,
      activeId: store.activeId,
      notes: store.notes,
      trash: store.trash,
    },
    null,
    2,
  );
}

export function setNotePinned(notes, id, pinned) {
  const current = notes.find((note) => note.id === id);
  if (!current || (current.pinned === true) === pinned) return notes;
  const remaining = notes.filter((note) => note.id !== id);
  const pinnedNotes = remaining.filter((note) => note.pinned === true);
  const regularNotes = remaining.filter((note) => note.pinned !== true);
  const changed = { ...current, pinned };
  return pinned
    ? [changed, ...pinnedNotes, ...regularNotes]
    : [...pinnedNotes, changed, ...regularNotes];
}

export function canMoveNote(notes, id, direction) {
  if (direction !== -1 && direction !== 1) return false;
  const index = notes.findIndex((note) => note.id === id);
  const neighbor = notes[index + direction];
  return (
    index >= 0 &&
    Boolean(neighbor) &&
    (neighbor.pinned === true) === (notes[index].pinned === true)
  );
}

export function moveNote(notes, id, direction) {
  if (!canMoveNote(notes, id, direction)) return notes;
  const next = [...notes];
  const index = next.findIndex((note) => note.id === id);
  [next[index], next[index + direction]] = [
    next[index + direction],
    next[index],
  ];
  return next;
}

export function reorderNote(notes, draggedId, targetId, placeAfter = false) {
  if (draggedId === targetId) return notes;
  const dragged = notes.find((note) => note.id === draggedId);
  const target = notes.find((note) => note.id === targetId);
  if (
    !dragged ||
    !target ||
    (dragged.pinned === true) !== (target.pinned === true)
  ) {
    return notes;
  }

  const next = notes.filter((note) => note.id !== draggedId);
  const targetIndex = next.findIndex((note) => note.id === targetId);
  next.splice(targetIndex + (placeAfter ? 1 : 0), 0, dragged);
  return next;
}
