import type { SupabaseClient } from "@supabase/supabase-js";

/** The server is asked this soon after the app opens, then this often, whether the sign-in still stands. */
const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 5 * 60_000;

/**
 * About a hundred places ask "who is signed in?" with auth.getUser(). Each one used to be a server request, made one
 * after another while every other request waited, which kept the screen blank for about two seconds at each opening.
 * They now get the answer from the sign-in already held in the browser. What a person may see or change is still
 * decided by the server on every request. A sign-in that has been ended (force logout, blocked user) is noticed by
 * the check here, which signs the person out.
 */
export function answerGetUserLocally(client: Pick<SupabaseClient, "auth">) {
  const auth = client.auth;
  const askServer = auth.getUser.bind(auth);

  auth.getUser = async (jwt?: string) => {
    if (jwt) return askServer(jwt);
    const { data } = await auth.getSession();
    // Not signed in (or the sign-in could not be renewed): the library's own answer, unchanged.
    if (!data.session?.user) return askServer();
    return { data: { user: data.session.user }, error: null };
  };

  const check = () => { askServer().catch(() => undefined); };
  window.setTimeout(check, FIRST_CHECK_MS);
  window.setInterval(check, CHECK_EVERY_MS);
}
