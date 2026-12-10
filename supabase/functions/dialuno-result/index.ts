// Applies to organisation: Ajimos only (dialixa_calls has rows for no other organisation).
// Says whether the contact answered one finished call of the signed-in caller, from Dialuno's own call report.
// A bulk call uses it to save "No Answer" by itself and go on to the next contact.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";
import { BASE, keepSession, signIn } from "../dialuno-sync/console.ts";

/** Dialuno's result codes for "the contact's phone rang and was not answered". */
const NO_ANSWER = [6, 8];
const SESSION_MAX_MS = 15 * 60_000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });

/** The project's legacy keys are disabled; use the current ones when the platform provides them. */
function key(list: string, legacy: string): string {
  try {
    const keys = JSON.parse(Deno.env.get(list) ?? "{}");
    if (keys.default) return keys.default;
  } catch { /* fall through */ }
  return Deno.env.get(legacy)!;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const auth = req.headers.get("Authorization") ?? "";
  const asUser = createClient(Deno.env.get("SUPABASE_URL")!, key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: auth } },
  });
  const service = createClient(Deno.env.get("SUPABASE_URL")!, key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"));

  try {
    const { data: { user } } = await asUser.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    if (!user) return reply({ ok: false, error: "Please sign in again" });

    const { callId } = await req.json();
    if (typeof callId !== "string") return reply({ ok: false, error: "No call given" });
    const { data: call } = await service.from("dialixa_calls")
      .select("provider_call_id").eq("id", callId).eq("user_id", user.id).maybeSingle();
    if (!call?.provider_call_id) return reply({ ok: false, error: "Call not found" });

    const { data: kept } = await service.from("dialuno_console_session").select("cookie, ssid, saved_at").eq("id", 1).maybeSingle();
    let session: { cookie: string; ssid: string } | null =
      kept && Date.now() - Date.parse(kept.saved_at) < SESSION_MAX_MS ? { cookie: kept.cookie, ssid: kept.ssid } : null;
    let fresh = false;
    const renew = async () => {
      const { jar, ssid } = await signIn();
      await keepSession(service, jar, ssid);
      fresh = true;
      session = { cookie: jar.header, ssid };
    };
    if (!session) await renew();

    // The result is there about a second after the call ends.
    for (let attempt = 1; attempt <= 5; attempt++) {
      const res = await fetch(`${BASE}/api/v2/CallReport/detail`, {
        method: "POST", signal: AbortSignal.timeout(8000),
        headers: { "Content-Type": "application/json", Cookie: session!.cookie },
        body: JSON.stringify({ ssid: session!.ssid, userId: Deno.env.get("DIALUNO_USER_ID"), clId: call.provider_call_id, rType: [""] }),
      });
      const body = await res.json().catch(() => null);
      const st = Number(body?.data?.st);
      if (body?.data && body.data.st != null && Number.isFinite(st)) {
        return reply({ ok: true, noAnswer: NO_ANSWER.includes(st), result: st });
      }
      // Twice without a result on a kept sign-in: it may have run out.
      if (attempt === 2 && !fresh) await renew();
      else await new Promise((r) => setTimeout(r, 900));
    }
    return reply({ ok: false, error: "No result from Dialuno yet" });
  } catch (e) {
    console.error("dialuno-result", e instanceof Error ? e.message : "error");
    return reply({ ok: false, error: "Dialuno did not answer" });
  }
});
