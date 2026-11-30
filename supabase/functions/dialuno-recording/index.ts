// Applies to organisation: Ajimos only.
// Plays a Dialuno call recording from the Ajimos recordings bucket (kept apart from every other recording).
// Who may listen: the calling manager and admins (as for the Dialuno calls report), and the caller to their own call.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const refuse = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { ...cors, "Content-Type": "application/json" } });

function key(list: string, legacy: string): string {
  try {
    const keys = JSON.parse(Deno.env.get(list) ?? "{}");
    if (keys.default) return keys.default;
  } catch { /* fall through */ }
  return Deno.env.get(legacy)!;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const auth = req.headers.get("Authorization") ?? "";
    const asUser = createClient(Deno.env.get("SUPABASE_URL")!, key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"), {
      global: { headers: { Authorization: auth } },
    });
    const service = createClient(Deno.env.get("SUPABASE_URL")!, key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"));
    const { data: { user } } = await asUser.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    if (!user) return refuse(401, "Please sign in again");

    const id = new URL(req.url).searchParams.get("id") ?? "";
    if (!id) return refuse(400, "Missing call");
    const { data: call } = await service.from("dialixa_portal_calls")
      .select("org_id, user_id, recording_key").eq("portal_id", id).maybeSingle();
    if (!call?.recording_key) return refuse(404, "No recording for this call");

    const { data: profile } = await service.from("profiles").select("org_id").eq("id", user.id).maybeSingle();
    if (profile?.org_id !== call.org_id) return refuse(403, "Access denied");
    if (call.user_id !== user.id) {
      // Same rule as phone_app_is_privileged: admins and the calling manager.
      const { data: roles } = await service.from("user_roles").select("role")
        .eq("user_id", user.id).eq("org_id", call.org_id).eq("is_active", true)
        .in("role", ["admin", "super_admin", "sales_manager"]);
      if (!roles?.length) return refuse(403, "Access denied");
    }

    const worker = Deno.env.get("AJIMOS_RECORDINGS_WORKER_URL"), secret = Deno.env.get("AJIMOS_RECORDINGS_SECRET");
    if (!worker || !secret) return refuse(503, "Recordings are not connected yet");
    const res = await fetch(`${worker.replace(/\/+$/, "")}/${call.recording_key}`, { headers: { Authorization: `Bearer ${secret}` } });
    if (!res.ok) { await res.body?.cancel(); return refuse(404, "The recording could not be found"); }
    return new Response(res.body, {
      headers: { ...cors, "Content-Type": res.headers.get("Content-Type") ?? "audio/wav", "Cache-Control": "private, max-age=300" },
    });
  } catch (e) {
    console.error("dialuno-recording", e instanceof Error ? e.message : e);
    return refuse(500, "The recording could not be played");
  }
});
