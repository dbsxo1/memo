import { test } from "node:test";
import assert from "node:assert/strict";
import { extractTags, plainToMarkdown, filterMemos, tagCounts, buildExport, exportFileName,
  buildTree, folderPath, descendantIds, canMoveFolder, deleteImpact, isEmptyMemo, matchBlockRule } from "../memo-lib.js";

const m = (id, o = {}) => ({ id, title: "t" + id, content: "", pinned: false, deleted_at: null,
  updated_at: "2026-12-01T00:00:00Z", created_at: "2026-12-01T00:00:00Z", ...o });

test("extractTags skips headings, code, URLs and dedupes", () => {
  const md = "#공부 오늘\n# 제목\n`#x` http://a.com/#b #할_일 #공부";
  assert.deepEqual(extractTags(md), ["공부", "할_일"]);
});

test("extractTags reads escaped \\#tag", () => {
  assert.deepEqual(extractTags("\\#태그"), ["태그"]);
});

test("extractTags ignores fenced code blocks", () => {
  assert.deepEqual(extractTags("```\n#notag\n```\n#yes"), ["yes"]);
});

test("extractTags ignores ## headings and bare #", () => {
  assert.deepEqual(extractTags("## 소제목\n# \n값 # 뒤 #ok-1"), ["ok-1"]);
});

test("plainToMarkdown is identity", () => {
  const s = "첫 줄\n둘째 줄\n\n* 별 1. 번호 #태그";
  assert.equal(plainToMarkdown(s), s);
});

test("filterMemos all view hides trash and puts pinned first", () => {
  const list = [
    m("a", { updated_at: "2026-12-03T00:00:00Z" }),
    m("b", { pinned: true, updated_at: "2026-12-01T00:00:00Z" }),
    m("c", { deleted_at: "2026-12-02T00:00:00Z" }),
    m("d", { updated_at: "2026-12-04T00:00:00Z" }),
  ];
  assert.deepEqual(filterMemos(list, { view: "all", query: "" }).map(x => x.id), ["b", "d", "a"]);
});

test("filterMemos pinned view shows only pinned, not trashed", () => {
  const list = [m("a", { pinned: true }), m("b"), m("c", { pinned: true, deleted_at: "2026-12-02T00:00:00Z" })];
  assert.deepEqual(filterMemos(list, { view: "pinned", query: "" }).map(x => x.id), ["a"]);
});

test("filterMemos trash view shows only trashed, newest first", () => {
  const list = [m("a"), m("b", { deleted_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" }),
    m("c", { deleted_at: "2026-12-03T00:00:00Z", updated_at: "2026-12-05T00:00:00Z" })];
  assert.deepEqual(filterMemos(list, { view: "trash", query: "" }).map(x => x.id), ["c", "b"]);
});

test("filterMemos tag view and case-insensitive query", () => {
  const list = [m("a", { content: "#공부 React" }), m("b", { content: "#할일" }),
    m("c", { content: "#공부", deleted_at: "2026-12-02T00:00:00Z" }), m("d", { title: "REACT 노트" })];
  assert.deepEqual(filterMemos(list, { view: { tag: "공부" }, query: "" }).map(x => x.id), ["a"]);
  assert.deepEqual(filterMemos(list, { view: "all", query: "react" }).map(x => x.id).sort(), ["a", "d"]);
});

test("tagCounts excludes trash, sorts by count then name", () => {
  const list = [m("a", { content: "#b #a" }), m("b", { content: "#b" }), m("c", { content: "#z #z" }),
    m("d", { content: "#b", deleted_at: "2026-12-02T00:00:00Z" })];
  assert.deepEqual(tagCounts(list), [["b", 2], ["a", 1], ["z", 1]]);
});

test("buildExport excludes trash and formats entries", () => {
  const list = [m("a", { title: "[TEST] 보임", content: "본문", updated_at: "2026-12-10T05:07:00" }),
    m("b", { title: "", content: "x" }),
    m("c", { title: "휴지통 메모", deleted_at: "2026-12-02T00:00:00Z" })];
  const out = buildExport(list, new Date("2026-12-14T09:00:00"));
  assert.ok(out.startsWith("내보낸 날짜: 2026-12-14\n"));
  assert.ok(out.includes("# [TEST] 보임\n\n_수정: 2026-12-10 05:07_\n\n본문\n\n---\n\n"));
  assert.ok(out.includes("# 제목 없음\n"));
  assert.ok(!out.includes("휴지통 메모"));
});

test("exportFileName uses local date", () => {
  assert.equal(exportFileName(new Date("2026-12-14T09:00:00")), "memo-20261214.md");
});

/* ---------- v3 ---------- */
const F = (id, parent_id, name) => ({ id, parent_id, name, created_at: "2026-12-01T00:00:00Z" });
// a(가) > b(나) > c(다) ; d(라) ; e(마, 부모 없음 = 고아)
const folders = [F("b", "a", "나"), F("a", null, "가"), F("c", "b", "다"), F("d", null, "라"), F("e", "zz", "마"), F("b2", "a", "가나")];

test("buildTree nests, sorts by name and sets depth", () => {
  const t = buildTree(folders);
  assert.deepEqual(t.map((n) => n.folder.id), ["a", "d", "e"]);
  assert.deepEqual(t[0].children.map((n) => n.folder.id), ["b2", "b"]);
  assert.equal(t[0].children[1].children[0].folder.id, "c");
  assert.equal(t[0].children[1].children[0].depth, 3);
  assert.equal(t[0].depth, 1);
});

test("folderPath returns names from the root", () => {
  assert.deepEqual(folderPath(folders, "c"), ["가", "나", "다"]);
  assert.deepEqual(folderPath(folders, null), []);
  assert.deepEqual(folderPath(folders, "nope"), []);
});

test("descendantIds includes itself and all children", () => {
  assert.deepEqual([...descendantIds(folders, "a")].sort(), ["a", "b", "b2", "c"]);
});

test("canMoveFolder refuses cycles and depth over 5", () => {
  assert.equal(canMoveFolder(folders, "a", "c"), false);
  assert.equal(canMoveFolder(folders, "a", "a"), false);
  assert.equal(canMoveFolder(folders, "d", "c"), true); // 깊이 4
  const chain = [F("1", null, "1"), F("2", "1", "2"), F("3", "2", "3"), F("4", "3", "4")];
  const all = [...chain, F("s", null, "s"), F("t", "s", "t")];
  assert.equal(canMoveFolder(all, "s", "4"), false); // 4 + 2 = 6
  assert.equal(canMoveFolder(all, "s", "3"), true);  // 3 + 2 = 5
  assert.equal(canMoveFolder(all, "s", null), true);
});

test("deleteImpact counts subfolders and live memos in the subtree", () => {
  const ms = [m("1", { folder_id: "a" }), m("2", { folder_id: "c" }), m("3", { folder_id: "c", deleted_at: "2026-12-02T00:00:00Z" }), m("4", { folder_id: "d" })];
  assert.deepEqual(deleteImpact(folders, ms, "a"), { folders: 3, memos: 2 });
  assert.deepEqual(deleteImpact(folders, ms, "d"), { folders: 0, memos: 1 });
});

test("filterMemos folder views", () => {
  const ms = [m("1", { folder_id: "a" }), m("2", { folder_id: "b" }), m("3", { folder_id: null }), m("4", { folder_id: "a", deleted_at: "2026-12-02T00:00:00Z" })];
  assert.deepEqual(filterMemos(ms, { view: { folder: "a" } }).map((x) => x.id), ["1"]);
  assert.deepEqual(filterMemos(ms, { view: { folder: null } }).map((x) => x.id), ["3"]);
});

test("isEmptyMemo treats whitespace as empty", () => {
  assert.equal(isEmptyMemo({ title: " ", content: "\n\t" }), true);
  assert.equal(isEmptyMemo({ title: "", content: "* [ ] " }), false);
  assert.equal(isEmptyMemo({ title: "a", content: "" }), false);
});

test("matchBlockRule matches whole paragraph markers", () => {
  assert.deepEqual(matchBlockRule("[]", " "), { type: "task", checked: false });
  assert.deepEqual(matchBlockRule("[ ]", " "), { type: "task", checked: false });
  assert.deepEqual(matchBlockRule("[x]", " "), { type: "task", checked: true });
  assert.deepEqual(matchBlockRule("-", " "), { type: "bullet" });
  assert.deepEqual(matchBlockRule("+", " "), { type: "bullet" });
  assert.deepEqual(matchBlockRule("12.", " "), { type: "ordered" });
  assert.deepEqual(matchBlockRule("##", " "), { type: "heading", level: 2 });
  assert.deepEqual(matchBlockRule(">", " "), { type: "quote" });
  assert.deepEqual(matchBlockRule("```", "Enter"), { type: "codeblock" });
  assert.deepEqual(matchBlockRule("---", "Enter"), { type: "hr" });
  assert.equal(matchBlockRule("- 항목", " "), null);
  assert.equal(matchBlockRule("####", " "), null);
  assert.equal(matchBlockRule("---", " "), null);
  assert.equal(matchBlockRule("[]", "Enter"), null);
  assert.equal(matchBlockRule("가 -", " "), null);
});
