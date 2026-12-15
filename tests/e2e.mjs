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
  // [TEST] 폴더 정리 (안의 메모는 휴지통으로 간 뒤 아래에서 지워짐)
  try {
    for (const f of await rpc("memo_folder_list", T)) if (f.name.startsWith("[TEST]")) {
      try { await rpc("memo_folder_delete", { ...T, p_id: f.id }); } catch {}
    }
  } catch {}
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
// 서버 응답이 느릴 때를 견디도록 조건이 맞을 때까지 DB를 다시 읽는다
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  let v;
  while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(250); }
  return v;
}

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
  await until(async () => (await getMemo(id)).title === "[TEST] 단축키", 3000);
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

/* ---------- v3 Task 3: 폴더 트리 ---------- */

const folderRow = (id) => `#nav [data-view="folder:${id}"]`;
async function mkFolder(name, parent = null) {
  return rpc("memo_folder_save", { ...T, p_id: null, p_parent_id: parent, p_name: name });
}
async function folderByName(page, name) {
  return page.evaluate((n) => window.__memo.folders().find((f) => f.name === n), name);
}
async function memoIn(title, folderId, content = "x") {
  const m = await rpc("memo_create", { ...T, p_folder_id: folderId });
  created.push(m.id);
  return rpc("memo_save", { ...T, p_id: m.id, p_title: title, p_content: content });
}

test("create, rename and nest folders from the sidebar", async () => {
  const page = await openApp();
  await page.click("#folder-add");
  await page.fill("input.folder-name-edit", "[TEST] 공부");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__memo.folders().some((f) => f.name === "[TEST] 공부"));
  const a = await folderByName(page, "[TEST] 공부");
  await page.click(folderRow(a.id), { button: "right" });
  await page.click('#ctx [data-act="sub"]');
  await page.fill("input.folder-name-edit", "[TEST] 리액트");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__memo.folders().some((f) => f.name === "[TEST] 리액트"));
  const b = await folderByName(page, "[TEST] 리액트");
  assert.equal(b.parent_id, a.id);
  await page.waitForSelector(folderRow(b.id));
  const dbList = await rpc("memo_folder_list", T);
  assert.equal(dbList.find((f) => f.id === b.id).parent_id, a.id);
  await page.click(folderRow(b.id), { button: "right" });
  await page.click('#ctx [data-act="rename"]');
  await page.fill("input.folder-name-edit", "[TEST] 리액트 훅");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__memo.folders().some((f) => f.name === "[TEST] 리액트 훅"));
  assert.ok((await rpc("memo_folder_list", T)).some((f) => f.id === b.id && f.name === "[TEST] 리액트 훅"));
  await page.context().close();
});

test("new memo goes into the viewed folder and shows its path", async () => {
  const f = await mkFolder("[TEST] 새메모폴더");
  const page = await openApp();
  await page.click(folderRow(f.id));
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  const id = await page.evaluate(() => window.__memo.currentId());
  await page.fill("#title", "[TEST] 폴더 안 새 메모");
  await sleep(1500);
  const m = await getMemo(id);
  assert.equal(m.folder_id, f.id);
  assert.match(await page.textContent("#path"), /\[TEST\] 새메모폴더/);
  await page.context().close();
});

test("drag a memo into a folder and back to unfiled", async () => {
  const f = await mkFolder("[TEST] 끌기");
  const m = await makeMemo("[TEST] 끌 메모", "x");
  const page = await openApp();
  await page.dragAndDrop(`#list [data-id="${m.id}"]`, folderRow(f.id));
  await sleep(800);
  assert.equal((await getMemo(m.id)).folder_id, f.id);
  await page.click(folderRow(f.id));
  await page.dragAndDrop(`#list [data-id="${m.id}"]`, '#nav [data-view="folder:none"]');
  await sleep(800);
  assert.equal((await getMemo(m.id)).folder_id, null);
  await page.context().close();
});

test("dragging a folder into its own child is refused", async () => {
  const a = await mkFolder("[TEST] 부모");
  const b = await mkFolder("[TEST] 자식", a.id);
  const c = await mkFolder("[TEST] 다른");
  const page = await openApp();
  await page.dragAndDrop(folderRow(a.id), folderRow(b.id));
  await sleep(800);
  assert.equal((await rpc("memo_folder_list", T)).find((f) => f.id === a.id).parent_id, null);
  await page.dragAndDrop(folderRow(c.id), folderRow(a.id));
  await sleep(800);
  assert.equal((await rpc("memo_folder_list", T)).find((f) => f.id === c.id).parent_id, a.id);
  await page.context().close();
});

test("deleting a folder warns, removes subfolders and trashes memos", async () => {
  const a = await mkFolder("[TEST] 지울폴더");
  const b = await mkFolder("[TEST] 지울하위", a.id);
  const m1 = await memoIn("[TEST] 폴더메모1", a.id);
  const m2 = await memoIn("[TEST] 폴더메모2", b.id);
  const page = await openApp();
  let msg = "";
  page.once("dialog", (d) => { msg = d.message(); d.accept(); });
  await page.click(folderRow(a.id), { button: "right" });
  await page.click('#ctx [data-act="delete"]');
  await page.waitForSelector(folderRow(a.id), { state: "detached" });
  assert.equal(msg, "폴더 '[TEST] 지울폴더'를 삭제할까요? 하위 폴더 1개도 함께 삭제되고, 안에 있는 메모 2개는 휴지통으로 갑니다.");
  assert.ok((await getMemo(m1.id)).deleted_at);
  assert.ok((await getMemo(m2.id)).deleted_at);
  assert.ok(!(await rpc("memo_folder_list", T)).some((f) => f.id === b.id));
  await page.context().close();
});

test("deleting the folder of the open memo saves typed text first", async () => {
  const a = await mkFolder("[TEST] 열린폴더");
  const m = await memoIn("[TEST] 열린 메모", a.id, "처음");
  const page = await openApp();
  await page.click(folderRow(a.id));
  await page.click(`#list [data-id="${m.id}"]`);
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 추가");
  page.once("dialog", (d) => d.accept());
  await page.click(folderRow(a.id), { button: "right" });
  await page.click('#ctx [data-act="delete"]');
  await page.waitForSelector(folderRow(a.id), { state: "detached" });
  await page.waitForSelector("#doc", { state: "hidden" });
  const after = await getMemo(m.id);
  assert.equal(after.content, "처음 추가");
  assert.ok(after.deleted_at);
  await page.context().close();
});

test("collapsed folders stay collapsed after reload", async () => {
  const a = await mkFolder("[TEST] 접기");
  const b = await mkFolder("[TEST] 접힌자식", a.id);
  const page = await openApp();
  await page.waitForSelector(folderRow(b.id));
  await page.click(`${folderRow(a.id)} .twisty`);
  await page.waitForSelector(folderRow(b.id), { state: "detached" });
  await page.reload();
  await page.waitForSelector("#app:not([hidden])");
  await page.waitForSelector(folderRow(a.id));
  assert.equal(await page.$(folderRow(b.id)), null);
  await page.context().close();
});

/* ---------- v3 Task 4: 우클릭 · 여러 개 선택 · 이동 · 휴지통 비우기 ---------- */
const li = (id) => `#list [data-id="${id}"]`;

test("right-click a memo and trash it", async () => {
  const m = await makeMemo("[TEST] 우클릭 삭제", "x");
  const page = await openApp();
  await page.click(li(m.id), { button: "right" });
  await page.click('#ctx [data-act="trash"]');
  await page.waitForSelector(li(m.id), { state: "detached" });
  assert.ok((await getMemo(m.id)).deleted_at);
  await page.context().close();
});

test("ctrl+click multi-select then trash all", async () => {
  const a = await makeMemo("[TEST] 여럿1", "x");
  const b = await makeMemo("[TEST] 여럿2", "x");
  const c = await makeMemo("[TEST] 여럿3", "x");
  const page = await openApp();
  for (const m of [a, b, c]) await page.click(li(m.id), { modifiers: ["Control"] });
  assert.equal(await page.locator("#list li.selected").count(), 3);
  await page.click(li(b.id), { button: "right" });
  assert.match(await page.textContent("#ctx > :first-child"), /선택한 3개/);
  await page.click('#ctx [data-act="trash"]');
  await page.waitForSelector(li(a.id), { state: "detached" });
  for (const m of [a, b, c]) assert.ok((await getMemo(m.id)).deleted_at);
  await page.context().close();
});

test("shift+click selects a range", async () => {
  const a = await makeMemo("[TEST] 범위1", "x");
  const b = await makeMemo("[TEST] 범위2", "x");
  const c = await makeMemo("[TEST] 범위3", "x");
  const page = await openApp();
  await page.click(li(c.id));
  await page.click(li(a.id), { modifiers: ["Shift"] });
  const sel = await page.$$eval("#list li.selected", (els) => els.map((e) => e.dataset.id).sort());
  assert.deepEqual(sel, [a.id, b.id, c.id].sort());
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#list li.selected").count(), 0);
  await page.context().close();
});

test("move selected memos via picker", async () => {
  const f = await mkFolder("[TEST] 고르기");
  const a = await makeMemo("[TEST] 옮길1", "x");
  const b = await makeMemo("[TEST] 옮길2", "x");
  const page = await openApp();
  await page.click(li(a.id), { modifiers: ["Control"] });
  await page.click(li(b.id), { modifiers: ["Control"] });
  await page.click(li(a.id), { button: "right" });
  await page.click('#ctx [data-act="move"]');
  await page.click(`#picker [data-folder="${f.id}"]`);
  await page.waitForSelector("#picker", { state: "hidden" });
  await until(async () => (await getMemo(b.id)).folder_id === f.id);
  assert.equal((await getMemo(a.id)).folder_id, f.id);
  assert.equal((await getMemo(b.id)).folder_id, f.id);
  await page.context().close();
});

test("drag multiple selected memos", async () => {
  const f = await mkFolder("[TEST] 여럿끌기");
  const a = await makeMemo("[TEST] 끌기1", "x");
  const b = await makeMemo("[TEST] 끌기2", "x");
  const page = await openApp();
  await page.click(li(a.id), { modifiers: ["Control"] });
  await page.click(li(b.id), { modifiers: ["Control"] });
  await page.dragAndDrop(li(a.id), folderRow(f.id));
  await sleep(800);
  assert.equal((await getMemo(a.id)).folder_id, f.id);
  assert.equal((await getMemo(b.id)).folder_id, f.id);
  await page.context().close();
});

test("trashing a selection that includes the open memo saves typed text first", async () => {
  const a = await makeMemo("[TEST] 열린 선택", "처음");
  const b = await makeMemo("[TEST] 같이 선택", "x");
  const page = await openApp();
  await page.click(li(a.id));
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 추가");
  await page.click(li(a.id), { modifiers: ["Control"] });
  await page.click(li(b.id), { modifiers: ["Control"] });
  await page.click(li(b.id), { button: "right" });
  await page.click('#ctx [data-act="trash"]');
  await page.waitForSelector("#doc", { state: "hidden" });
  const after = await getMemo(a.id);
  assert.equal(after.content, "처음 추가");
  assert.ok(after.deleted_at);
  assert.ok((await getMemo(b.id)).deleted_at);
  await page.context().close();
});

test("trash context menu restores and purges", async () => {
  const a = await makeMemo("[TEST] 휴지통 되살릴", "x");
  const b = await makeMemo("[TEST] 휴지통 지울", "x");
  await rpc("memo_trash", { ...T, p_id: a.id });
  await rpc("memo_trash", { ...T, p_id: b.id });
  const page = await openApp();
  await page.click('#nav [data-view="trash"]');
  await page.click(li(a.id), { button: "right" });
  await page.click('#ctx [data-act="restore"]');
  await page.waitForSelector(li(a.id), { state: "detached" });
  assert.equal((await getMemo(a.id)).deleted_at, null);
  page.once("dialog", (d) => d.accept());
  await page.click(li(b.id), { button: "right" });
  await page.click('#ctx [data-act="purge"]');
  await page.waitForSelector(li(b.id), { state: "detached" });
  assert.equal(await getMemo(b.id), undefined);
  await page.context().close();
});

test("empty trash button", async (t) => {
  // 실제 휴지통에 내 메모가 있으면 영구 삭제하지 않도록 건너뛴다
  if ((await rpc("memo_list", T)).some((m) => m.deleted_at && !(m.title || "").startsWith("[TEST]"))) {
    t.skip("real memos are in the trash");
    return;
  }
  const a = await makeMemo("[TEST] 비울1", "x");
  await rpc("memo_trash", { ...T, p_id: a.id });
  const page = await openApp();
  await page.click('#nav [data-view="trash"]');
  let msg = "";
  page.once("dialog", (d) => { msg = d.message(); d.accept(); });
  await page.click("#empty-trash");
  await page.waitForSelector(li(a.id), { state: "detached" });
  assert.match(msg, /영구 삭제/);
  assert.ok(!(await rpc("memo_list", T)).some((m) => m.deleted_at));
  await page.context().close();
});

test("editor more-menu move works", async () => {
  const f = await mkFolder("[TEST] 더보기이동");
  const a = await makeMemo("[TEST] 더보기 메모", "x");
  const page = await openApp();
  await page.click(li(a.id));
  await page.click("#more");
  await page.click("#move");
  await page.click(`#picker [data-folder="${f.id}"]`);
  await until(async () => (await getMemo(a.id)).folder_id === f.id);
  assert.equal((await getMemo(a.id)).folder_id, f.id);
  assert.match(await page.textContent("#path"), /\[TEST\] 더보기이동/);
  await page.context().close();
});

test("right-click outside the list shows the browser menu", async () => {
  const a = await makeMemo("[TEST] 기본메뉴", "x");
  const page = await openApp();
  await page.click(li(a.id));
  const prevented = await page.evaluate(() => {
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    document.getElementById("title").dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  assert.equal(prevented, false);
  assert.ok(await page.$eval("#ctx", (e) => e.hidden));
  await page.context().close();
});

/* ---------- v3 Task 5: 빈 메모 정리 · 지워진 메모 보호 ---------- */
test("leaving an empty new memo deletes it", async () => {
  const other = await makeMemo("[TEST] 옆 메모", "x");
  const page = await openApp();
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  const id = await page.evaluate(() => window.__memo.currentId());
  await page.click(li(other.id));
  await page.waitForFunction((id) => !document.querySelector(`#list [data-id="${id}"]`), id);
  assert.equal(await until(async () => (await getMemo(id)) === undefined), true);
  await page.context().close();
});

test("a title typed just before leaving is kept", async () => {
  const other = await makeMemo("[TEST] 옆 메모2", "x");
  const page = await openApp();
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  const id = await page.evaluate(() => window.__memo.currentId());
  created.push(id);
  await page.fill("#title", "[TEST] 빠르게");
  await page.click(li(other.id));
  await sleep(1500);
  const m = await getMemo(id);
  assert.ok(m);
  assert.equal(m.title, "[TEST] 빠르게");
  await page.context().close();
});

test("login cleanup spares a fresh empty memo", async () => {
  const m = await rpc("memo_create", { ...T, p_folder_id: null });
  created.push(m.id);
  const page = await openApp();
  await sleep(1000);
  assert.ok(await getMemo(m.id));
  await page.context().close();
});

test("saving a memo deleted elsewhere recreates it", async () => {
  const m = await makeMemo("[TEST] 다른 곳 삭제", "처음");
  const page = await openApp();
  await page.click(li(m.id));
  await page.waitForSelector(editorBody);
  await rpc("memo_trash", { ...T, p_id: m.id });
  await rpc("memo_delete", { ...T, p_id: m.id });
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 추가");
  await page.waitForFunction(() => /이 메모는 다른 곳에서 지워졌습니다/.test(document.body.textContent), null, { timeout: 8000 });
  const again = await until(async () => (await rpc("memo_list", T)).find((x) => x.title === "[TEST] 다른 곳 삭제" && x.content === "처음 추가"));
  assert.ok(again);
  assert.notEqual(again.id, m.id);
  created.push(again.id);
  await page.context().close();
});

/* ---------- v3 Task 6: 입력 자동 변환 ---------- */
async function freshEditor() {
  const page = await openApp();
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  created.push(await page.evaluate(() => window.__memo.currentId()));
  await page.fill("#title", "[TEST] 자동 변환");
  await page.click(editorBody);
  return page;
}
const md = (page) => page.evaluate(() => window.__memo.editor.getMarkdown());

for (const [keys, rest, expect] of [
  ["[] ", "할일", /^\* \[ \] 할일$/m],
  ["[x] ", "끝낸 일", /^\* \[x\] 끝낸 일$/m],
  ["- ", "하나", /^\* 하나$/m],
  ["1. ", "첫째", /^1\. 첫째$/m],
  ["## ", "소제목", /^## 소제목$/m],
  ["> ", "인용", /^> 인용$/m],
]) {
  test(`typing "${keys}" at line start converts`, async () => {
    const page = await freshEditor();
    await page.keyboard.type(keys);
    await page.keyboard.type(rest);
    assert.match(await md(page), expect);
    await page.context().close();
  });
}

test("--- then Enter makes a divider and ``` then Enter makes a code block", async () => {
  const page = await freshEditor();
  await page.keyboard.type("---");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(`${editorBody} hr`).count(), 1);
  await page.keyboard.type("```");
  await page.keyboard.press("Enter");
  await page.keyboard.type("code");
  assert.equal(await page.locator(`${editorBody} pre`).count(), 1);
  assert.match(await md(page), /```\s*\ncode\n```/);
  await page.context().close();
});

test("markers in the middle of a line or inside a list stay text", async () => {
  const page = await freshEditor();
  await page.keyboard.type("가 - 나");
  assert.match(await md(page), /^가 - 나$/m);
  await page.keyboard.press("Enter");
  await page.keyboard.type("- ");
  await page.keyboard.type("항목");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- 안쪽");
  assert.equal(await page.locator(`${editorBody} ul ul`).count(), 0);
  assert.match(await md(page), /안쪽/);
  await page.context().close();
});

test("a key event during IME composition is not converted", async () => {
  const page = await freshEditor();
  await page.keyboard.type("[]");
  const prevented = await page.evaluate((sel) => {
    const ev = new KeyboardEvent("keydown", { key: " ", code: "Space", isComposing: true, bubbles: true, cancelable: true });
    document.querySelector(sel).dispatchEvent(ev);
    return ev.defaultPrevented;
  }, editorBody);
  assert.equal(prevented, false);
  assert.equal(await page.locator(`${editorBody} li`).count(), 0);
  await page.context().close();
});

/* ---------- 최종 검토 수정 ---------- */
test("a draft whose memo was cleaned up is saved as a new memo", async () => {
  const draft = { id: "00000000-0000-4000-8000-000000000001", title: "[TEST] 살린 초안", content: "초안 내용" };
  const page = await openApp({ route: (p) => p.addInitScript((d) => sessionStorage.setItem("memo_draft", d), JSON.stringify(draft)) });
  const m = await until(async () => (await rpc("memo_list", T)).find((x) => x.title === draft.title && x.content === draft.content));
  assert.ok(m);
  created.push(m.id);
  await page.waitForFunction((t) => document.getElementById("title").value === t, draft.title);
  await page.context().close();
});

test("clicking the current view keeps an open empty memo", async () => {
  const page = await openApp();
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  const id = await page.evaluate(() => window.__memo.currentId());
  created.push(id);
  await page.click('#nav [data-view="all"]');
  await sleep(800);
  assert.equal(await page.evaluate(() => window.__memo.currentId()), id);
  assert.ok(await getMemo(id));
  await page.context().close();
});

test("text typed while an empty memo is being discarded is kept", async () => {
  const page = await openApp({ route: (p) => p.route("**/rpc/memo_discard_empty", async (r) => { const res = await r.fetch(); await sleep(1500); await r.fulfill({ response: res }); }) });
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  await page.keyboard.press("Control+Alt+n");
  await sleep(300);                         // 비우기 요청은 이미 서버에서 처리됨 (응답만 늦음)
  await page.keyboard.insertText("[TEST] 늦은 글자");
  const m = await until(async () => (await rpc("memo_list", T)).find((x) => x.title === "[TEST] 늦은 글자"), 8000);
  assert.ok(m);
  created.push(m.id);
  assert.equal(await page.inputValue("#title"), "[TEST] 늦은 글자");
  await sleep(1500);
  assert.equal((await rpc("memo_list", T)).filter((x) => x.title === "[TEST] 늦은 글자").length, 1);
  await page.context().close();
});

test("moving the open memo while its save is in flight keeps the new folder", async () => {
  const f = await mkFolder("[TEST] 저장중이동");
  const a = await makeMemo("[TEST] 저장중 메모", "처음");
  const page = await openApp({ route: (p) => p.route("**/rpc/memo_save", async (r) => { const res = await r.fetch(); await sleep(1500); await r.fulfill({ response: res }); }) });
  await page.click(li(a.id));
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 추가");
  await sleep(1000);                       // 자동 저장 요청이 나간 뒤 (응답은 늦게 옴)
  await page.click("#more");
  await page.click("#move");
  await page.click(`#picker [data-folder="${f.id}"]`);
  await sleep(3000);
  await page.click("#more");
  await page.click("#move");
  assert.equal(await page.getAttribute(`#picker [data-folder="${f.id}"]`, "class"), "here");
  await page.keyboard.press("Escape");
  const m = await getMemo(a.id);
  assert.equal(m.folder_id, f.id);
  assert.equal(m.content, "처음 추가");
  await page.context().close();
});

/* ---------- 작은 손질 ---------- */
test("trashing an empty memo from the more menu shows no error", async () => {
  const page = await openApp();
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  const id = await page.evaluate(() => window.__memo.currentId());
  await page.click("#more");
  await page.click("#del");
  await page.waitForSelector("#doc", { state: "hidden" });
  assert.doesNotMatch(await page.textContent("#status"), /실패/);
  assert.equal(await until(async () => (await getMemo(id)) === undefined), true);
  await page.context().close();
});

test("deleting another folder keeps the open empty memo", async () => {
  const f = await mkFolder("[TEST] 남의폴더");
  const page = await openApp();
  await page.click("#new");
  await page.waitForSelector("#doc:not([hidden])");
  const id = await page.evaluate(() => window.__memo.currentId());
  created.push(id);
  page.once("dialog", (d) => d.accept());
  await page.click(folderRow(f.id), { button: "right" });
  await page.click('#ctx [data-act="delete"]');
  await page.waitForSelector(folderRow(f.id), { state: "detached" });
  assert.equal(await page.evaluate(() => window.__memo.currentId()), id);
  assert.ok(await getMemo(id));
  await page.context().close();
});

test("phone folder chips use › between folder names", async () => {
  const a = await mkFolder("[TEST] 폰부모");
  const b = await mkFolder("[TEST] 폰자식", a.id);
  const page = await openApp({ ctx: { viewport: { width: 390, height: 760 } } });
  assert.equal((await page.textContent(`${folderRow(b.id)} .fpath`)).trim(), "[TEST] 폰부모 › [TEST] 폰자식");
  await page.context().close();
});

test("a failed recovery save does not pile up new memos", async () => {
  const m = await makeMemo("[TEST] 복구 한 번", "처음");
  let failed = false;
  const page = await openApp({ route: (p) => p.route("**/rpc/memo_save", async (r) => {
    const body = JSON.parse(r.request().postData());
    if (body.p_id !== m.id && !failed) { failed = true; return r.fulfill({ status: 500, body: '{"message":"boom"}' }); }
    return r.continue();
  }) });
  await page.click(li(m.id));
  await page.waitForSelector(editorBody);
  await rpc("memo_trash", { ...T, p_id: m.id });
  await rpc("memo_delete", { ...T, p_id: m.id });
  await page.click(editorBody);
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 추가");
  const again = await until(async () => (await rpc("memo_list", T)).find((x) => x.title === "[TEST] 복구 한 번" && x.content === "처음 추가"), 12000);
  assert.ok(again);
  created.push(again.id);
  await sleep(1000);
  const list = await rpc("memo_list", T);
  assert.equal(list.filter((x) => !x.title && !x.content && x.created_at > m.created_at).length, 0);
  await page.context().close();
});
