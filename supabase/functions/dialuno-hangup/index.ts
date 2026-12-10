// Applies to organisation: Ajimos only (dialixa_calls has rows for no other organisation).
// Tells Dialuno to end one call the signed-in caller started, so it does not carry on (or go on to dial the
// contact) after the CRM has closed it. Only that call is ended, by its own Dialuno reference.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";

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

    const params = new URLSearchParams({
      userId: Deno.env.get("DIALUNO_USER_ID") ?? "",
      token: Deno.env.get("DIALUNO_CTC_TOKEN") ?? "",
      callId: call.provider_call_id,
    });
    const base = Deno.env.get("DIALUNO_HANGUP_BASE_URL") ?? "https://v4-api.deepcall.com/api";
    // A call cancelled the moment it was placed may not be listed as live yet, so "no live call" is asked again.
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${base}/v2/callbox/hangupCall?${params}`, { signal: AbortSignal.timeout(10000) });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.status === "success") return reply({ ok: true, ended: true });
      if (res.status !== 404) {
        console.error("dialuno-hangup refused", res.status, body.code, body.message);
        return reply({ ok: false, error: "Dialuno did not end the call" });
      }
      if (attempt === 3) return reply({ ok: true, ended: false }); // already over
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch (e) {
    // The address holds the token, so only the kind of error is logged.
    console.error("dialuno-hangup", e instanceof Error ? e.name : "error");
    return reply({ ok: false, error: "Dialuno did not answer" });
  }
});
