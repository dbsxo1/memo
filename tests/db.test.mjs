import { test } from "node:test";
import assert from "node:assert/strict";
import { rpc, TOKEN, URL_BASE, KEY } from "./rpc.mjs";

const T = { p_token: TOKEN };

test("pin, trash, restore, delete flow", async () => {
  const m = await rpc("memo_save", { ...T, p_id: null, p_title: "[TEST] db flow", p_content: "x" });
  try {
    const p = await rpc("memo_set_pinned", { ...T, p_id: m.id, p_pinned: true });
    assert.equal(p.pinned, true);
    assert.equal(p.updated_at, m.updated_at);
    await assert.rejects(rpc("memo_delete", { ...T, p_id: m.id }), /not_in_trash/);
    const t = await rpc("memo_trash", { ...T, p_id: m.id });
    assert.ok(t.deleted_at);
    assert.equal(t.pinned, false);
    const r = await rpc("memo_restore", { ...T, p_id: m.id });
    assert.equal(r.deleted_at, null);
    await rpc("memo_trash", { ...T, p_id: m.id });
    await rpc("memo_delete", { ...T, p_id: m.id });
    const list = await rpc("memo_list", T);
    assert.ok(!list.some(x => x.id === m.id));
  } finally {
    try { await rpc("memo_trash", { ...T, p_id: m.id }); await rpc("memo_delete", { ...T, p_id: m.id }); } catch {}
  }
});

test("memo_list returns pinned and deleted_at fields", async () => {
  const list = await rpc("memo_list", T);
  for (const x of list) { assert.ok("pinned" in x); assert.ok("deleted_at" in x); }
});

test("unknown id raises not_found", async () => {
  const id = "00000000-0000-0000-0000-000000000000";
  await assert.rejects(rpc("memo_set_pinned", { ...T, p_id: id, p_pinned: true }), /not_found/);
  await assert.rejects(rpc("memo_trash", { ...T, p_id: id }), /not_found/);
  await assert.rejects(rpc("memo_restore", { ...T, p_id: id }), /not_found/);
});

test("bad token is unauthorized", async () => {
  await assert.rejects(rpc("memo_trash", { p_token: "nope", p_id: "00000000-0000-0000-0000-000000000000" }), /unauthorized/);
});

test("anon cannot read backup table", async () => {
  const res = await fetch(URL_BASE + "memo_backup_20261214?select=*", { headers: { apikey: KEY } });
  const body = await res.text();
  assert.ok(!res.ok || body === "[]", `got ${res.status} ${body.slice(0, 80)}`);
});

/* ---------- v3: 폴더 · 여러 개 처리 · 빈 메모 정리 ---------- */

const folders = [];
const mkFolder = async (name, parent = null) => {
  const f = await rpc("memo_folder_save", { ...T, p_id: null, p_parent_id: parent, p_name: name });
  folders.push(f.id);
  return f;
};
const mkMemo = (title, content = "x") => rpc("memo_save", { ...T, p_id: null, p_title: title, p_content: content });
const purge = async (id) => { try { await rpc("memo_trash", { ...T, p_id: id }); await rpc("memo_delete", { ...T, p_id: id }); } catch {} };
const memoById = async (id) => (await rpc("memo_list", T)).find((m) => m.id === id);

test.after(async () => {
  for (const id of folders.reverse()) { try { await rpc("memo_folder_delete", { ...T, p_id: id }); } catch {} }
  for (const m of await rpc("memo_list", T)) if ((m.title || "").startsWith("[TEST]")) await purge(m.id);
});

test("folder create, rename and nest", async () => {
  const a = await mkFolder("[TEST] A");
  assert.equal(a.parent_id, null);
  const r = await rpc("memo_folder_save", { ...T, p_id: a.id, p_parent_id: null, p_name: "  [TEST] A2  " });
  assert.equal(r.name, "[TEST] A2");
  const b = await mkFolder("[TEST] B", a.id);
  assert.equal(b.parent_id, a.id);
  const list = await rpc("memo_folder_list", T);
  assert.ok(list.some((f) => f.id === b.id && f.parent_id === a.id));
  await assert.rejects(rpc("memo_folder_save", { ...T, p_id: null, p_parent_id: null, p_name: "   " }), /bad_name/);
  await assert.rejects(rpc("memo_folder_save", { ...T, p_id: null, p_parent_id: null, p_name: "x".repeat(51) }), /bad_name/);
});

test("folder cycle refused", async () => {
  const a = await mkFolder("[TEST] C1");
  const b = await mkFolder("[TEST] C2", a.id);
  await assert.rejects(rpc("memo_folder_save", { ...T, p_id: a.id, p_parent_id: b.id, p_name: "[TEST] C1" }), /cycle/);
  await assert.rejects(rpc("memo_folder_save", { ...T, p_id: a.id, p_parent_id: a.id, p_name: "[TEST] C1" }), /cycle/);
});

test("folder depth limit is 5", async () => {
  let parent = null; const chain = [];
  for (let i = 1; i <= 5; i++) { const f = await mkFolder(`[TEST] D${i}`, parent); chain.push(f); parent = f.id; }
  await assert.rejects(rpc("memo_folder_save", { ...T, p_id: null, p_parent_id: parent, p_name: "[TEST] D6" }), /too_deep/);
  // 높이 2짜리 서브트리를 깊이 4 폴더 아래로 옮기면 6단계 → 거부
  const s1 = await mkFolder("[TEST] S1");
  await mkFolder("[TEST] S2", s1.id);
  await assert.rejects(rpc("memo_folder_save", { ...T, p_id: s1.id, p_parent_id: chain[3].id, p_name: "[TEST] S1" }), /too_deep/);
  const ok = await rpc("memo_folder_save", { ...T, p_id: s1.id, p_parent_id: chain[2].id, p_name: "[TEST] S1" });
  assert.equal(ok.parent_id, chain[2].id);
});

test("folder delete removes subfolders and trashes memos recursively", async () => {
  const a = await mkFolder("[TEST] DelA");
  const b = await mkFolder("[TEST] DelB", a.id);
  const m1 = await rpc("memo_create", { ...T, p_folder_id: a.id });
  await rpc("memo_save", { ...T, p_id: m1.id, p_title: "[TEST] m1", p_content: "1" });
  const m2 = await rpc("memo_create", { ...T, p_folder_id: b.id });
  await rpc("memo_save", { ...T, p_id: m2.id, p_title: "[TEST] m2", p_content: "2" });
  const m3 = await mkMemo("[TEST] m3");
  const r = await rpc("memo_folder_delete", { ...T, p_id: a.id });
  assert.deepEqual(r, { folders: 2, memos: 2 });
  assert.ok((await memoById(m1.id)).deleted_at);
  assert.ok((await memoById(m2.id)).deleted_at);
  assert.equal((await memoById(m3.id)).deleted_at, null);
  const fl = await rpc("memo_folder_list", T);
  assert.ok(!fl.some((f) => f.id === a.id || f.id === b.id));
  const restored = await rpc("memo_restore", { ...T, p_id: m1.id });
  assert.equal(restored.folder_id, null);
});

test("memo_create in folder and memo_move keeps updated_at", async () => {
  const f = await mkFolder("[TEST] Move");
  const m = await rpc("memo_create", { ...T, p_folder_id: f.id });
  assert.equal(m.folder_id, f.id);
  assert.equal(m.title, "");
  const a = await mkMemo("[TEST] mv1"); const b = await mkMemo("[TEST] mv2");
  const n = await rpc("memo_move", { ...T, p_ids: [a.id, b.id], p_folder_id: f.id });
  assert.equal(n, 2);
  const a2 = await memoById(a.id);
  assert.equal(a2.folder_id, f.id);
  assert.equal(a2.updated_at, a.updated_at);
  await rpc("memo_move", { ...T, p_ids: [a.id], p_folder_id: null });
  assert.equal((await memoById(a.id)).folder_id, null);
  await assert.rejects(rpc("memo_move", { ...T, p_ids: [a.id], p_folder_id: "00000000-0000-0000-0000-000000000000" }), /not_found/);
  await purge(m.id);
});

test("memo_trash_many and memo_empty_trash", async () => {
  const a = await mkMemo("[TEST] t1"); const b = await mkMemo("[TEST] t2");
  assert.equal(await rpc("memo_trash_many", { ...T, p_ids: [a.id, b.id] }), 2);
  assert.ok((await memoById(a.id)).deleted_at);
  assert.ok(await rpc("memo_empty_trash", T) >= 2);
  const list = await rpc("memo_list", T);
  assert.ok(!list.some((m) => m.deleted_at));
});

test("memo_discard_empty only deletes empty memos", async () => {
  const e = await rpc("memo_create", { ...T, p_folder_id: null });
  assert.equal(await rpc("memo_discard_empty", { ...T, p_id: e.id }), true);
  assert.equal(await memoById(e.id), undefined);
  const full = await mkMemo("[TEST] full", "x");
  assert.equal(await rpc("memo_discard_empty", { ...T, p_id: full.id }), false);
  assert.ok(await memoById(full.id));
  const ws = await rpc("memo_create", { ...T, p_folder_id: null });
  await rpc("memo_save", { ...T, p_id: ws.id, p_title: " ", p_content: "\n" });
  assert.equal(await rpc("memo_discard_empty", { ...T, p_id: ws.id }), true);
});

test("memo_cleanup_empty spares fresh empty memos", async () => {
  const e = await rpc("memo_create", { ...T, p_folder_id: null });
  await rpc("memo_cleanup_empty", T);
  assert.ok(await memoById(e.id));
  await rpc("memo_discard_empty", { ...T, p_id: e.id });
});
