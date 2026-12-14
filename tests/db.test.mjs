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
