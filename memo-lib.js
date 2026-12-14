// 메모 앱의 순수 함수들 (브라우저와 node 테스트에서 같이 씀)

const TAG_RE = /(^|[^\p{L}\p{N}_\/#\\])\\?#([\p{L}\p{N}_-]+)/gu;

// 본문에서 #태그를 뽑는다. 제목 줄, 코드 블록, 인라인 코드, URL 안은 제외.
export function extractTags(markdown) {
  const tags = [];
  let inFence = false;
  for (const raw of String(markdown || "").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const line = raw
      .replace(/^\s{0,3}#{1,6}\s.*$/, "")   // 제목 줄
      .replace(/`[^`]*`/g, " ")              // 인라인 코드
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " "); // URL
    for (const mt of line.matchAll(TAG_RE)) {
      if (!tags.includes(mt[2])) tags.push(mt[2]);
    }
  }
  return tags;
}

// 편집기는 한 줄 바꿈을 그대로 보여 주므로 변환하지 않는다 (ime-test에서 확인).
export function plainToMarkdown(text) {
  return text;
}

const time = (s) => new Date(s).getTime();

// view: 'all' | 'pinned' | 'trash' | { tag }
export function filterMemos(memos, { view = "all", query = "" } = {}) {
  const q = query.trim().toLowerCase();
  const trash = view === "trash";
  let out = memos.filter((m) => (trash ? !!m.deleted_at : !m.deleted_at));
  if (view === "pinned") out = out.filter((m) => m.pinned);
  if (view && typeof view === "object" && view.tag) out = out.filter((m) => extractTags(m.content).includes(view.tag));
  if (q) out = out.filter((m) => ((m.title || "") + "\n" + (m.content || "")).toLowerCase().includes(q));
  return out.sort(trash
    ? (a, b) => time(b.deleted_at) - time(a.deleted_at)
    : (a, b) => (b.pinned - a.pinned) || (time(b.updated_at) - time(a.updated_at)));
}

export function tagCounts(memos) {
  const counts = new Map();
  for (const m of memos) {
    if (m.deleted_at) continue;
    for (const t of extractTags(m.content)) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return [...counts].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], "ko"));
}

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d, sep = "-") => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join(sep);

export function buildExport(memos, now) {
  let out = `내보낸 날짜: ${ymd(now)}\n\n`;
  for (const m of filterMemos(memos, { view: "all" })) {
    const d = new Date(m.updated_at);
    out += `# ${m.title || "제목 없음"}\n\n_수정: ${ymd(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}_\n\n${m.content || ""}\n\n---\n\n`;
  }
  return out;
}

export function exportFileName(now) {
  return `memo-${ymd(now, "")}.md`;
}
