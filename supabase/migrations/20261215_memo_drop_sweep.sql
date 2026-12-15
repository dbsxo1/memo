-- 파일 전송 청소 예약 작업 (20261214에 memo_drop_cron 이름으로 적용한 것을 기록)
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule(jobid) from cron.job where jobname = 'memo-drop-sweep';
select cron.schedule('memo-drop-sweep', '* * * * *', $$
  select net.http_post(url := 'https://njijkdnpnowcgjbnvdmy.supabase.co/functions/v1/memo-drop-sweep',
                       headers := '{"Content-Type":"application/json"}'::jsonb, body := '{}'::jsonb);
$$);

-- 5분 넘게 걸린 업로드도 화면에 보이는 시간(올라온 때부터 30분)까지 남도록:
-- 파일 행은 예약한 때가 아니라, 살아 있는 파일이 없을 때만 지운다.
create or replace function public.memo_drop_sweep()
returns text[] language plpgsql security definer set search_path = '' as $$
declare names text[];
begin
  select coalesce(array_agg(o.name), '{}') into names
  from storage.objects o
  where o.bucket_id = 'memo-drop'
    and (o.created_at < now() - interval '30 minutes'
         or not exists (select 1 from public.memo_drop_files f where f.session_id::text || '/' || f.id::text = o.name));
  delete from public.memo_drop_files f
   where f.created_at < now() - interval '35 minutes'
     and not exists (select 1 from storage.objects o
                     where o.bucket_id = 'memo-drop' and o.name = f.session_id::text || '/' || f.id::text
                       and o.created_at > now() - interval '30 minutes');
  delete from public.memo_drop_sessions s where s.touched_at < now() - interval '35 minutes'
    and not exists (select 1 from public.memo_drop_files f where f.session_id = s.id);
  return names;
end $$;
revoke all on function public.memo_drop_sweep() from public, anon, authenticated;
grant execute on function public.memo_drop_sweep() to service_role;
