-- 파일 전송 (비밀번호 없이 공개, 사용자 결정). 파일은 올린 지 30분 뒤 서버가 지운다.
-- memo 로 시작하는 객체와 memo-drop 버킷만 만든다. 다른 앱 테이블·버킷은 건드리지 않는다.

insert into storage.buckets (id, name, public, file_size_limit)
values ('memo-drop', 'memo-drop', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = 52428800;

create table if not exists public.memo_drop_sessions (
  id uuid primary key default gen_random_uuid(),
  num int not null,
  created_at timestamptz not null default now(),
  touched_at timestamptz not null default now()
);
create table if not exists public.memo_drop_files (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.memo_drop_sessions(id) on delete cascade,
  name text not null,
  size bigint not null,
  created_at timestamptz not null default now()
);
alter table public.memo_drop_sessions enable row level security;
alter table public.memo_drop_files enable row level security;
revoke all on public.memo_drop_sessions, public.memo_drop_files from anon, authenticated;

-- 저장소 경로: <session_id>/<file_id>  (한글 파일 이름은 경로에 못 써서 이름은 표에 둔다)
create or replace function public.memo_drop_list()
returns json language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
    'id', s.id, 'num', s.num, 'created_at', s.created_at,
    'expires_at', s.touched_at + interval '30 minutes',
    'files', (select coalesce(json_agg(json_build_object(
        'id', f.id, 'name', f.name, 'size', f.size, 'created_at', o.created_at,
        'expires_at', o.created_at + interval '30 minutes', 'path', o.name) order by o.created_at desc), '[]'::json)
      from public.memo_drop_files f
      join storage.objects o on o.bucket_id = 'memo-drop' and o.name = f.session_id::text || '/' || f.id::text
      where f.session_id = s.id and o.created_at > now() - interval '30 minutes')
  ) order by s.num), '[]'::json)
  from public.memo_drop_sessions s
  where s.touched_at > now() - interval '30 minutes'
     or exists (select 1 from public.memo_drop_files f
                join storage.objects o on o.bucket_id = 'memo-drop' and o.name = f.session_id::text || '/' || f.id::text
                where f.session_id = s.id and o.created_at > now() - interval '30 minutes');
$$;

create or replace function public.memo_drop_session_new()
returns json language plpgsql security definer set search_path = '' as $$
declare s public.memo_drop_sessions;
begin
  if (select count(*) from public.memo_drop_sessions where touched_at > now() - interval '30 minutes') >= 20 then
    raise exception 'too_many_sessions';
  end if;
  insert into public.memo_drop_sessions (num)
  values (coalesce((select max(num) from public.memo_drop_sessions where touched_at > now() - interval '30 minutes'), 0) + 1)
  returning * into s;
  return json_build_object('id', s.id, 'num', s.num);
end $$;

-- 올리기 전에 자리를 잡는다. 실제 파일이 올라온 행만 목록에 보인다.
create or replace function public.memo_drop_file_new(p_session uuid, p_name text, p_size bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare f public.memo_drop_files;
begin
  if p_name is null or length(p_name) < 1 or length(p_name) > 200 then raise exception 'bad_name'; end if;
  if p_size is null or p_size < 0 or p_size > 52428800 then raise exception 'too_big'; end if;
  update public.memo_drop_sessions set touched_at = now() where id = p_session;
  if not found then raise exception 'no_session'; end if;
  insert into public.memo_drop_files (session_id, name, size) values (p_session, p_name, p_size) returning * into f;
  return json_build_object('id', f.id, 'path', f.session_id::text || '/' || f.id::text);
end $$;

-- 바로 지우기: 행을 지우고 저장소 경로를 돌려준다(브라우저가 그 파일을 지움, 못 지워도 30분 청소가 지움)
create or replace function public.memo_drop_file_delete(p_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare f public.memo_drop_files;
begin
  delete from public.memo_drop_files where id = p_id returning * into f;
  if f.id is null then return null; end if;
  return f.session_id::text || '/' || f.id::text;
end $$;

-- 청소 (서버 예약 작업 전용): 30분 지난 파일과 주인 없는 파일 경로를 돌려주고, 지난 행·세션을 지운다
create or replace function public.memo_drop_sweep()
returns text[] language plpgsql security definer set search_path = '' as $$
declare names text[];
begin
  select coalesce(array_agg(o.name), '{}') into names
  from storage.objects o
  where o.bucket_id = 'memo-drop'
    and (o.created_at < now() - interval '30 minutes'
         or not exists (select 1 from public.memo_drop_files f where f.session_id::text || '/' || f.id::text = o.name));
  delete from public.memo_drop_files where created_at < now() - interval '35 minutes';
  delete from public.memo_drop_sessions s where s.touched_at < now() - interval '35 minutes'
    and not exists (select 1 from public.memo_drop_files f where f.session_id = s.id);
  return names;
end $$;

revoke all on function public.memo_drop_list(), public.memo_drop_session_new(),
  public.memo_drop_file_new(uuid, text, bigint), public.memo_drop_file_delete(uuid), public.memo_drop_sweep() from public;
grant execute on function public.memo_drop_list(), public.memo_drop_session_new(),
  public.memo_drop_file_new(uuid, text, bigint), public.memo_drop_file_delete(uuid) to anon, authenticated;
revoke all on function public.memo_drop_sweep() from anon, authenticated;
grant execute on function public.memo_drop_sweep() to service_role;

-- 올리기 자리를 잡은 경로인지 (저장소 권한 검사용, 표는 직접 못 읽으므로 함수로)
create or replace function public.memo_drop_path_ok(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memo_drop_files f
                 where f.session_id::text || '/' || f.id::text = p_name and f.created_at > now() - interval '30 minutes');
$$;
revoke all on function public.memo_drop_path_ok(text) from public;
grant execute on function public.memo_drop_path_ok(text) to anon, authenticated;

-- 저장소 권한: memo-drop 버킷만, 올린 지 30분 안의 파일만 받기·지우기
drop policy if exists memo_drop_insert on storage.objects;
drop policy if exists memo_drop_select on storage.objects;
drop policy if exists memo_drop_delete on storage.objects;
create policy memo_drop_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'memo-drop'
    and public.memo_drop_path_ok(name));
create policy memo_drop_select on storage.objects for select to anon, authenticated
  using (bucket_id = 'memo-drop' and created_at > now() - interval '30 minutes');
create policy memo_drop_delete on storage.objects for delete to anon, authenticated
  using (bucket_id = 'memo-drop' and created_at > now() - interval '30 minutes');
