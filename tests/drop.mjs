// 파일 전송 화면 테스트: 로컬에서 띄우고 실제 Supabase 저장소에 올리고 받고 지운다.
// 실행: node --test tests/drop.mjs   (토큰 필요 없음)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, extname } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = new URL("..", import.meta.url).pathname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
let server, base, browser;

before(async () => {
  server = createServer(async (req, res) => {
    const p = join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    try { const b = await readFile(p); res.writeHead(200, { "Content-Type": TYPES[extname(p)] || "application/octet-stream" }); res.end(b); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}/`;
  // 한글 파일 이름이 "download"로 바뀌지 않도록 브라우저를 UTF-8 언어 설정으로 띄운다
  browser = await chromium.launch({ env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } });
});
after(async () => { await browser?.close(); server?.close(); });

async function open() {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.goto(base + "drop.html");
  await page.waitForSelector("#tabs .tab");
  return page;
}

test("lock screen links to file transfer and shows the text logo", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(base);
  assert.equal((await page.textContent("#lock h1")).trim(), "ㄴㅌ");
  await page.click("#drop-link");
  await page.waitForSelector("#tabs .tab");
  assert.match(page.url(), /drop\.html$/);
  await ctx.close();
});

test("upload on one computer, download and delete on another", async () => {
  const a = await open();
  const n = await a.locator("#tabs .tab").count();
  await a.click("#add-session");
  await a.waitForFunction((n) => document.querySelectorAll("#tabs .tab").length === n + 1, n);
  const sid = await a.getAttribute("#tabs .tab.on", "data-session");
  const name = `[TEST] 전송 ${Date.now()}.txt`;
  await a.setInputFiles("#pick", { name, mimeType: "text/plain", buffer: Buffer.from("안녕 파일") });
  await a.waitForSelector(`#files li[data-file] .fname:text("${name}")`);
  assert.match(await a.textContent("#files"), /분 남음/);

  const b = await open();
  await b.click(`#tabs [data-session="${sid}"]`);
  await b.waitForSelector(`#files li[data-file] .fname:text("${name}")`);
  const li = b.locator("#files li[data-file]", { hasText: name });
  const [dl] = await Promise.all([b.waitForEvent("download"), li.locator(".dl").click()]);
  assert.equal(dl.suggestedFilename(), name);
  const buf = await readFile(await dl.path());
  assert.equal(buf.toString(), "안녕 파일");

  await li.locator(".del").click();
  await b.waitForSelector(`#files .fname:text("${name}")`, { state: "detached" });
  await a.reload();
  await a.waitForSelector("#tabs .tab");
  assert.equal(await a.$(`#files .fname:text("${name}")`), null);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await a.context().close(); await b.context().close();
});

test("files over 50MB are refused before upload", async () => {
  const a = await open();
  await a.evaluate(() => {
    const big = new File([new Uint8Array(1)], "[TEST] big.bin");
    Object.defineProperty(big, "size", { value: 51 * 1024 * 1024 });
    const dt = new DataTransfer(); dt.items.add(big);
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await a.waitForFunction(() => /50MB/.test(document.getElementById("msg").textContent));
  await a.context().close();
});

test("a file dropped before the sessions load is still uploaded", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.route("**/rpc/memo_drop_list", async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue(); });
  await page.goto(base + "drop.html");
  const name = `[TEST] 일찍 ${Date.now()}.txt`;
  await page.setInputFiles("#pick", { name, mimeType: "text/plain", buffer: Buffer.from("x") });
  await page.waitForSelector(`#files li[data-file] .fname:text("${name}")`, { timeout: 20000 });
  const li = page.locator("#files li[data-file]", { hasText: name });
  await li.locator(".del").click();
  await page.waitForSelector(`#files .fname:text("${name}")`, { state: "detached", timeout: 20000 });
  await ctx.close();
});
