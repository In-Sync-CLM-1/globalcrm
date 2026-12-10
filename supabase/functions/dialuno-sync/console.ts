// Dialuno console sign-in, used by dialuno-sync and dialuno-result.
export const BASE = "https://console.dialuno.com";

export class Jar {
  c = new Map<string, string>();
  take(res: Response) {
    for (const s of res.headers.getSetCookie?.() ?? []) {
      const [kv] = s.split(";"); const i = kv.indexOf("=");
      if (i > 0) this.c.set(kv.slice(0, i).trim(), kv.slice(i + 1));
    }
  }
  get header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join("; "); }
}

export async function signIn(): Promise<{ jar: Jar; ssid: string }> {
  const jar = new Jar();
  const first = await fetch(`${BASE}/user/telephony/login`, { redirect: "manual" });
  jar.take(first); await first.body?.cancel();
  const login = await fetch(`${BASE}/user/telephony/login/loginSubmitS3`, {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: jar.header },
    body: new URLSearchParams({ username: Deno.env.get("DIALUNO_CONSOLE_USER_ID")!, password: Deno.env.get("DIALUNO_CONSOLE_PASSWORD")! }),
  });
  jar.take(login); await login.body?.cancel();
  const page = await fetch(`${BASE}/user/telephony/0/callLog/listCallLogs`, { redirect: "manual", headers: { Cookie: jar.header } });
  jar.take(page);
  const html = await page.text();
  const ssid = html.match(/SSID\s*=\s*[`'"]([A-Za-z0-9]{40,})/)?.[1];
  if (!ssid) throw new Error(`console sign-in failed (${page.status})`);
  return { jar, ssid };
}

/** Keeps the sign-in for dialuno-result. Readable by the server only; a failure here never stops the caller. */
// deno-lint-ignore no-explicit-any
export async function keepSession(service: any, jar: Jar, ssid: string) {
  const { error } = await service.from("dialuno_console_session")
    .upsert({ id: 1, cookie: jar.header, ssid, saved_at: new Date().toISOString() });
  if (error) console.error("dialuno session not kept", error.message);
}
