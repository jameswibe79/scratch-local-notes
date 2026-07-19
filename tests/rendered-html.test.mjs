import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  documentTextToFields,
  fieldsToDocumentText,
} from "../app/note-text.mjs";
import {
  BACKUP_FORMAT,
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
} from "../app/note-store.mjs";
import { getInterfaceLanguage, UI_TEXT } from "../app/ui-text.mjs";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the full-page vertical text tool", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>暂存<\/title>/i);
  assert.match(html, /<html lang="en"/i);
  assert.match(html, /aria-orientation="vertical"/);
  assert.match(html, /Loading/);
  assert.match(html, /Saved only in this browser/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton/i);
});

test("derives the label from the first physical line", () => {
  assert.deepEqual(documentTextToFields("标题\n正文一\n正文二"), {
    title: "标题",
    content: "正文一\n正文二",
  });
  assert.deepEqual(documentTextToFields("只有一行"), {
    title: "只有一行",
    content: "",
  });
  assert.deepEqual(documentTextToFields("\n正文"), {
    title: "",
    content: "正文",
  });
  assert.deepEqual(documentTextToFields("标题\r\n正文"), {
    title: "标题",
    content: "正文",
  });
  assert.equal(
    fieldsToDocumentText({ title: "旧标题", content: "旧正文\n第二行" }),
    "旧标题\n旧正文\n第二行",
  );
});

test("migrates version 1 notes and purges legacy trash data", () => {
  const privateTrashText = "private-trash-text-that-must-not-survive";
  const legacyValue = JSON.stringify({
    version: 1,
    activeId: "second",
    notes: [
      { id: "first", title: "一", content: "", updatedAt: 1 },
      { id: "second", title: "二", content: "正文", updatedAt: 2 },
    ],
    trash: [
      {
        id: "old-trash",
        note: {
          id: "deleted",
          title: privateTrashText,
          content: privateTrashText,
          updatedAt: 3,
        },
      },
    ],
  });
  const sanitizedValue = sanitizeStoredNotesValue(legacyValue);
  assert.doesNotMatch(sanitizedValue, /trash/i);
  assert.doesNotMatch(sanitizedValue, new RegExp(privateTrashText));
  const stored = parseStoredNotes(sanitizedValue);

  assert.deepEqual(stored, {
    version: 1,
    revision: 0,
    activeId: "second",
    notes: [
      {
        id: "first",
        title: "一",
        content: "",
        updatedAt: 1,
        pinned: false,
      },
      {
        id: "second",
        title: "二",
        content: "正文",
        updatedAt: 2,
        pinned: false,
      },
    ],
  });

  const migrated = serializeStoredNotes(stored);
  assert.doesNotMatch(migrated, /trash/i);
  assert.doesNotMatch(migrated, new RegExp(privateTrashText));
  assert.equal(parseStoredNotes(migrated).revision, 0);

  const fallback = parseStoredNotes(
    JSON.stringify({
      version: 1,
      activeId: "missing",
      notes: [{ id: "kept", title: "", content: "", updatedAt: 1 }],
    }),
  );
  assert.equal(fallback.activeId, "kept");
});

test("backs up only live notes and rejects malformed backups", () => {
  const store = {
    version: 1,
    activeId: "live",
    notes: [
      {
        id: "live",
        title: "保留",
        content: "正文",
        updatedAt: 10,
        pinned: true,
      },
    ],
  };
  const serialized = serializeBackup({
    ...store,
    trash: [{ note: { content: "private-backup-trash" } }],
  });
  assert.deepEqual(parseBackup(serialized), store);
  assert.doesNotMatch(serialized, /trash/i);
  assert.doesNotMatch(serialized, /private-backup-trash/);

  const legacyBackup = JSON.parse(serialized);
  legacyBackup.trash = [
    {
      id: "old-trash",
      note: {
        id: "deleted",
        title: "private-deleted-title",
        content: "private-deleted-content",
      },
    },
  ];
  assert.deepEqual(parseBackup(JSON.stringify(legacyBackup)), store);

  const valid = JSON.parse(serialized);
  assert.equal(valid.format, BACKUP_FORMAT);
  const invalidBackups = [
    { ...valid, format: "something-else" },
    { ...valid, exportedAt: "not-a-date" },
    { ...valid, activeId: "missing" },
    { ...valid, notes: [...valid.notes, valid.notes[0]] },
    {
      ...valid,
      notes: [{ ...valid.notes[0], pinned: "yes" }],
    },
  ];

  for (const invalid of invalidBackups) {
    assert.equal(parseBackup(JSON.stringify(invalid)), null);
  }
});

test("keeps pinned and regular notes in stable, independently sortable groups", () => {
  const pinnedOne = { id: "p1", pinned: true };
  const pinnedTwo = { id: "p2", pinned: true };
  const regularOne = { id: "r1", pinned: false };
  const regularTwo = { id: "r2", pinned: false };
  const notes = [pinnedOne, pinnedTwo, regularOne, regularTwo];

  assert.deepEqual(
    orderPinnedNotes([regularOne, pinnedOne, regularTwo, pinnedTwo]).map(
      (note) => note.id,
    ),
    ["p1", "p2", "r1", "r2"],
  );
  assert.deepEqual(
    setNotePinned(notes, "r2", true).map((note) => note.id),
    ["r2", "p1", "p2", "r1"],
  );
  assert.deepEqual(
    setNotePinned(notes, "p1", false).map((note) => note.id),
    ["p2", "p1", "r1", "r2"],
  );
  assert.equal(canMoveNote(notes, "p2", 1), false);
  assert.equal(canMoveNote(notes, "p1", 1), true);
  assert.equal(canMoveNote(notes, "p1", 2), false);
  assert.strictEqual(moveNote(notes, "p2", 1), notes);
  assert.deepEqual(
    moveNote(notes, "p2", -1).map((note) => note.id),
    ["p2", "p1", "r1", "r2"],
  );
  assert.deepEqual(
    reorderNote(notes, "p2", "p1", false).map((note) => note.id),
    ["p2", "p1", "r1", "r2"],
  );
  assert.strictEqual(reorderNote(notes, "p1", "r1", true), notes);
});

test("chooses the interface language from system language preferences", () => {
  assert.equal(getInterfaceLanguage("zh-CN"), "zh");
  assert.equal(getInterfaceLanguage(["zh-Hant", "en-US"]), "zh");
  assert.equal(getInterfaceLanguage(["en-US", "zh-CN"]), "en");
  assert.equal(getInterfaceLanguage(["ja-JP", "zh-CN"]), "en");
  assert.equal(getInterfaceLanguage(["", "zh-CN"]), "zh");
  assert.equal(getInterfaceLanguage(["ja-JP"]), "en");
  assert.equal(getInterfaceLanguage([]), "en");
  assert.deepEqual(Object.keys(UI_TEXT.zh).sort(), Object.keys(UI_TEXT.en).sort());
});

test("supports local persistence and writing-first interactions", async () => {
  const [page, css] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(page, /localStorage\.setItem\(STORAGE_KEY/);
  assert.match(page, /const STORAGE_KEY = "zancun-local-notes-v2"/);
  assert.match(page, /const LEGACY_STORAGE_KEY = "zancun-local-notes-v1"/);
  assert.match(page, /type StoredNotes = \{[\s\S]*?version: 1;/);
  assert.match(page, /pagehide/);
  assert.match(page, /ArrowDown/);
  assert.match(page, /ArrowUp/);
  assert.match(page, /Home/);
  assert.match(page, /End/);
  assert.match(page, /aria-orientation="vertical"/);
  assert.match(page, /textRef\.current\.copied/);
  assert.match(page, /undoDelete/);
  assert.equal((page.match(/contentEditable=/g) ?? []).length, 1);
  assert.match(
    page,
    /className="document-editor"[\s\S]{0,300}contentEditable=\{canWrite \? "plaintext-only" : false\}/,
  );
  assert.match(page, /navigator\.locks[\s\S]*?WRITER_LOCK_NAME/);
  assert.match(page, /aria-readonly=\{!canWrite\}/);
  assert.match(page, /writeAccessRef\.current/);
  assert.match(page, /writerEpochRef\.current/);
  assert.match(page, /aria-multiline="true"/);
  assert.match(page, /documentTextToFields\(readEditorText\(editorRef\.current\)\)/);
  assert.match(page, /fieldsToDocumentText\(activeNote\)/);
  assert.match(page, /writeEditorText/);
  assert.doesNotMatch(page, /titleEditorRef|bodyEditorRef|title-line|body-text/);
  assert.doesNotMatch(page, /handleTitle|handleBody|splitPastedText/);
  assert.doesNotMatch(page, /aria-multiline="false"|insertParagraph|insertLineBreak/);
  assert.doesNotMatch(page, /<h1\b/);
  assert.doesNotMatch(page, /<textarea\b/);
  assert.equal((page.match(/<input\b/g) ?? []).length, 1);
  assert.match(
    page,
    /<input[\s\S]{0,240}type="file"[\s\S]{0,240}accept="application\/json,\.json"[\s\S]{0,240}hidden/,
  );
  assert.equal((page.match(/<dialog\b/g) ?? []).length, 1);
  assert.match(page, /serializeBackup/);
  assert.match(page, /parseBackup/);
  assert.match(page, /URL\.revokeObjectURL/);
  assert.match(page, /serializeStoredNotes/);
  assert.match(page, /revisionRef/);
  assert.match(page, /incoming\.revision < revisionRef\.current/);
  assert.match(page, /staleWindowIgnored/);
  assert.match(page, /persistSnapshot\(nextNotes, nextActiveId\)/);
  assert.match(page, /expiresAt:\s*number/);
  assert.match(page, /Date\.now\(\) \+ 8000/);
  assert.match(page, /discardTransientDelete/);
  assert.doesNotMatch(
    page,
    /trashRef|trashDialog|restoreTrashEntry|permanentlyDeleteTrashEntry/,
  );
  assert.doesNotMatch(page, /\btrash\b/i);
  assert.match(page, /draggable/);
  assert.match(page, /onDrop=/);
  assert.match(page, /setNotePinned/);
  assert.match(page, /event\.detail === 3/);
  assert.match(page, /aria-keyshortcuts="Shift\+Enter"/);
  assert.match(page, /toggleNotePin\(note\.id\)/);
  assert.match(page, /moveNote/);
  assert.match(page, /className="note-order-controls"/);
  assert.match(page, />\s*↑\s*</);
  assert.match(page, />\s*↓\s*</);
  assert.match(page, /document\.documentElement\.lang/);
  assert.match(page, /document\.title/);
  assert.match(page, /Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.locale/);
  assert.doesNotMatch(page, /navigator\.languages\?\.length/);
  assert.doesNotMatch(page, /\bfetch\s*\(|XMLHttpRequest|WebSocket/);

  assert.match(css, /grid-template-columns:\s*13rem\s+minmax\(0, 1fr\)/);
  assert.match(css, /\.document-editor/);
  assert.match(css, /\.note-order-controls/);
  assert.doesNotMatch(css, /\.title-line|\.body-text|\.writing-page/);
  assert.match(css, /\.sidebar\s*\{[^}]*font-size:\s*0\.8125rem/s);
  assert.match(css, /\.document-editor\s*\{[^}]*font-size:\s*0\.875rem/s);
  assert.match(css, /\.document-editor\s*\{[^}]*text-align:\s*justify/s);

  const layoutProperties = new Set([
    "align-items",
    "background",
    "border",
    "box-sizing",
    "cursor",
    "display",
    "flex",
    "flex-wrap",
    "font",
    "font-family",
    "font-size",
    "gap",
    "grid-template-columns",
    "grid-template-rows",
    "height",
    "justify-content",
    "line-height",
    "margin",
    "margin-inline",
    "margin-right",
    "margin-top",
    "max-height",
    "min-height",
    "min-width",
    "outline",
    "overflow",
    "overflow-wrap",
    "overflow-y",
    "padding",
    "padding-bottom",
    "padding-inline",
    "pointer-events",
    "text-align",
    "text-overflow",
    "user-select",
    "white-space",
    "width",
  ]);
  const declarations = [...css.matchAll(/^\s*([a-z-]+)\s*:/gm)].map(
    (match) => match[1],
  );
  const nonLayoutProperties = declarations.filter(
    (property) => !layoutProperties.has(property),
  );

  assert.deepEqual(nonLayoutProperties, []);
  assert.doesNotMatch(css, /--[\w-]+\s*:/);
  assert.doesNotMatch(
    css,
    /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\bvar\(|gradient\(|!important/i,
  );
  assert.doesNotMatch(
    css,
    /\b(?:border-radius|box-shadow|filter|opacity|transition|animation)\s*:/i,
  );
  assert.doesNotMatch(page, /\bstyle=\{\{/);
});
