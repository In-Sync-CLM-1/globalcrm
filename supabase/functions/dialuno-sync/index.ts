// Applies to organisation: Ajimos only (dialixa_ingest_calls works only while Ajimos has Dialuno reports on).
// Dialuno keeps its push reports "in queue" and never sends them, so every few minutes this reads Dialuno's own
// call report (today and yesterday) through a console sign-in and records each call the same way the push webhook
// would. Re-reading a call only updates it, so nothing is counted twice. Called by the database schedule with ?key=.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";

const BASE = "https://console.dialuno.com";

function key(list: string, legacy: string): string {
  try {
    const keys = JSON.parse(Deno.env.get(list) ?? "{}");
    if (keys.default) return keys.default;
  } catch { /* fall through */ }
  return Deno.env.get(legacy)!;
}

const EXIT: Record<number, string> = {
  1: "Account suspended", 2: "Agent busy", 4: "Busy", 5: "Invalid number", 6: "Not reachable", 7: "Switched off",
  8: "Blacklisted", 9: "Hung up", 10: "Channel limit", 20: "Low credit", 21: "Payment due date passed",
  24: "Operator issue", 28: "System issue", 29: "Unanswered", 31: "Agent not assigned to the number",
  32: "Trunk is down", 37: "Talk abandoned",
};
const STATUS: Record<number, string> = {
  3: "Both answered", 4: "Contact answered, caller did not", 5: "Contact answered", 6: "Caller answered, contact did not",
  7: "Caller did not answer", 8: "Contact did not answer", 9: "Neither answered", 10: "Caller answered",
  11: "Rejected", 12: "Skipped", 13: "Caller's line failed", 14: "Contact's line failed", 15: "Contact's line failed",
  16: "Caller's line failed", 17: "Caller busy", 18: "Caller not found", 19: "Caller busy", 20: "Contact hung up in queue",
  21: "Contact hung up",
};

/** "HH:MM:SS" → seconds. */
const secs = (v: unknown) => {
  const p = String(v ?? "").split(":").map(Number);
  return p.length === 3 && p.every(Number.isFinite) ? p[0] * 3600 + p[1] * 60 + p[2] : 0;
};

class Jar {
  c = new Map<string, string>();
  take(res: Response) {
    for (const s of res.headers.getSetCookie?.() ?? []) {
      const [kv] = s.split(";"); const i = kv.indexOf("=");
      if (i > 0) this.c.set(kv.slice(0, i).trim(), kv.slice(i + 1));
    }
  }
  get header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join("; "); }
}

async function signIn(): Promise<{ jar: Jar; ssid: string }> {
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

// deno-lint-ignore no-explicit-any
async function callReport(jar: Jar, ssid: string, day: string): Promise<any[]> {
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [];
  let after: unknown[] = [];
  for (let page = 1; page <= 50; page++) {
    const res = await fetch(`${BASE}/api/v2/CallReport/list`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: jar.header },
      body: JSON.stringify({ ssid, filter: { dtGte: `${day} 00:00:00`, dtLte: `${day} 23:59:59` }, sz: 200, sAftr: after, page }),
    });
    const body = await res.json();
    const data = Array.isArray(body?.data) ? body.data : [];
    rows.push(...data);
    if (data.length < 200 || !Array.isArray(body?.next) || !body.next.length) break;
    after = body.next;
  }
  return rows;
}

const istDay = (offsetDays: number) =>
  new Date(Date.now() + 5.5 * 3600_000 - offsetDays * 86400_000).toISOString().slice(0, 10);

Deno.serve(async (req) => {
  const secret = Deno.env.get("DIALUNO_WEBHOOK_KEY") ?? "";
  if (!secret || new URL(req.url).searchParams.get("key") !== secret) return new Response("Not found", { status: 404 });

  const service = createClient(Deno.env.get("SUPABASE_URL")!, key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"));
  try {
    const { jar, ssid } = await signIn();
    const rows = [...await callReport(jar, ssid, istDay(1)), ...await callReport(jar, ssid, istDay(0))];

    // Each call's caller: our own click-to-call record first, then the Dialuno agent on the report.
    const ids = rows.map((r) => String(r.clId ?? "")).filter(Boolean);
    const { data: ours } = ids.length
      ? await service.from("dialixa_calls").select("provider_call_id, user_id").in("provider_call_id", ids)
      : { data: [] };
    const { data: exts } = await service.from("dialixa_extensions").select("user_id, extension");
    const extOf = new Map((exts ?? []).map((e) => [e.user_id, e.extension]));
    const byCall = new Map((ours ?? []).map((c) => [c.provider_call_id, extOf.get(c.user_id) ?? ""]));

    const calls = [], agents = new Set<string>();
    for (const r of rows) {
      const id = String(r.clId ?? ""); const ms = Number(r.tm);
      if (!id || !Number.isFinite(ms)) continue;
      const inbound = String(r.clTy ?? "").toUpperCase() === "IBD";
      const st = Number(r.st) || 0, exc = Number(r.exc) || 0;
      const talk = secs(r.dur?.tk);
      const agent = byCall.get(id) || (r.mAgt ? String(r.mAgt) : "");
      if (agent) agents.add(agent);
      const player = String(r.cNum ?? "");
      calls.push({
        id, startedAt: new Date(ms).toISOString(), direction: inbound ? "inbound" : "outbound",
        status: talk > 0 ? "completed" : [11, 13, 14, 15, 16, 18].includes(st) ? "failed" : "no-answer",
        durationSec: secs(r.dur?.cl), talkTimeSec: talk,
        from: inbound ? player : "", to: inbound ? "" : player, userId: agent,
        disconnectedBy: null,
        hangupCauseText: [STATUS[st], exc && exc !== 29 ? (EXIT[exc] ?? `Code ${exc}`) : null].filter(Boolean).join(" · ") || null,
        recordingUrl: null,
      });
    }
    const users = [...agents].map((a) => ({ id: a, email: "", sipExtension: a }));
    let result: unknown = { new: 0 };
    for (let i = 0; i < calls.length; i += 100) {
      const { data, error } = await service.rpc("dialixa_ingest_calls", { _calls: calls.slice(i, i + 100), _users: users });
      if (error) throw new Error(error.message);
      result = data;
    }
    const { data: org } = await service.from("organizations").select("id").eq("slug", "ajimos").maybeSingle();
    if (org) {
      await service.from("dialixa_sync_state").upsert(
        { org_id: org.id, last_ok_at: new Date().toISOString(), last_error: null, failures: 0, updated_at: new Date().toISOString() },
        { onConflict: "org_id" });
    }
    console.log("dialuno-sync", calls.length, JSON.stringify(result));
    return Response.json({ calls: calls.length });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("dialuno-sync", msg);
    return Response.json({ error: msg }, { status: 500 });
  }
});
