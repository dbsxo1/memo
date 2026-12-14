# 메모 사이트 리디자인 + 기능 추가 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Toast UI WYSIWYG 편집기, "깔끔한 작업 도구" 디자인, 핀·태그·휴지통·단축키·내보내기를 갖춘 메모 사이트로 바꾼다.

**Architecture:** 빌드 없는 정적 사이트(GitHub Pages). `index.html`(화면·이벤트)과 `memo-lib.js`(순수 함수, ES module)로 나눈다. 서버는 기존 Supabase security-definer RPC에 열 2개와 RPC 3개를 더한다.

**Tech Stack:** 순수 HTML/CSS/JS, Toast UI Editor 3.2.3 (uicdn.toast.com), Supabase Postgres RPC, 테스트는 `node:test` + Playwright(사전 설치됨).

**Spec:** `docs/superpowers/specs/2026-12-14-memo-redesign-design.md`

## Global Constraints

- 작업 디렉터리 `/home/user/memo`, 브랜치 `claude/memo-redesign`. `main`에 올리면 곧바로 배포된다(사용자 승인됨).
- Supabase project id `njijkdnpnowcgjbnvdmy`. `memo` 접두어가 아닌 테이블·함수는 건드리지 않는다.
- 새 테이블은 RLS 켜고 `anon`, `authenticated` 권한을 회수한다. 새 함수는 `security definer`, `set search_path = ''`, 첫 줄 `perform public.memo_require(p_token)`, `grant execute ... to anon`.
- 코드와 커밋에 비밀번호를 넣지 않는다. 테스트는 SQL로 만든 임시 토큰(`memo_sessions`에 insert, 1시간 만료)을 쓰고, 끝나면 그 토큰과 `[TEST]` 제목의 메모를 지운다.
- 편집기 파일: `https://uicdn.toast.com/editor/3.2.3/toastui-editor-all.min.js`, `.../toastui-editor.min.css`, `.../theme/toastui-editor-dark.min.css`, `.../i18n/ko-kr.min.js`. 비밀번호 화면이 뜨는 동안 미리 불러온다.
- 본문은 마크다운 텍스트로 `memos.content`에 저장한다. 열기만 한 메모는 다시 저장하지 않는다.
- 토큰은 sessionStorage에 둔다(탭을 닫으면 잠김). 자동 저장 0.8초 디바운스. UI 문구는 한국어.
- 휴지통 보관 30일.

## Review Focus

1. 예전 서식 없는 메모(줄바꿈 여러 개, `*`, `1.`, `#` 포함)를 열었다 닫음 → DB 내용이 한 글자도 바뀌지 않아야 한다. (Task 4 테스트)
2. 편집기 CDN이 막힘 → 일반 글상자로 열리고 저장된다. (Task 4 테스트)
3. 한 메모를 쓰다가 0.8초 안에 다른 메모를 누름 → 쓰던 내용은 원래 메모에 저장되고 새 메모로 섞이지 않는다. (Task 4 테스트)
4. 토큰이 만료된 상태에서 저장 → 잠금 화면과 "다시 로그인해 주세요."가 나온다. 입력 중인 내용은 경고 없이 날아가지 않는다(저장 실패 표시 후 잠금). (Task 4 테스트)
5. 휴지통에 있는 메모는 검색·태그·내보내기·고정 목록에 나오지 않는다. (Task 3, 5 테스트)

---

### Task 1: 한글 입력 시험 페이지 (사용자 확인 관문)

**Files:**
- Create: `ime-test.html`

**Interfaces:** 없음 (독립 페이지, 나중에 삭제)

- [ ] **Step 1:** `ime-test.html` 작성. Toast UI를 WYSIWYG 모드, `language: 'ko-KR'`, `hideModeSwitch: true`로 띄운다. 초기 내용에는 줄바꿈이 있는 평문, `#공부` 태그, `- [ ] 할 일`, `- [x] 한 일`을 넣는다. 아래에 `getMarkdown()` 결과를 실시간으로 보여 주고, 맨 위에 "한글로 자유롭게 쳐 보세요" 안내를 둔다.
- [ ] **Step 2:** Playwright로 로드해 확인한다. `setMarkdown('첫 줄\n둘째 줄')`이 두 줄로 보이는지 기록(Task 3 plainToMarkdown 결정). 콘솔 오류 0개, `.toastui-editor-ww-container` 보임. `insertText('안녕하세요 #태그')` 뒤 마크다운에 `#태그`가 `\#`로 바뀌지 않는지 확인하고, 바뀌면 기록해 둔다(Task 3 extractTags가 `\#`도 처리하게).
- [ ] **Step 3:** `main`에 이 파일만 커밋·푸시하고, `https://dbsxo1.github.io/memo/ime-test.html`이 200인지 확인한다.
- [ ] **Step 4:** 사용자에게 링크를 주고 한글 입력이 괜찮은지 묻는다. **답이 올 때까지 Task 4 이후는 시작하지 않는다**(Task 2·3은 진행해도 된다). 깨진다고 하면 편집기를 바꾸기 전에 사용자에게 묻는다.

### Task 2: 백업 + 서버 변경

**Files:**
- Create: `supabase/migrations/20261214_memo_v2.sql` (적용한 SQL 기록용)
- Create: `tests/db.test.sql.md` (실행한 검증 쿼리와 결과 메모)

**Interfaces:**
- Produces (RPC, 모두 `p_token text` 먼저):
  - `memo_list(p_token) -> json` 배열, 각 원소에 `id, title, content, created_at, updated_at, pinned, deleted_at`. 호출 시 `deleted_at < now() - interval '30 days'`인 행을 먼저 삭제.
  - `memo_save(p_token, p_id uuid, p_title text, p_content text) -> json` (변경 없음)
  - `memo_set_pinned(p_token, p_id uuid, p_pinned boolean) -> json` (행 반환, updated_at 안 바꿈)
  - `memo_trash(p_token, p_id uuid) -> json` (`deleted_at = now()`, `pinned = false`)
  - `memo_restore(p_token, p_id uuid) -> json` (`deleted_at = null`)
  - `memo_delete(p_token, p_id uuid) -> void`: `deleted_at is not null`인 행만 삭제. 아니면 `raise exception 'not_in_trash'`.
  - 없는 id면 모두 `raise exception 'not_found'`.

- [ ] **Step 1:** 백업: `create table public.memo_backup_20261214 as select * from public.memos;` + RLS enable + `revoke all ... from anon, authenticated`. 행 수가 `memos`와 같은지 확인.
- [ ] **Step 2:** 검증 쿼리 먼저 작성(실패 확인): 임시 토큰으로 `memo_set_pinned` 호출 → "function does not exist".
- [ ] **Step 3:** `apply_migration` 이름 `memo_v2_pin_trash`로 열 추가 + 함수 생성/교체 + 권한. 같은 SQL을 Step 1의 파일에 저장.
- [ ] **Step 4:** 검증(임시 토큰): `[TEST]` 메모 생성 → pin true → trash(pinned false 확인) → 휴지통이 아닌 메모에 delete 시 `not_in_trash` → restore → trash → delete 성공. `deleted_at`을 31일 전으로 바꾼 `[TEST]` 행이 `memo_list` 뒤 사라짐. 잘못된 토큰이면 `unauthorized`. anon이 `memo_backup_20261214`를 REST로 읽으면 거부.
- [ ] **Step 5:** `get_advisors`(security)에서 새 경고가 없는지 확인. 정리 후 커밋.

### Task 3: 순수 함수 `memo-lib.js`

**Files:**
- Create: `memo-lib.js` (ES module)
- Test: `tests/lib.test.mjs` (`node --test tests/`)

**Interfaces:**
- Produces:
  - `extractTags(markdown: string) -> string[]`: `#` 뒤 한글/영문/숫자/`_`/`-`로 된 단어. 중복 제거, 처음 나온 순서. 줄 맨 앞 `# `·`## `(제목), 코드 블록(```` ``` ````)·인라인 코드 안, URL 안(`http…#a`)은 제외. `\#태그`도 `태그`로 인식.
  - `plainToMarkdown(text: string) -> string`: 편집기에 넣기 직전에만 쓰고, 결과는 그 자체로는 저장하지 않는다(사용자가 고친 뒤에야 저장). Task 1 Step 2에서 `setMarkdown('첫 줄\n둘째 줄')`이 두 줄로 보이면 항등 함수. 한 줄로 합쳐지면: 코드 블록 밖에서, 앞뒤 줄이 모두 비어 있지 않은 단일 `\n`을 `<br>\n`으로 바꾼다.
  - `filterMemos(memos, {view: 'all'|'pinned'|'trash'|{tag: string}, query: string}) -> memo[]`: trash 뷰가 아니면 `deleted_at` 있는 것 제외. 검색은 제목+본문, 대소문자 무시. 정렬: (trash 아닐 때) pinned 먼저, 그다음 `updated_at` 내림차순.
  - `tagCounts(memos) -> Array<[tag, count]>`: 휴지통 제외, 개수 내림차순 후 이름순.
  - `buildExport(memos, now: Date) -> string`: 휴지통 제외, 각 메모 `# 제목(없으면 '제목 없음')\n\n_수정: YYYY-MM-DD HH:mm_\n\n본문\n\n---\n\n`, 맨 위에 `내보낸 날짜: YYYY-MM-DD`.
  - `exportFileName(now: Date) -> string`: `memo-YYYYMMDD.md`.

- [ ] **Step 1:** 테스트 작성. 핵심 단언:
  - `extractTags('#공부 오늘\n# 제목\n`#x` http://a.com/#b #할_일 #공부') → ['공부','할_일']`
  - `extractTags('\\#태그') → ['태그']`
  - `filterMemos([...], {view:'all', query:''})`에 휴지통 메모 없음, pinned 먼저
  - `filterMemos(..., {view:{tag:'공부'}})`는 그 태그 있는 것만
  - `tagCounts`가 휴지통 제외
  - `buildExport`에 휴지통 메모 제목 없음, `exportFileName(new Date('2026-12-14T09:00:00'))==='memo-20261214.md'`
- [ ] **Step 2:** `node --test tests/` → 실패(모듈 없음).
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** `node --test tests/` → 전부 통과.
- [ ] **Step 5:** 커밋.

### Task 4: 새 화면 + 편집기 + 저장 (`index.html` 전면 교체)

**Files:**
- Modify: `index.html`
- Create: `tests/e2e.mjs` (Playwright, `python3 -m http.server`로 로컬 제공, 실제 Supabase + 임시 토큰을 sessionStorage `memo_token`에 주입)

**Interfaces:**
- Consumes: Task 2 RPC 전부, Task 3 함수 전부.
- Produces: DOM id(테스트용) `#lock`, `#pw`, `#app`, `#search`, `#new`, `#nav`(사이드바 보기 목록, 각 항목 `data-view`), `#list`, `#editor`(편집기 마운트), `#fallback`(textarea), `#title`, `#status`, `#pin`, `#more`(⋯ 메뉴: 삭제, 휴지통에선 되살리기/영구 삭제), `#export`, `#logout`, `#notice`(편집기 실패 안내).

- [ ] **Step 1:** e2e 테스트 작성(실패 확인용):
  1. 잠금 화면에서 편집기 스크립트 요청이 시작됨(네트워크 요청 감지).
  2. 토큰 주입 후 열림 → 새 메모 → 제목·본문 입력 → 1.5초 뒤 DB(`memo_list`)에 저장됨, 본문에 `- [ ]` 체크리스트가 마크다운으로 저장됨.
  3. **Review 1**: SQL로 평문 `[TEST] 옛 메모`(내용 `"첫 줄\n둘째 줄\n\n* 별 1. 번호 #태그"`) 넣고 → 열고 → 다른 메모 클릭 → 2초 뒤 DB `content`와 `updated_at`이 그대로.
  4. **Review 2**: `page.route('**/uicdn.toast.com/**', r => r.abort())` → `#fallback` 보임, `#notice` 보임, 입력하면 저장됨.
  5. **Review 3**: 메모 A에 입력 후 300ms 안에 메모 B 클릭 → A에 그 내용, B는 그대로.
  6. **Review 4**: SQL로 토큰 삭제 → 입력 → 잠금 화면 + "다시 로그인해 주세요."
  7. 다크 모드(`colorScheme: 'dark'`)에서 편집기에 dark 테마 클래스 적용.
- [ ] **Step 2:** `node tests/e2e.mjs` → 실패.
- [ ] **Step 3:** `index.html` 작성. 디자인: 흰/회색 바탕, 포인트 색 하나, 시스템 폰트(Pretendard 우선), 촘촘한 사이드바(240px) + 목록 칸 + 편집 영역, 다크 모드는 `prefers-color-scheme`. 편집기: WYSIWYG 전용, 툴바는 제목/굵게/기울임/목록/체크리스트/링크/코드 정도. 저장은 사용자의 실제 입력(`change` 이벤트 중 로드 직후 것은 무시)에서만 dirty 처리. 모바일(≤720px)은 지금처럼 목록/편집 전환.
- [ ] **Step 4:** `node tests/e2e.mjs` → 통과. 데스크톱·다크·모바일 스크린샷을 찍어 직접 본다.
- [ ] **Step 5:** 커밋.

### Task 5: 핀·태그·휴지통·단축키·내보내기

**Files:**
- Modify: `index.html`
- Modify: `tests/e2e.mjs`

**Interfaces:**
- Consumes: Task 4 DOM id, Task 2 RPC, Task 3 `filterMemos`, `tagCounts`, `buildExport`, `exportFileName`.

- [ ] **Step 1:** e2e 추가:
  - `#pin` 누르면 사이드바 "고정"과 목록 맨 위에 나오고 DB `pinned=true`.
  - 본문에 `#공부` 쓰면 `#nav`에 `공부 1`이 생기고, 누르면 그 메모만 보임.
  - ⋯ → 삭제 → 목록·검색·태그·내보내기에서 사라짐, 휴지통 보기에 있음 → 되살리기 → 돌아옴 → 다시 삭제 → 영구 삭제(확인창) → DB에서 사라짐. (**Review 5**)
  - `Control+k` → `#search` 포커스. `Control+Alt+n` → 새 메모 생성. `Control+s` → 즉시 저장.
  - `#export` → 다운로드 파일 이름 `memo-YYYYMMDD.md`, 내용에 `[TEST]` 메모 제목 있음, 휴지통 메모 없음.
- [ ] **Step 2:** 실행 → 실패.
- [ ] **Step 3:** 구현. Ctrl+N은 Chrome에서 `preventDefault`로 막히는지 실제로 확인하고, 막히면 Ctrl+N도 함께 단다(새 메모 버튼 툴팁에 실제 단축키 표시).
- [ ] **Step 4:** 실행 → 통과. 커밋.

### Task 6: 배포 + 정리

- [ ] **Step 1:** `[TEST]` 메모와 임시 토큰을 SQL로 삭제. `ime-test.html` 삭제. 커밋.
- [ ] **Step 2:** `main`에 병합(fast-forward) 후 푸시.
- [ ] **Step 3:** `https://dbsxo1.github.io/memo/`가 새 버전인지 확인한다(HTML에 `memo-lib.js` 포함, Playwright로 잠금 화면, 콘솔 오류 0). 반영까지 몇 분 걸릴 수 있다.
- [ ] **Step 4:** 사용자에게 실제 로그인 후 기존 메모가 잘 보이는지 확인을 부탁한다. 백업 테이블은 사용자가 괜찮다고 하면 나중에 지운다.
