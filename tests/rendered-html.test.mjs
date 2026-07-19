import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  documentTextToFields,
  fieldsToDocumentText,
} from "../app/note-text.mjs";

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
  assert.match(html, /aria-orientation="vertical"/);
  assert.match(html, /读取中/);
  assert.match(html, /仅保存在此浏览器/);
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

test("supports local persistence and writing-first interactions", async () => {
  const [page, css] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(page, /localStorage\.setItem\(STORAGE_KEY/);
  assert.match(page, /const STORAGE_KEY = "zancun-local-notes-v1"/);
  assert.match(page, /type StoredNotes = \{[\s\S]*?version: 1;/);
  assert.match(page, /pagehide/);
  assert.match(page, /ArrowDown/);
  assert.match(page, /ArrowUp/);
  assert.match(page, /Home/);
  assert.match(page, /End/);
  assert.match(page, /aria-orientation="vertical"/);
  assert.match(page, /已复制全文/);
  assert.match(page, /undoDelete/);
  assert.equal((page.match(/contentEditable=/g) ?? []).length, 1);
  assert.match(
    page,
    /className="document-editor"[\s\S]{0,300}contentEditable="plaintext-only"/,
  );
  assert.match(page, /aria-multiline="true"/);
  assert.match(page, /documentTextToFields\(readEditorText\(editorRef\.current\)\)/);
  assert.match(page, /fieldsToDocumentText\(activeNote\)/);
  assert.match(page, /writeEditorText/);
  assert.doesNotMatch(page, /titleEditorRef|bodyEditorRef|title-line|body-text/);
  assert.doesNotMatch(page, /handleTitle|handleBody|splitPastedText/);
  assert.doesNotMatch(page, /aria-multiline="false"|insertParagraph|insertLineBreak/);
  assert.doesNotMatch(page, /<h1\b/);
  assert.doesNotMatch(page, /<input\b|<textarea\b/);

  assert.match(css, /grid-template-columns:\s*13rem\s+minmax\(0, 1fr\)/);
  assert.match(css, /\.document-editor/);
  assert.doesNotMatch(css, /\.title-line|\.body-text|\.writing-page/);
  assert.match(css, /\.sidebar\s*\{[^}]*font-size:\s*0\.8125rem/s);
  assert.match(css, /\.document-editor\s*\{[^}]*font-size:\s*0\.9375rem/s);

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
    "min-height",
    "min-width",
    "outline",
    "overflow",
    "overflow-wrap",
    "overflow-y",
    "padding",
    "padding-bottom",
    "padding-inline",
    "text-overflow",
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
