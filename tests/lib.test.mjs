import { test } from "node:test";
import assert from "node:assert/strict";
import { extractTags, plainToMarkdown, filterMemos, tagCounts, buildExport, exportFileName } from "../memo-lib.js";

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
