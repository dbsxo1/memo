-- memo v2: 핀 고정 + 휴지통 (2026-12-14)
-- 적용 전 백업: public.memo_backup_20261214 (RLS on, anon/authenticated 권한 없음)

alter table public.memos
  add column if not exists pinned boolean not null default false,
  add column if not exists deleted_at timestamptz;

create or replace function public.memo_list(p_token text)
returns json language plpgsql security definer set search_path = '' as $$
begin
  perform public.memo_require(p_token);
  delete from public.memos where deleted_at < now() - interval '30 days';
  return coalesce((select json_agg(m order by m.updated_at desc) from public.memos m), '[]'::json);
end $$;

create or replace function public.memo_set_pinned(p_token text, p_id uuid, p_pinned boolean)
returns json language plpgsql security definer set search_path = '' as $$
declare v public.memos;
begin
  perform public.memo_require(p_token);
  update public.memos set pinned = coalesce(p_pinned, false) where id = p_id returning * into v;
  if v.id is null then raise exception 'not_found'; end if;
  return row_to_json(v);
end $$;

create or replace function public.memo_trash(p_token text, p_id uuid)
returns json language plpgsql security definer set search_path = '' as $$
declare v public.memos;
begin
  perform public.memo_require(p_token);
  update public.memos set deleted_at = now(), pinned = false where id = p_id returning * into v;
  if v.id is null then raise exception 'not_found'; end if;
  return row_to_json(v);
end $$;

create or replace function public.memo_restore(p_token text, p_id uuid)
returns json language plpgsql security definer set search_path = '' as $$
declare v public.memos;
begin
  perform public.memo_require(p_token);
  update public.memos set deleted_at = null where id = p_id returning * into v;
  if v.id is null then raise exception 'not_found'; end if;
  return row_to_json(v);
end $$;

create or replace function public.memo_delete(p_token text, p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.memo_require(p_token);
  if not exists (select 1 from public.memos where id = p_id) then raise exception 'not_found'; end if;
  delete from public.memos where id = p_id and deleted_at is not null;
  if not found then raise exception 'not_in_trash'; end if;
end $$;

revoke all on function public.memo_set_pinned(text, uuid, boolean) from public;
revoke all on function public.memo_trash(text, uuid) from public;
revoke all on function public.memo_restore(text, uuid) from public;
grant execute on function public.memo_set_pinned(text, uuid, boolean) to anon, authenticated;
grant execute on function public.memo_trash(text, uuid) to anon, authenticated;
grant execute on function public.memo_restore(text, uuid) to anon, authenticated;
