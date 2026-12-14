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
  if (view && typeof view === "object" && "folder" in view) out = out.filter((m) => (m.folder_id || null) === view.folder);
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

/* ---------- 폴더 ---------- */
export const MAX_FOLDER_DEPTH = 5;

const byId = (folders) => new Map(folders.map((f) => [f.id, f]));

// 부모가 없는(고아) 폴더는 루트로 올린다. 이름순.
export function buildTree(folders) {
  const ids = byId(folders);
  const kids = new Map();
  for (const f of folders) {
    const p = f.parent_id && ids.has(f.parent_id) ? f.parent_id : null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(f);
  }
  const make = (parent, depth) => (kids.get(parent) || [])
    .sort((a, b) => a.name.localeCompare(b.name, "ko") || String(a.created_at).localeCompare(String(b.created_at)))
    .map((folder) => ({ folder, depth, children: make(folder.id, depth + 1) }));
  return make(null, 1);
}

export function folderPath(folders, id) {
  const ids = byId(folders);
  const out = [];
  const seen = new Set();
  let f = id ? ids.get(id) : null;
  while (f && !seen.has(f.id)) { seen.add(f.id); out.unshift(f.name); f = f.parent_id ? ids.get(f.parent_id) : null; }
  return out;
}

export function descendantIds(folders, id) {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parent_id && out.has(f.parent_id) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

function depthOf(folders, id) {
  return id ? folderPath(folders, id).length : 0;
}

function heightOf(folders, id) {
  const kids = folders.filter((f) => f.parent_id === id);
  return 1 + (kids.length ? Math.max(...kids.map((k) => heightOf(folders, k.id))) : 0);
}

export function canMoveFolder(folders, id, newParentId) {
  if (newParentId && descendantIds(folders, id).has(newParentId)) return false;
  return depthOf(folders, newParentId) + heightOf(folders, id) <= MAX_FOLDER_DEPTH;
}

export function deleteImpact(folders, memos, id) {
  const ids = descendantIds(folders, id);
  return {
    folders: ids.size - 1,
    memos: memos.filter((m) => !m.deleted_at && m.folder_id && ids.has(m.folder_id)).length,
  };
}

/* ---------- 빈 메모 ---------- */
export function isEmptyMemo(m) {
  return !String(m.title || "").trim() && !String(m.content || "").trim();
}

/* ---------- 입력 자동 변환 ---------- */
// 문단 전체가 규칙 기호와 같을 때만 변환 규칙을 돌려준다
export function matchBlockRule(text, key) {
  if (key === " ") {
    if (text === "[]" || text === "[ ]") return { type: "task", checked: false };
    if (text === "[x]" || text === "[X]") return { type: "task", checked: true };
    if (text === "-" || text === "*" || text === "+") return { type: "bullet" };
    if (/^\d+\.$/.test(text)) return { type: "ordered" };
    if (/^#{1,3}$/.test(text)) return { type: "heading", level: text.length };
    if (text === ">") return { type: "quote" };
  } else if (key === "Enter") {
    if (text === "```") return { type: "codeblock" };
    if (text === "---") return { type: "hr" };
  }
  return null;
}
