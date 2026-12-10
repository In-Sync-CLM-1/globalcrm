// Applies to organisation: Ajimos only (checked in dialixa_begin_call).
// Starts a Dialuno click-to-call: Dialuno rings the caller's agent (the softphone inside the CRM) first,
// then dials the contact. The contact's number and the Dialuno token never leave the server.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });

/** Dialuno's error codes that a caller can act on; anything else gets the general message. */
const MESSAGES: Record<string, string> = {
  "1013": "Dialuno refused the CRM's account details. Tell your administrator.",
  "1014": "Dialuno refused the CRM's account details. Tell your administrator.",
  "1020": "Dialuno refused the CRM's account details. Tell your administrator.",
  "1041": "The Dialuno account is not active (payment due). Tell your administrator.",
  "1578": "Dialuno says your agent is not available. Check that the softphone shows Ready, then try again.",
  "1579": "Dialuno says your agent is not available. Check that the softphone shows Ready, then try again.",
};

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

  let callId: string | null = null;
  const fail = async (error: string, http: number | null = null) => {
    if (callId) {
      await service.from("dialixa_calls").update({ status: "failed", failure: error, http_status: http }).eq("id", callId);
    }
    return reply({ ok: false, error });
  };

  try {
    const { data: { user } } = await asUser.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    if (!user) return reply({ ok: false, error: "Please sign in again" });

    const { contactId, bulk } = await req.json();
    const { data: begun, error: beginError } = await asUser.rpc("dialixa_begin_call", { _contact_id: contactId });
    if (beginError) return reply({ ok: false, error: beginError.message });
    callId = begun as string;

    const base = (Deno.env.get("DIALUNO_API_BASE_URL") ?? "https://console.dialuno.com/api").replace(/\/+$/, "");
    const userId = Deno.env.get("DIALUNO_USER_ID") ?? "";
    const token = Deno.env.get("DIALUNO_CTC_TOKEN") ?? "";
    if (!userId || !token) return await fail("Dialuno is not connected yet. Tell your administrator.");

    const { data: target, error: targetError } = await service.rpc("dialixa_call_target", { _call_id: callId, _user_id: user.id });
    if (targetError || !target) return await fail("The call could not be prepared");
    if (!target.number) return await fail("This contact has no callable number on file");

    const params = new URLSearchParams({
      user_id: userId,
      token,
      callFirst: "agent",
      agentType: "agent_id",
      agent_id: String(target.extension),
      customer: String(target.number),
      // A contact who rings back reaches the caller who last called them (owner, 30 Nov 2026).
      // Each new call renews it; if that caller is busy, another caller takes it for that call only.
      sticky: "yes",
      stickyTimeType: "month",
      stickyTimeValue: "1",
      stickyAgentBusy: "retryTemp",
    });
    const cli = Deno.env.get("DIALUNO_CLI");
    if (cli) { params.set("customerCLI", cli); params.set("agentCLI", cli); }

    let res: Response;
    try {
      res = await fetch(`${base}/v3/clickToCall/para?${params}`, { method: "POST", signal: AbortSignal.timeout(15000) });
    } catch (_e) {
      return await fail("Dialuno did not answer. Try again in a moment.");
    }
    let body: { status?: string; code?: string | number; message?: string; callid?: string; callId?: string } = {};
    try { body = await res.json(); } catch { /* not JSON */ }
    const code = String(body.code ?? res.status);
    if (!res.ok || body.status !== "success" || code !== "200") {
      // Dialuno's own message is logged; the caller sees a plain one.
      console.error("dialuno-call refused", res.status, code, body.message);
      return await fail(MESSAGES[code] ?? "Dialuno could not start the call. Try again.", res.status);
    }
    await service.from("dialixa_calls")
      .update({ status: "accepted", http_status: res.status, provider_call_id: body.callId ?? body.callid ?? null, is_bulk: bulk === true })
      .eq("id", callId);
    return reply({ ok: true, callId });
  } catch (e) {
    console.error("dialuno-call", e instanceof Error ? e.message : e);
    return await fail("The call could not be started");
  }
});
