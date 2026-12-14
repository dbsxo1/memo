// 테스트용 RPC 도우미. MEMO_TEST_TOKEN 환경변수(SQL로 만든 임시 토큰)를 쓴다.
export const URL_BASE = "https://njijkdnpnowcgjbnvdmy.supabase.co/rest/v1/";
export const KEY = "sb_publishable_hPmG8JdvpcTTJQT5827xCg_2MuGSroE";
export const TOKEN = process.env.MEMO_TEST_TOKEN;
export async function rpc(name, body) {
  const res = await fetch(URL_BASE + "rpc/" + name, {
    method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) { const e = new Error(data && data.message || res.status); e.status = res.status; throw e; }
  return data;
}
