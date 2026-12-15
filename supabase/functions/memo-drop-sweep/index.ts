// 파일 전송 청소: 올린 지 30분 지난 파일(과 주인 없는 파일)을 memo-drop 버킷에서 지운다.
// 이미 만료된 것만 지우므로 누가 불러도 해가 없다 (verify_jwt 꺼 둠). 서버 예약 작업(pg_cron)이 1분마다 부른다.
const URL_BASE = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

Deno.serve(async () => {
  const r = await fetch(`${URL_BASE}/rest/v1/rpc/memo_drop_sweep`, { method: "POST", headers, body: "{}" });
  if (!r.ok) return new Response(JSON.stringify({ error: await r.text() }), { status: 500 });
  const names: string[] = await r.json();
  let removed = 0;
  for (let i = 0; i < names.length; i += 100) {
    const d = await fetch(`${URL_BASE}/storage/v1/object/memo-drop`, {
      method: "DELETE", headers, body: JSON.stringify({ prefixes: names.slice(i, i + 100) }),
    });
    if (d.ok) removed += (await d.json()).length;
  }
  return new Response(JSON.stringify({ found: names.length, removed }), { headers: { "Content-Type": "application/json" } });
});
