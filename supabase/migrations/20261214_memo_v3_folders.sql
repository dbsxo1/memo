-- memo v3: 중첩 폴더 · 여러 개 처리 · 빈 메모 정리 (2026-12-14)
-- 적용 전 백업: public.memo_backup_20261214b (RLS on, anon/authenticated 권한 없음)

create table if not exists public.memo_folders (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references public.memo_folders(id),
  name text not null,
  created_at timestamptz not null default now()
);
alter table public.memo_folders enable row level security;
revoke all on public.memo_folders from anon, authenticated;

alter table public.memos
  add column if not exists folder_id uuid references public.memo_folders(id) on delete set null;

-- 폴더 깊이 (루트 = 1)
create or replace function public.memo_folder_depth(p_id uuid)
returns int language sql stable set search_path = '' as $$
  with recursive up as (
    select id, parent_id, 1 as d from public.memo_folders where id = p_id
    union all
    select f.id, f.parent_id, up.d + 1 from public.memo_folders f join up on f.id = up.parent_id where up.d < 100
  ) select coalesce(max(d), 0) from up
$$;

-- 폴더와 모든 하위 폴더 id
create or replace function public.memo_folder_subtree(p_id uuid)
returns table (id uuid, lvl int) language sql stable set search_path = '' as $$
  with recursive down as (
    select f.id, 1 as lvl from public.memo_folders f where f.id = p_id
    union all
    select f.id, down.lvl + 1 from public.memo_folders f join down on f.parent_id = down.id where down.lvl < 100
  ) select id, lvl from down
$$;

revoke all on function public.memo_folder_depth(uuid) from public, anon, authenticated;
revoke all on function public.memo_folder_subtree(uuid) from public, anon, authenticated;

create or replace function public.memo_folder_list(p_token text)
returns json language plpgsql security definer set search_path = '' as $$
begin
  perform public.memo_require(p_token);
  return coalesce((select json_agg(f order by f.name, f.created_at) from public.memo_folders f), '[]'::json);
end $$;

create or replace function public.memo_folder_save(p_token text, p_id uuid, p_parent_id uuid, p_name text)
returns json language plpgsql security definer set search_path = '' as $$
declare v public.memo_folders; v_name text := btrim(coalesce(p_name, '')); v_height int;
begin
  perform public.memo_require(p_token);
  if char_length(v_name) < 1 or char_length(v_name) > 50 then raise exception 'bad_name'; end if;
  if p_parent_id is not null and not exists (select 1 from public.memo_folders where id = p_parent_id) then
    raise exception 'not_found';
  end if;
  if p_id is null then
    if p_parent_id is not null and public.memo_folder_depth(p_parent_id) + 1 > 5 then raise exception 'too_deep'; end if;
    insert into public.memo_folders (parent_id, name) values (p_parent_id, v_name) returning * into v;
  else
    if not exists (select 1 from public.memo_folders where id = p_id) then raise exception 'not_found'; end if;
    if p_parent_id is not null and exists (select 1 from public.memo_folder_subtree(p_id) s where s.id = p_parent_id) then
      raise exception 'cycle';
    end if;
    select max(lvl) into v_height from public.memo_folder_subtree(p_id);
    if coalesce(public.memo_folder_depth(p_parent_id), 0) + v_height > 5 then raise exception 'too_deep'; end if;
    update public.memo_folders set parent_id = p_parent_id, name = v_name where id = p_id returning * into v;
  end if;
  return row_to_json(v);
end $$;

-- 폴더와 하위 폴더를 모두 지우고, 안의 메모는 휴지통으로 보낸다
create or replace function public.memo_folder_delete(p_token text, p_id uuid)
returns json language plpgsql security definer set search_path = '' as $$
declare v_ids uuid[]; v_memos int; v_folders int;
begin
  perform public.memo_require(p_token);
  select array_agg(id) into v_ids from public.memo_folder_subtree(p_id);
  if v_ids is null then raise exception 'not_found'; end if;
  update public.memos set deleted_at = now(), pinned = false
    where folder_id = any(v_ids) and deleted_at is null;
  get diagnostics v_memos = row_count;
  update public.memos set folder_id = null where folder_id = any(v_ids);
  -- 자식부터 지우기 위해 부모 연결을 먼저 끊는다
  update public.memo_folders set parent_id = null where id = any(v_ids);
  delete from public.memo_folders where id = any(v_ids);
  get diagnostics v_folders = row_count;
  return json_build_object('folders', v_folders, 'memos', v_memos);
end $$;

create or replace function public.memo_create(p_token text, p_folder_id uuid)
returns json language plpgsql security definer set search_path = '' as $$
declare v public.memos;
begin
  perform public.memo_require(p_token);
  if p_folder_id is not null and not exists (select 1 from public.memo_folders where id = p_folder_id) then
    raise exception 'not_found';
  end if;
  insert into public.memos (title, content, folder_id) values ('', '', p_folder_id) returning * into v;
  return row_to_json(v);
end $$;

create or replace function public.memo_move(p_token text, p_ids uuid[], p_folder_id uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform public.memo_require(p_token);
  if p_folder_id is not null and not exists (select 1 from public.memo_folders where id = p_folder_id) then
    raise exception 'not_found';
  end if;
  update public.memos set folder_id = p_folder_id where id = any(p_ids);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.memo_trash_many(p_token text, p_ids uuid[])
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform public.memo_require(p_token);
  update public.memos set deleted_at = now(), pinned = false where id = any(p_ids) and deleted_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.memo_empty_trash(p_token text)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform public.memo_require(p_token);
  delete from public.memos where deleted_at is not null;
  get diagnostics n = row_count;
  return n;
end $$;

-- 제목·내용이 공백뿐인 메모만 영구 삭제
create or replace function public.memo_discard_empty(p_token text, p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform public.memo_require(p_token);
  delete from public.memos where id = p_id and btrim(title, E' \t\r\n') = '' and btrim(content, E' \t\r\n') = '';
  return found;
end $$;

-- 만든 지 10분 넘은 빈 메모 정리 (휴지통 포함)
create or replace function public.memo_cleanup_empty(p_token text)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  perform public.memo_require(p_token);
  delete from public.memos
    where btrim(title, E' \t\r\n') = '' and btrim(content, E' \t\r\n') = '' and created_at < now() - interval '10 minutes';
  get diagnostics n = row_count;
  return n;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'memo_folder_list(text)', 'memo_folder_save(text, uuid, uuid, text)', 'memo_folder_delete(text, uuid)',
    'memo_create(text, uuid)', 'memo_move(text, uuid[], uuid)', 'memo_trash_many(text, uuid[])',
    'memo_empty_trash(text)', 'memo_discard_empty(text, uuid)', 'memo_cleanup_empty(text)'
  ] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
