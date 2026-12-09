// App files (/assets/*). Real files are kept by browsers for a year (their names change every release).
// A file that is not there must never come back as the start page: browsers would keep that wrong answer
// for a year and show a blank screen (seen 2026-12-09). So a missing file is a plain 404 that is not kept.
interface Env { ASSETS: { fetch: (r: Request) => Promise<Response> } }

export const onRequest = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  const res = await env.ASSETS.fetch(request);
  if (res.status === 304) return res;
  const type = res.headers.get("Content-Type") ?? "";
  if (!res.ok || type.includes("text/html")) {
    return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  }
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return out;
};
