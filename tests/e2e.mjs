// 화면 테스트: 로컬에서 사이트를 띄우고 실제 Supabase + 임시 토큰으로 시험한다.
// 실행: MEMO_TEST_TOKEN=... node --test tests/e2e.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, extname } from "node:path";
import { rpc, TOKEN } from "./rpc.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = new URL("..", import.meta.url).pathname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
const T = { p_token: TOKEN };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server, base, browser;
const created = [];

before(async () => {
  server = createServer(async (req, res) => {
    const p = join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    try { const b = await readFile(p); res.writeHead(200, { "Content-Type": TYPES[extname(p)] || "application/octet-stream" }); res.end(b); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

after(async () => {
  for (const id of created) {
    try { await rpc("memo_trash", { ...T, p_id: id }); } catch {}
    try { await rpc("memo_delete", { ...T, p_id: id }); } catch {}
  }
  // 화면에서 만든 [TEST] 메모도 정리
  try {
    for (const m of await rpc("memo_list", T)) if ((m.title || "").startsWith("[TEST]") || m.content.includes("[TEST]")) {
      try { await rpc("memo_trash", { ...T, p_id: m.id }); } catch {}
      try { await rpc("memo_delete", { ...T, p_id: m.id }); } catch {}
    }
  } catch {}
  await browser?.close();
  server?.close();
});

async function openApp({ token = TOKEN, ctx = {}, route } = {}) {
  const context = await browser.newContext(ctx);
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  if (route) await route(page);
  await page.addInitScript((t) => sessionStorage.setItem("memo_token", t), token);
  await page.goto(base);
  await page.waitForSelector("#app:not([hidden])");
  return page;
}

async function makeMemo(title, content) {
  const m = await rpc("memo_save", { ...T, p_id: null, p_title: title, p_content: content });
  created.push(m.id);
  return m;
}
const getMemo = async (id) => (await rpc("memo_list", T)).find((x) => x.id === id);
const editorBody = "#editor .toastui-editor-ww-container .ProseMirror";

test("lock screen starts loading the editor script", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const seen = [];
  page.on("request", (r) => seen.push(r.url()));
  await page.goto(base);
  await page.waitForSelector("#lock:not([hidden])");
  await sleep(300);
  assert.ok(seen.some((u) => u.startsWith(base + "vendor/toastui-editor-3.2.3/toastui-editor-all.min.js")));
  await context.close();
});

test("new memo with title, text and checklist is saved as markdown", async () => {
  const page = await openApp();
  await page.click("#new");
  await page.fill("#title", "[TEST] 새 메모");
  await page.click(editorBody);
  await page.keyboard.insertText("첫 문장");
  await page.keyboard.press("Enter");
  await page.evaluate(() => window.__memo.editor.exec("taskList"));
  await page.keyboard.insertText("할 일 하나");
  await sleep(1500);
  const id = await page.evaluate(() => window.__memo.currentId());
  created.push(id);
  const m = await getMemo(id);
  assert.equal(m.title, "[TEST] 새 메모");
  assert.match(m.content, /첫 문장/);
  assert.match(m.content, /\[ \] 할 일 하나/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test("opening an old plain-text memo does not rewrite it", async () => {
  const old = await makeMemo("[TEST] 옛 메모", "첫 줄\n둘째 줄\n\n- 대시\n* 별 1. 번호 #태그");
  const other = await makeMemo("[TEST] 다른 메모", "x");
  const page = await openApp();
  await page.click(`#list [data-id="${old.id}"]`);
  await page.waitForSelector(editorBody);
  assert.match(await page.textContent(editorBody), /둘째 줄/);
  await page.click(`#list [data-id="${other.id}"]`);
  await sleep(2000);
  const after = await getMemo(old.id);
  assert.equal(after.content, old.content);
  assert.equal(after.updated_at, old.updated_at);
  await page.context().close();
});

test("falls back to a plain textarea when the editor CDN fails", async () => {
  const m = await makeMemo("[TEST] 대체 편집", "원래 내용");
  const page = await openApp({ route: (p) => p.route("**/vendor/toastui-editor-3.2.3/**", (r) => r.abort()) });
  await page.click(`#list [data-id="${m.id}"]`);
  await page.waitForSelector("#fallback:not([hidden])");
  assert.ok(await page.isVisible("#notice"));
  assert.equal(await page.inputValue("#fallback"), "원래 내용");
  await page.fill("#fallback", "원래 내용 고침");
  await sleep(1500);
  assert.equal((await getMemo(m.id)).content, "원래 내용 고침");
  await page.context().close();
});

test("quick switch saves typed text to the original memo only", async () => {
  const a = await makeMemo("[TEST] A", "에이");
  const b = await makeMemo("[TEST] B", "비");
  const page = await openApp();
  await page.click(`#list [data-id="${a.id}"]`);
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 추가");
  await page.click(`#list [data-id="${b.id}"]`);
  await sleep(1500);
  assert.equal((await getMemo(a.id)).content, "에이 추가");
  const bAfter = await getMemo(b.id);
  assert.equal(bAfter.content, "비");
  assert.equal(bAfter.updated_at, b.updated_at);
  await page.context().close();
});

test("expired token locks the app and keeps the unsaved draft", async () => {
  const m = await makeMemo("[TEST] 만료", "처음");
  const page = await openApp();
  await page.click(`#list [data-id="${m.id}"]`);
  // 서버가 토큰 만료로 응답하는 상황을 흉내 낸다
  await page.route("**/rest/v1/rpc/memo_save", (r) => r.fulfill({
    status: 401, contentType: "application/json", body: JSON.stringify({ message: "unauthorized" }) }));
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 고침");
  await page.waitForSelector("#lock:not([hidden])", { timeout: 5000 });
  assert.match(await page.textContent("#lock-msg"), /다시 로그인해 주세요\./);
  const draft = JSON.parse(await page.evaluate(() => sessionStorage.getItem("memo_draft")));
  assert.equal(draft.id, m.id);
  assert.equal(draft.content, "처음 고침");
  assert.equal((await getMemo(m.id)).content, "처음");
  await page.context().close();
});

test("dark mode uses the editor dark theme", async () => {
  const page = await openApp({ ctx: { colorScheme: "dark" } });
  await page.click("#new");
  await page.waitForSelector(editorBody);
  created.push(await page.evaluate(() => window.__memo.currentId()));
  assert.ok(await page.$("#editor .toastui-editor-dark"));
  await page.context().close();
});

/* ---------- Task 5: 핀 · 태그 · 휴지통 · 단축키 · 내보내기 ---------- */

test("pin puts a memo in the pinned view and at the top", async () => {
  const a = await makeMemo("[TEST] 핀 대상", "핀");
  await sleep(50);
  await makeMemo("[TEST] 더 새 메모", "새");
  const page = await openApp();
  await page.click(`#list [data-id="${a.id}"]`);
  await page.click("#pin");
  await page.waitForSelector(`#list li:first-child[data-id="${a.id}"]`);
  assert.equal((await getMemo(a.id)).pinned, true);
  await page.click('#nav [data-view="pinned"]');
  const ids = await page.$$eval("#list li[data-id]", (els) => els.map((e) => e.dataset.id));
  assert.ok(ids.includes(a.id));
  for (const id of ids) assert.equal((await getMemo(id)).pinned, true);
  await page.context().close();
});

test("typing a #tag adds it to the sidebar and filters by it", async () => {
  const m = await makeMemo("[TEST] 태그", "내용");
  const page = await openApp();
  await page.click(`#list [data-id="${m.id}"]`);
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" #테스트태그");
  await sleep(1500);
  const tagBtn = '#nav [data-view="tag:테스트태그"]';
  await page.waitForSelector(tagBtn);
  assert.match(await page.textContent(tagBtn), /테스트태그\s*1/);
  await page.click(tagBtn);
  const ids = await page.$$eval("#list li[data-id]", (els) => els.map((e) => e.dataset.id));
  assert.deepEqual(ids, [m.id]);
  await page.context().close();
});

test("trash hides a memo everywhere, restore brings it back, purge deletes it", async () => {
  const m = await makeMemo("[TEST] 휴지통행", "본문 #휴지통태그");
  const page = await openApp();
  await page.click(`#list [data-id="${m.id}"]`);
  await page.click("#more");
  await page.click("#del");
  await page.waitForSelector(`#list [data-id="${m.id}"]`, { state: "detached" });
  assert.ok((await getMemo(m.id)).deleted_at);
  assert.equal(await page.$('#nav [data-view="tag:휴지통태그"]'), null);
  await page.fill("#search", "휴지통행");
  assert.equal(await page.$(`#list [data-id="${m.id}"]`), null);
  await page.fill("#search", "");
  // 내보내기에도 없음
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#export")]);
  const text = await (await import("node:fs/promises")).readFile(await dl.path(), "utf8");
  assert.ok(!text.includes("[TEST] 휴지통행"));
  // 휴지통에서 되살리기
  await page.click('#nav [data-view="trash"]');
  await page.click(`#list [data-id="${m.id}"]`);
  await page.waitForSelector("#trash-banner:not([hidden])");
  await page.click("#restore2");
  await page.waitForSelector("#trash-banner", { state: "hidden" });
  assert.equal((await getMemo(m.id)).deleted_at, null);
  // 다시 버리고 영구 삭제
  await page.click("#more");
  await page.click("#del");
  await page.click('#nav [data-view="trash"]');
  await page.click(`#list [data-id="${m.id}"]`);
  page.once("dialog", (d) => d.accept());
  await page.click("#more");
  await page.click("#purge");
  await page.waitForSelector(`#list [data-id="${m.id}"]`, { state: "detached" });
  assert.equal(await getMemo(m.id), undefined);
  await page.context().close();
});

test("keyboard shortcuts: Ctrl+K search, Ctrl+Alt+N new memo, Ctrl+S save", async () => {
  const page = await openApp();
  await page.keyboard.press("Control+k");
  assert.equal(await page.evaluate(() => document.activeElement.id), "search");
  const before = await page.$$eval("#list li[data-id]", (els) => els.length);
  await page.keyboard.press("Control+Alt+n");
  await page.waitForFunction((n) => document.querySelectorAll("#list li[data-id]").length === n + 1, before);
  const id = await page.evaluate(() => window.__memo.currentId());
  created.push(id);
  assert.equal(await page.evaluate(() => document.activeElement.id), "title");
  await page.keyboard.insertText("[TEST] 단축키");
  await page.keyboard.press("Control+s");
  await sleep(700);
  assert.equal((await getMemo(id)).title, "[TEST] 단축키");
  await page.context().close();
});

test("export downloads memo-YYYYMMDD.md with live memos", async () => {
  await makeMemo("[TEST] 내보내기 대상", "내보낼 본문");
  const page = await openApp();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#export")]);
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  assert.equal(dl.suggestedFilename(), `memo-${ymd}.md`);
  const text = await (await import("node:fs/promises")).readFile(await dl.path(), "utf8");
  assert.match(text, /# \[TEST\] 내보내기 대상/);
  assert.match(text, /내보낼 본문/);
  await page.context().close();
});

/* ---------- 최종 검토에서 나온 수정: 저장 실패 시 내용 보호 ---------- */

test("failed save blocks switching memos and retries later", async () => {
  const a = await makeMemo("[TEST] 실패 A", "에이");
  const b = await makeMemo("[TEST] 실패 B", "비");
  const page = await openApp();
  await page.click(`#list [data-id="${a.id}"]`);
  await page.route("**/rest/v1/rpc/memo_save", (r) => r.abort());
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 잃으면 안 됨");
  await page.click(`#list [data-id="${b.id}"]`);
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__memo.currentId()), a.id);
  assert.match(await page.textContent("#status"), /저장/);
  await page.unroute("**/rest/v1/rpc/memo_save");
  await page.waitForFunction(() => /저장됨/.test(document.getElementById("status").textContent), null, { timeout: 8000 });
  assert.equal((await getMemo(a.id)).content, "에이 잃으면 안 됨");
  await page.context().close();
});

test("locking with an unsaved failed edit keeps a draft", async () => {
  const a = await makeMemo("[TEST] 잠금 초안", "처음");
  const page = await openApp();
  await page.click(`#list [data-id="${a.id}"]`);
  await page.route("**/rest/v1/rpc/memo_save", (r) => r.abort());
  // 공용 테스트 토큰이 진짜로 로그아웃되지 않게 막는다
  await page.route("**/rest/v1/rpc/memo_logout", (r) => r.fulfill({ status: 204, body: "" }));
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 초안");
  await page.click("#logout");
  await page.waitForSelector("#lock:not([hidden])");
  const draft = JSON.parse(await page.evaluate(() => sessionStorage.getItem("memo_draft")));
  assert.equal(draft.id, a.id);
  assert.equal(draft.content, "처음 초안");
  await page.context().close();
});

test("401 draft includes text typed while the save was in flight", async () => {
  const a = await makeMemo("[TEST] 진행 중 입력", "처음");
  const page = await openApp();
  await page.click(`#list [data-id="${a.id}"]`);
  await page.route("**/rest/v1/rpc/memo_save", async (r) => {
    await sleep(1500);
    r.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ message: "unauthorized" }) });
  });
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 하나");
  await sleep(1100); // 0.8초 뒤 저장 요청이 나가고 서버 응답을 기다리는 중
  await page.keyboard.insertText(" 둘");
  await page.waitForSelector("#lock:not([hidden])", { timeout: 5000 });
  const draft = JSON.parse(await page.evaluate(() => sessionStorage.getItem("memo_draft")));
  assert.equal(draft.content, "처음 하나 둘");
  await page.context().close();
});

test("closing the tab with a pending draft asks before leaving", async () => {
  const a = await makeMemo("[TEST] 닫기 경고", "처음");
  const page = await openApp();
  await page.click(`#list [data-id="${a.id}"]`);
  await page.route("**/rest/v1/rpc/memo_save", (r) => r.fulfill({
    status: 401, contentType: "application/json", body: JSON.stringify({ message: "unauthorized" }) }));
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 고침");
  await page.waitForSelector("#lock:not([hidden])", { timeout: 5000 });
  let asked = false;
  page.on("dialog", (d) => { if (d.type() === "beforeunload") asked = true; d.dismiss().catch(() => {}); });
  await page.close({ runBeforeUnload: true });
  await sleep(500);
  assert.equal(asked, true);
  await page.context().close();
});

test("editor files come from this site, not a third-party CDN", async () => {
  const page = await openApp();
  const urls = await page.$$eval("script[src], link[href]", (els) => els.map((e) => e.src || e.href));
  assert.ok(urls.length >= 4, JSON.stringify(urls));
  for (const u of urls) assert.ok(u.startsWith(base), u);
  assert.ok(await page.evaluate(() => !!window.__memo.editor));
  await page.context().close();
});
