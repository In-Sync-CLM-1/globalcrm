import { Env, extractJwt, getUserFromJwt, jsonResponse, findUserIdByEmail } from "./_shared";

const WORKSYNC_HOME = "https://work.in-sync.co.in/";

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const jwt = extractJwt(request);
  const user = await getUserFromJwt(env, jwt);
  if (!user?.email) return jsonResponse({ error: "Unauthorized" }, 401);

  // Everyone on the platform gets the Work-Sync link (owner, 2026-12-09).
  // Never mint a link for an email that doesn't already have an account in
  // Work-Sync -- generate_link silently creates one otherwise, which would
  // turn this into an unintended account-provisioning path.
  const userId = await findUserIdByEmail(env.WORKSYNC_SUPABASE_URL, env.WORKSYNC_SUPABASE_SERVICE_ROLE_KEY, user.email);
  // No account there: open Work-Sync's own sign-in page instead.
  if (!userId) return jsonResponse({ url: WORKSYNC_HOME });

  const resp = await fetch(`${env.WORKSYNC_SUPABASE_URL}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.WORKSYNC_SUPABASE_SERVICE_ROLE_KEY}`,
      apikey: env.WORKSYNC_SUPABASE_SERVICE_ROLE_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      type: "magiclink",
      email: user.email,
      options: { redirect_to: WORKSYNC_HOME },
    }),
  });
  if (!resp.ok) return jsonResponse({ error: "Couldn't sign you in" }, 502);

  const data: { action_link?: string } = await resp.json();
  if (!data.action_link) return jsonResponse({ error: "Couldn't sign you in" }, 502);

  return jsonResponse({ url: data.action_link });
};
