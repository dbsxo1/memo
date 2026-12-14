# 폴더 · 우클릭 · 빈 메모 정리 · 입력 자동 변환 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 중첩 폴더, 메모 우클릭 메뉴·여러 개 선택, 빈 메모 자동 정리, 마크다운 입력 자동 변환을 메모 사이트에 더한다.

**Architecture:** 기존 구조 유지: `index.html`(화면) + `memo-lib.js`(순수 함수) + Supabase security-definer RPC. 폴더는 `memo_folders(parent_id)` 인접 리스트. 입력 자동 변환은 Toast UI WYSIWYG 위의 keydown 처리.

**Tech Stack:** 순수 HTML/CSS/JS, Toast UI Editor 3.2.3 (vendor/), Supabase Postgres, `node:test` + Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-folders-and-quick-actions-design.md`

## Global Constraints

- 브랜치 `claude/memo-redesign`, 작업 디렉터리 `/home/user/memo`. `main`에 fast-forward 하면 바로 배포된다(사용자 승인됨).
- Supabase `njijkdnpnowcgjbnvdmy`. `memo` 접두어 아닌 것은 건드리지 않는다. 새 함수: `security definer`, `set search_path = ''`, 첫 줄 `perform public.memo_require(p_token)`, `revoke all ... from public; grant execute ... to anon, authenticated`. 새 테이블: RLS on + anon/authenticated 권한 회수.
- 작업 전 백업 `memo_backup_20261214b`.
- 폴더 깊이 최대 5. 폴더 이름 1~50자(앞뒤 공백 제거).
- 폴더 삭제 = 그 폴더 + 모든 하위 폴더 삭제, 안의 메모(하위 포함) 전부 휴지통. 확인창 문구: `폴더 'X'를 삭제할까요? 하위 폴더 N개도 함께 삭제되고, 안에 있는 메모 M개는 휴지통으로 갑니다.` (N=0이면 "하위 폴더 …" 문장 생략, M=0이면 메모 문장 생략)
- 빈 메모 = 제목·내용이 공백뿐. 떠날 때 영구 삭제. 로그인 때는 만든 지 10분 넘은 빈 메모만(휴지통 포함).
- 테스트는 실제 Supabase + SQL 임시 토큰(`test_` 접두어). 테스트가 `memo_logout`을 실제로 부르지 않게 한다. 끝나면 `[TEST]` 데이터·`test_` 토큰 삭제.
- UI 문구 한국어. 휴대폰(≤720px)에서는 폴더 관리·우클릭·여러 개 선택·끌어서 놓기 없음.

## Review Focus

1. 열려 있는(수정 중인) 메모가 든 폴더를 삭제 → 쓰던 내용이 먼저 저장된 뒤 휴지통으로 가고, 편집 화면은 닫힌다. 휴지통 메모에 저장을 시도하지 않는다. (Task 3 테스트)
2. 새 메모를 만들고 0.8초 안에 글자를 친 뒤 바로 다른 메모를 누름 → 내용이 저장되고 지워지지 않는다. (Task 5 테스트)
3. 한글 조합 중이거나 줄 중간에서 `- `·`# `를 침 → 변환되지 않는다. (Task 6 테스트)
4. 폴더를 자기 하위 폴더로 끌어다 놓음 → 거부되고 트리는 그대로. 6단계가 되는 이동도 거부. (Task 2·3 테스트)
5. 수정 중인 메모가 포함된 여러 개 선택을 폴더로 이동/휴지통 → 수정 내용이 먼저 저장된다. (Task 4 테스트)

---

### Task 1: 서버 — 폴더 테이블과 RPC

**Files:**
- Create: `supabase/migrations/20261214_memo_v3_folders.sql`
- Modify: `tests/db.test.mjs`

**Interfaces — Produces (RPC):**
- `memo_folder_list(p_token) -> json` 배열 `{id, parent_id, name, created_at}`
- `memo_folder_save(p_token, p_id uuid, p_parent_id uuid, p_name text) -> json` 폴더 행. 오류: `bad_name`, `cycle`, `too_deep`, `not_found`(p_id 또는 p_parent_id 없음)
- `memo_folder_delete(p_token, p_id uuid) -> json` `{folders: int, memos: int}` (지운 폴더 수, 휴지통으로 간 메모 수). 휴지통행 메모는 `deleted_at=now(), pinned=false`; 이미 휴지통인 메모는 `deleted_at` 유지.
- `memo_create(p_token, p_folder_id uuid) -> json` 새 빈 메모 행
- `memo_move(p_token, p_ids uuid[], p_folder_id uuid) -> int` 옮긴 수. `updated_at` 안 바꿈. 없는 폴더면 `not_found`.
- `memo_trash_many(p_token, p_ids uuid[]) -> int`, `memo_empty_trash(p_token) -> int`
- `memo_discard_empty(p_token, p_id uuid) -> boolean` (빈 메모만 영구 삭제)
- `memo_cleanup_empty(p_token) -> int` (만든 지 10분 넘은 빈 메모 영구 삭제)
- `memos.folder_id`는 `memo_list` 결과에 자동 포함(`json_agg(m)`).
- 깊이 계산: 루트 폴더 깊이 1. `옮길 폴더의 하위 높이 + 새 부모 깊이 ≤ 5`.

- [ ] **Step 1:** 백업 `create table public.memo_backup_20261214b as select * from public.memos;` + RLS + revoke. 행 수 확인.
- [ ] **Step 2:** `tests/db.test.mjs`에 테스트 추가(이 시점에 실패):
  - `folder create/rename/nest`: 루트 A 생성 → 이름 바꾸기 → A 아래 B 생성, `B.parent_id===A.id`; 이름 `"  "` → `bad_name`
  - `folder cycle refused`: A를 B 아래로 → `cycle`; A를 A 아래로 → `cycle`
  - `folder depth limit`: 5단계 체인 생성 성공, 6단계째 생성 `too_deep`; 높이 2 서브트리를 깊이 4 폴더 아래로 이동 → `too_deep`
  - `folder delete trashes memos recursively`: A>B, 메모 m1(A), m2(B), m3(분류 안 됨) → delete A → `{folders:2, memos:2}`, m1·m2 `deleted_at` 있음, m3 그대로, 폴더 목록에 A·B 없음, m1 restore 후 `folder_id === null`
  - `memo_create in folder`, `memo_move many keeps updated_at`, `memo_trash_many`, `memo_empty_trash` (휴지통 비운 뒤 `[TEST]` 휴지통 메모 없음)
  - `discard_empty only deletes empty`: 빈 메모 → true & 사라짐; 내용 `"x"` → false & 남음; 제목만 `" "` 내용 `"\n"` → true
  - `cleanup_empty spares fresh memos`: 방금 만든 빈 메모는 `memo_cleanup_empty` 뒤에도 남음 (10분 넘은 경우는 SQL로 `created_at` 당겨서 수동 확인, 결과를 ledger에 기록)
- [ ] **Step 3:** `MEMO_TEST_TOKEN=… node --test tests/db.test.mjs` → 새 테스트 실패 확인.
- [ ] **Step 4:** 마이그레이션 `memo_v3_folders` 적용(같은 SQL을 파일에 저장).
- [ ] **Step 5:** 다시 실행 → 전부 통과. `get_advisors(security)`에 새 종류 경고 없는지 확인. 커밋.

### Task 2: 순수 함수 — 폴더 트리·필터·빈 메모·입력 규칙

**Files:**
- Modify: `memo-lib.js`, `tests/lib.test.mjs`

**Interfaces — Produces:**
- `buildTree(folders) -> Array<{folder, children, depth}>` 이름순(`localeCompare(…, "ko")`), 루트 depth 1. 부모가 없는(고아) 폴더는 루트로.
- `folderPath(folders, id) -> string[]` 루트부터 이름들. `id` null/없음 → `[]`.
- `descendantIds(folders, id) -> Set<string>` 자기 자신 포함.
- `canMoveFolder(folders, id, newParentId) -> boolean` 순환·깊이(5) 검사. 서버 규칙과 같음.
- `deleteImpact(folders, memos, id) -> {folders, memos}` folders = 하위 폴더 수(자기 제외), memos = 서브트리 안의 휴지통 아닌 메모 수.
- `filterMemos` 확장: `view`에 `{folder: id}`(그 폴더에 바로 든 메모)와 `{folder: null}`(분류 안 됨) 추가. 기존 동작 유지.
- `isEmptyMemo(m) -> boolean` 제목·내용 `trim()`이 모두 빈 문자열.
- `matchBlockRule(text: string, key: " "|"Enter") -> null | {type, level?, checked?}`: 문단 전체 텍스트가 규칙과 정확히 같을 때만. Space: `[]`/`[ ]`→`{type:"task", checked:false}`, `[x]`/`[X]`→`{type:"task", checked:true}`, `-`/`*`/`+`→`{type:"bullet"}`, `/^\d+\.$/`→`{type:"ordered"}`, `#`/`##`/`###`→`{type:"heading", level}`, `>`→`{type:"quote"}`. Enter: ` ``` `→`{type:"codeblock"}`, `---`→`{type:"hr"}`. 그 외 null.

- [ ] **Step 1:** 테스트 추가: 각 함수 기본 동작 + `canMoveFolder`가 자기 하위로 이동·6단계 이동을 false; `deleteImpact` 휴지통 메모 제외; `filterMemos({folder:null})`; `matchBlockRule("- 항목"," ")===null`(문단 전체여야 함), `matchBlockRule("[]"," ")`, `matchBlockRule("12."," ")`, `matchBlockRule("####"," ")===null`, `matchBlockRule("---"," ")===null`.
- [ ] **Step 2:** 실행 → 실패. **Step 3:** 구현. **Step 4:** 통과. **Step 5:** 커밋.

### Task 3: 사이드바 폴더 트리 · 폴더 관리 · 끌어서 놓기

**Files:**
- Modify: `index.html`, `tests/e2e.mjs`

**Interfaces:**
- Consumes: Task 1 RPC, Task 2 `buildTree`, `folderPath`, `canMoveFolder`, `deleteImpact`, `filterMemos`.
- Produces DOM: `#nav` 안 `[data-view="folder:<id>"]`, `[data-view="folder:none"]`(분류 안 됨), `#folder-add`(폴더 ＋), 폴더 행의 `.twisty`(접기/펴기), 이름 입력 `input.folder-name-edit`, 폴더 우클릭 메뉴 `#ctx`(공용 컨텍스트 메뉴, 항목 `[data-act]`), `#path`(편집 화면 폴더 경로). JS: `window.__memo.folders()`.
- 접힘 상태 localStorage 키 `memo_collapsed` (폴더 id 배열 JSON).

- [ ] **Step 1:** e2e 추가(실패 확인):
  - `create, rename and nest folders`: `#folder-add` → 이름 `[TEST] 공부` Enter → 폴더 우클릭 → `[data-act="sub"]` → `[TEST] 리액트` Enter → 트리에 들여쓰기로 보임, DB `parent_id` 맞음; 우클릭 `rename` → 이름 바뀜
  - `new memo goes into the viewed folder`: 폴더 보기에서 `#new` → DB `folder_id === 폴더 id`; `#path` 텍스트에 폴더 이름
  - `drag memo into folder`: 목록 메모를 폴더 행으로 `dragTo` → DB `folder_id`; `folder:none`으로 끌면 null
  - `drag folder into its child is refused`: 부모를 자식으로 dragTo → DB 그대로 (Review 4)
  - `delete folder warns and trashes memos`: 폴더 우클릭 `delete` → `page.once("dialog")`에서 메시지가 `폴더 '[TEST] 공부'를 삭제할까요? 하위 폴더 1개도 함께 삭제되고, 안에 있는 메모 2개는 휴지통으로 갑니다.`와 같은지 확인 후 accept → 폴더 사라짐, 메모 휴지통
  - **Review 1**: 그 폴더 안 메모를 열어 입력 중(0.8초 전)에 폴더 삭제 → 입력 내용이 DB에 저장된 상태로 휴지통에 있음, `#doc` 숨김
  - `collapse state persists`: 접고 새로고침 → 여전히 접힘
- [ ] **Step 2:** 실행 → 실패.
- [ ] **Step 3:** 구현. 폴더 삭제·이동 전 `leave()`로 저장을 끝낸다. 공용 컨텍스트 메뉴(`openCtx(x, y, items)`)를 이 Task에서 만든다(화면 밖 넘침 보정, 바깥 클릭·Esc·스크롤로 닫힘). 휴대폰 화면에서는 폴더를 경로 이름 칩으로 펼쳐 보여 준다.
- [ ] **Step 4:** 통과 + 데스크톱/다크/모바일 스크린샷 확인. **Step 5:** 커밋.

### Task 4: 메모 우클릭 메뉴 · 여러 개 선택 · 폴더로 이동 · 휴지통 비우기

**Files:**
- Modify: `index.html`, `tests/e2e.mjs`

**Interfaces:**
- Consumes: Task 3 `openCtx`, `#ctx`; Task 1 `memo_move`, `memo_trash_many`, `memo_empty_trash`.
- Produces DOM: 목록 `li.selected`, 폴더 고르기 창 `#picker`(폴더 행 `[data-folder="<id>|none"]`), 휴지통 화면 `#empty-trash`, ⋯ 메뉴 `#move`.

- [ ] **Step 1:** e2e 추가(실패 확인):
  - `right-click a memo and trash it`: 메모 우클릭 → `#ctx [data-act="trash"]` → 목록에서 사라지고 DB `deleted_at`
  - `ctrl+click multi-select then trash all`: 3개 Ctrl+클릭 → 우클릭 메뉴 첫 줄에 `선택한 3개` → trash → 3개 모두 휴지통
  - `shift+click selects a range`
  - `move selected memos via picker`: 2개 선택 → 우클릭 `move` → `#picker [data-folder=<id>]` 클릭 → 둘 다 `folder_id`
  - `drag multiple selected memos`: 2개 선택 후 하나를 폴더로 dragTo → 둘 다 이동
  - **Review 5**: 열린 메모에 입력(0.8초 전) → 그 메모 포함 2개 선택 → trash → 입력 내용이 DB에 저장된 뒤 휴지통
  - `trash context menu restore and purge`, `empty trash button`(확인창 accept → 휴지통 비어 있음)
  - `editor more-menu move works`: `#more` → `#move` → picker → 이동
  - `right-click outside the list shows browser menu`: `#title` 위 contextmenu 이벤트가 `defaultPrevented === false`
- [ ] **Step 2:** 실패 확인. **Step 3:** 구현. **Step 4:** 통과. **Step 5:** 커밋.

### Task 5: 빈 메모 자동 정리 · 지워진 메모 저장 보호

**Files:**
- Modify: `index.html`, `tests/e2e.mjs`

**Interfaces:**
- Consumes: `memo_discard_empty`, `memo_cleanup_empty`, Task 2 `isEmptyMemo`.

- [ ] **Step 1:** e2e 추가(실패 확인):
  - `leaving an empty new memo deletes it`: `#new` → 아무것도 안 치고 다른 메모 클릭 → DB에 그 id 없음, 목록에도 없음
  - **Review 2**: `#new` → 제목 `[TEST] 빠르게` 입력 → 300ms 안에 다른 메모 클릭 → DB에 남아 있고 제목 저장됨
  - `login cleanup spares fresh empty memo`: `memo_create`로 빈 메모 → 앱 열기 → 여전히 있음
  - `saving a memo deleted elsewhere recreates it`: 메모 열고 RPC로 그 메모를 휴지통→영구 삭제 → 입력 → 상태 줄에 `이 메모는 다른 곳에서 지워졌습니다` → DB에 같은 제목·내용의 새 메모 생김
- [ ] **Step 2:** 실패. **Step 3:** 구현: `leave()`와 `lock()`에서 저장 후 `isEmptyMemo(current)`면 `memo_discard_empty`. 로그인 직후 `memo_cleanup_empty` 후 `memo_list`. **Step 4:** 통과. **Step 5:** 커밋.

### Task 6: 입력 자동 변환

**Files:**
- Modify: `index.html`, `tests/e2e.mjs`

**Interfaces:**
- Consumes: Task 2 `matchBlockRule`.
- 편집기 명령: Toast UI `editor.exec(name, payload)` — `taskList`, `bulletList`, `orderedList`, `heading` `{level}`, `blockQuote`, `codeBlock`, `hr`. 체크된 항목은 `taskList` 후 해당 항목 체크 처리.

- [ ] **Step 1:** e2e 추가(실패 확인), 모두 `keyboard.type`(실제 키 입력)으로:
  - `[] + space makes a checklist`: 빈 줄에 `[] ` + `할일` → 마크다운이 `* [ ] 할일`
  - `- + space makes a bullet`, `1. + space makes ordered`, `## + space makes h2`, `> + space makes quote`, `--- + Enter makes hr`, ` ``` + Enter makes code block`
  - **Review 3**: 줄 중간 `가 - 나` → 그대로(`가 - 나`); 이미 목록 안에서 `- ` → 중첩 변환 없음; 조합 중 keydown(`isComposing: true` 이벤트 디스패치)은 무시
  - `undo right after conversion restores the text`(Ctrl+Z → `[] `가 남음) — 구현이 어려우면 ruling으로 생략
- [ ] **Step 2:** 실패. **Step 3:** 구현: WYSIWYG 영역 keydown(capture)에서 Space/Enter이고 `!e.isComposing`이면 커서가 있는 문단의 텍스트를 읽어 `matchBlockRule` → 맞으면 `preventDefault`, 기호 텍스트 삭제 후 `editor.exec`. **Step 4:** 통과. **Step 5:** 커밋.

### Task 7: 정리 · 최종 검토 · 배포

- [ ] **Step 1:** 전체 테스트 `npm test` 통과 확인.
- [ ] **Step 2:** 최종 검토(가장 능력 있는 모델의 새 검토자) → Critical/Important 수정(각각 실패 테스트 먼저).
- [ ] **Step 3:** SQL로 빈 메모 일괄 정리(휴지통 포함, 원래 빈 메모 2개 포함), `[TEST]` 데이터와 `test_` 토큰 삭제, 결과 행 수 기록.
- [ ] **Step 4:** `main` fast-forward 후 푸시, `https://dbsxo1.github.io/memo/` 새 버전 반영(Playwright로 잠금 화면·콘솔 오류 0) 확인.
