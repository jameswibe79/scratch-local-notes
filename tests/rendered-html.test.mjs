import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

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
  assert.match(html, /第一行就是标题/);
  assert.match(html, /从这里继续写/);
  assert.match(html, /所有内容只保存在这个浏览器中/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton/i);
});

test("supports local persistence and writing-first interactions", async () => {
  const [page, css] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(page, /localStorage\.setItem\(STORAGE_KEY/);
  assert.match(page, /pagehide/);
  assert.match(page, /splitPastedText/);
  assert.match(page, /ArrowDown/);
  assert.match(page, /ArrowUp/);
  assert.match(page, /Home/);
  assert.match(page, /End/);
  assert.match(page, /aria-orientation="vertical"/);
  assert.match(page, /已复制全文/);
  assert.match(page, /undoDelete/);

  assert.match(css, /grid-template-columns:\s*18rem\s+minmax\(0, 1fr\)/);
  assert.match(css, /\.writing-page/);
  assert.match(css, /\.title-line/);
  assert.match(css, /\.body-text/);
  assert.doesNotMatch(css, /gradient\(/i);
  assert.match(css, /--accent:\s*#376452/);
});
