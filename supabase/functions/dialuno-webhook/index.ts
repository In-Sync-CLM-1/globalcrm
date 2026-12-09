// Applies to organisation: Ajimos only (dialixa_ingest_calls works only while Ajimos has Dialuno reports on).
// Dialuno's "Push Report Webhook": Dialuno posts one report per call when it ends. The address carries a
// secret key (DIALUNO_WEBHOOK_KEY) because Dialuno signs nothing. Dialuno checks the address by expecting
// the text GODBLESSYOU back, so every accepted request answers with it.
// The report is turned into the same call record the reports and dashboards already read.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";

const OK = () => new Response("GODBLESSYOU", { headers: { "Content-Type": "text/plain" } });

function key(list: string, legacy: string): string {
  try {
    const keys = JSON.parse(Deno.env.get(list) ?? "{}");
    if (keys.default) return keys.default;
  } catch { /* fall through */ }
  return Deno.env.get(legacy)!;
}

/** Dialuno's reason a call ended (exitCode), as Dialuno words it. */
const EXIT: Record<number, string> = {
  1: "Account suspended", 2: "Agent busy", 4: "Busy", 5: "Invalid number", 6: "Not reachable", 7: "Switched off",
  8: "Blacklisted", 9: "Hung up", 10: "Channel limit", 20: "Low credit", 21: "Payment due date passed",
  24: "Operator issue", 28: "System issue", 29: "Unanswered", 31: "Agent not assigned to the number",
  32: "Trunk is down", 37: "Talk abandoned",
};
/** callStatus for click-to-call: "from" = the caller (agent), "to" = the contact. */
const STATUS: Record<number, string> = {
  3: "Both answered", 4: "Contact answered, caller did not", 5: "Contact answered", 6: "Caller answered, contact did not",
  7: "Caller did not answer", 8: "Contact did not answer", 9: "Neither answered", 10: "Caller answered",
  11: "Rejected", 12: "Skipped", 13: "Caller's line failed", 14: "Contact's line failed", 15: "Contact's line failed",
  16: "Caller's line failed", 17: "Caller busy", 18: "Caller not found", 19: "Caller busy", 20: "Contact hung up in queue",
  21: "Contact hung up",
};

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
/** Dialuno gives "YYYY-MM-DD HH:MM:SS" in Indian time. */
const ist = (v: unknown) => {
  const s = typeof v === "string" ? v.trim() : "";
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(" ", "T")}+05:30` : null;
};

/** Dialuno's recording address, built the way its own console builds it. */
function recordingAddress(file: string): string {
  if (/^https?:\/\//.test(file)) return file;
  const path = file.replace("/home/mergerecording/", "").replace(/\*/g, "/").replace(/^\/+/, "");
  return `https://console.dialuno.com/api/v2/recording/directstream/${path}`;
}

/** A console sign-in, used only when Dialuno will not hand the recording over without one. */
async function consoleCookie(): Promise<string | null> {
  const user = Deno.env.get("DIALUNO_CONSOLE_USER_ID"), password = Deno.env.get("DIALUNO_CONSOLE_PASSWORD");
  if (!user || !password) return null;
  const res = await fetch("https://console.dialuno.com/user/telephony/login/loginSubmitS3", {
    method: "POST", redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: user, password }),
  });
  await res.body?.cancel();
  const cookies = res.headers.getSetCookie?.() ?? [];
  return cookies.length ? cookies.map((c) => c.split(";")[0]).join("; ") : null;
}

const isAudio = (r: Response) => r.ok && /audio|octet-stream|wav|mpeg/i.test(r.headers.get("Content-Type") ?? "");

/** Copies the call's recording into the Ajimos recordings bucket and notes its key on the call. */
// deno-lint-ignore no-explicit-any
async function keepRecording(service: any, callId: string, file: string) {
  const worker = Deno.env.get("AJIMOS_RECORDINGS_WORKER_URL"), secret = Deno.env.get("AJIMOS_RECORDINGS_SECRET");
  if (!worker || !secret) { console.error("dialuno-webhook recording: bucket not configured"); return; }
  const address = recordingAddress(file);
  let res = await fetch(address, { signal: AbortSignal.timeout(60000) });
  if (!isAudio(res)) {
    await res.body?.cancel();
    const cookie = await consoleCookie();
    if (!cookie) throw new Error(`recording refused (${res.status}) and no console login`);
    res = await fetch(address, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(60000) });
    if (!isAudio(res)) { await res.body?.cancel(); throw new Error(`recording not available (${res.status})`); }
  }
  const type = res.headers.get("Content-Type") ?? "audio/wav";
  const ext = /mpeg|mp3/i.test(type) || /\.mp3$/i.test(file) ? "mp3" : "wav";
  const month = new Date().toISOString().slice(0, 7);
  const key = `dialuno/${month}/${callId.replace(/[^A-Za-z0-9_-]/g, "")}.${ext}`;
  const put = await fetch(`${worker.replace(/\/+$/, "")}/${key}`, {
    method: "PUT", headers: { Authorization: `Bearer ${secret}`, "Content-Type": type }, body: await res.arrayBuffer(),
  });
  if (!put.ok) throw new Error(`bucket refused (${put.status})`);
  await put.body?.cancel();
  await service.from("dialixa_portal_calls").update({ recording_key: key }).eq("portal_id", callId);
  console.log("dialuno-webhook recording kept", callId, key);
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (!text.trim()) return null;
  try { return JSON.parse(text); } catch { /* maybe a form */ }
  const form = new URLSearchParams(text);
  for (const k of ["data", "report", "payload", "json"]) {
    const v = form.get(k);
    if (v) { try { return JSON.parse(v); } catch { /* next */ } }
  }
  return null;
}

Deno.serve(async (req) => {
  const secret = Deno.env.get("DIALUNO_WEBHOOK_KEY") ?? "";
  const given = new URL(req.url).searchParams.get("key") ?? "";
  if (!secret || given !== secret) return new Response("Not found", { status: 404 });
  if (req.method !== "POST") return OK();

  let r: Record<string, unknown> | null = null;
  try { r = await readBody(req); } catch { /* empty */ }
  if (!r || !r.callId) return OK(); // Dialuno's address check, or nothing to read.

  try {
    const service = createClient(Deno.env.get("SUPABASE_URL")!, key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"));
    const callId = String(r.callId);
    const type = String(r.cType ?? "").toUpperCase();
    const inbound = type === "IBD";
    const status = num(r.callStatus);

    // The caller: our own record of this call first, then the Dialuno agent on the report.
    let agent = "";
    const { data: ours } = await service.from("dialixa_calls")
      .select("user_id, org_id").eq("provider_call_id", callId).maybeSingle();
    if (ours) {
      const { data: e } = await service.from("dialixa_extensions").select("extension")
        .eq("user_id", ours.user_id).eq("org_id", ours.org_id).maybeSingle();
      agent = e?.extension ?? "";
    }
    if (!agent) {
      const heard = Array.isArray(r.aH) ? r.aH : [];
      agent = String(num(r.masterAgent) || num(heard[0]) || "");
    }

    // Talk time counts only when the contact was on the line.
    const playerAnswered = inbound ? num(r.talkDuration) > 0 : [3, 5].includes(status);
    const talk = playerAnswered ? (num(r.custAnswerDuration) || num(r.talkDuration)) : 0;
    const started = ist(r.ivrSTime) ?? ist(r.firstAnswerTime) ?? new Date().toISOString();
    const exit = num(r.exitCode);
    const player = String(r.cNumber ?? "");
    const recording = Array.isArray(r.recordings) && r.recordings.length
      ? String((r.recordings[0] as { file?: string })?.file ?? "") : "";

    const call = {
      id: callId,
      startedAt: started,
      direction: inbound ? "inbound" : "outbound",
      status: talk > 0 ? "completed" : [11, 13, 14, 15, 16, 18].includes(status) ? "failed" : "no-answer",
      durationSec: num(r.ivrDuration),
      talkTimeSec: talk,
      from: inbound ? player : String(r.masterNumCTC ?? r.masterAgentNumber ?? ""),
      to: inbound ? String(r.masterAgentNumber ?? "") : player,
      userId: agent,
      disconnectedBy: num(r.HangupBySourceDetected) === 1 ? "system" : "caller",
      hangupCauseText: [STATUS[status], exit && exit !== 29 ? (EXIT[exit] ?? `Code ${exit}`) : null].filter(Boolean).join(" · ") || null,
      // The recording is copied into the Ajimos bucket below; no outside address is kept.
      recordingUrl: null,
    };
    const users = agent ? [{ id: agent, email: "", sipExtension: agent }] : [];
    const { data, error } = await service.rpc("dialixa_ingest_calls", { _calls: [call], _users: users });
    if (error) console.error("dialuno-webhook ingest", error.message);
    else {
      console.log("dialuno-webhook", callId, JSON.stringify(data));
      // "Last call received" on the report.
      const { data: org } = await service.from("organizations").select("id").eq("slug", "ajimos").maybeSingle();
      if (org && !(data as { off?: boolean })?.off) {
        await service.from("dialixa_sync_state").upsert(
          { org_id: org.id, last_ok_at: new Date().toISOString(), last_error: null, failures: 0, updated_at: new Date().toISOString() },
          { onConflict: "org_id" });
        if (recording) {
          // Copy the recording after answering Dialuno, so a slow download never holds up the report.
          const job = keepRecording(service, callId, recording).catch((e) => console.error("dialuno-webhook recording", callId, e?.message ?? e));
          // deno-lint-ignore no-explicit-any
          const rt = (globalThis as any).EdgeRuntime;
          if (rt?.waitUntil) rt.waitUntil(job); else await job;
        }
      }
    }
  } catch (e) {
    console.error("dialuno-webhook", e instanceof Error ? e.message : e);
  }
  return OK();
});
