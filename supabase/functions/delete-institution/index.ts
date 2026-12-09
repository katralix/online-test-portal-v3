import { timingSafeEqual } from "node:crypto";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const origins = new Set([
  "https://katralix.pages.dev",
  "https://feature-delete-institution.katralix.pages.dev",
]);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const expectedFailures = new Set([
  "Institution code does not match",
  "Examinations or student sessions are active",
  "Institution data changed. Review the counts and try again",
  "Institution has cross-institution exam dependencies. Deletion was blocked",
  "Move this institution to the Recycle Bin first",
  "Institution is already in the Recycle Bin",
  "The 30-day retention period has expired",
  "An institution attached to a Super Admin account cannot be recycled",
  "An institution attached to a Super Admin account cannot be purged",
]);
type FileEntry = { bucket: string; path: string; id: string; state: string };
type ServiceClient = ReturnType<typeof createClient>;

async function runCleanup(admin: ServiceClient, actor: string | null, job: string) {
  const lookup = (completed: string[] = [], runAccounts = false) => admin.rpc("institution_deletion_cleanup", {
    p_actor: actor, p_job: job, p_done_files: completed, p_run_accounts: runAccounts,
  });
  const current = await lookup();
  if (current.error) throw current.error;
  const completed: string[] = [];
  for (const file of (current.data.files as FileEntry[]).slice(0, 20)) {
    if (file.state === "missing" || file.state === "preserve") completed.push(file.id);
    else if (file.state === "remove") {
      const result = await admin.storage.from(file.bucket).remove([file.path]);
      if (!result.error) completed.push(file.id);
    }
  }
  const final = await lookup(completed, true);
  if (final.error) throw final.error;
  return final.data.complete === true;
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  const allowed = origin !== null && origins.has(origin);
  const workerSecret = origin === null ? request.headers.get("X-Katralix-Recycle-Worker") : null;
  const headers = {
    "Cache-Control": "no-store", "Content-Type": "application/json", "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    ...(allowed ? { "Access-Control-Allow-Origin": origin } : {}),
  };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (!allowed && !workerSecret) return reply({ error: "Origin not allowed" }, 403);
  if (request.method === "OPTIONS" && allowed) return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const secret = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const publishable = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}").default ||
      Deno.env.get("SUPABASE_ANON_KEY");
    if (!url || !secret || !publishable) return reply({ error: "Deletion service unavailable" }, 503);
    const admin = createClient(url, secret, options);
    if (workerSecret) {
      const configured = Deno.env.get("KATRALIX_RECYCLE_WORKER_TOKEN");
      const validToken = /^[0-9a-f]{64}$/;
      if (!configured || !validToken.test(configured))
        return reply({ error: "Scheduled worker unavailable" }, 503);
      const encoder = new TextEncoder();
      if (!validToken.test(workerSecret) ||
          !timingSafeEqual(encoder.encode(workerSecret), encoder.encode(configured)))
        return reply({ error: "Unauthorized worker" }, 401);
      const worker = await admin.rpc("run_authenticated_institution_recycle_sweep", { p_secret: workerSecret });
      if (worker.error) return reply({ error: "Scheduled sweep failed" }, 503);
      if (worker.data !== true) return reply({ error: "Unauthorized worker" }, 401);
      const pending = await admin.rpc("institution_deletion_cleanup", {
        p_actor: null, p_job: null, p_done_files: [], p_run_accounts: false,
      });
      if (pending.error) throw pending.error;
      for (const job of pending.data.slice(0, 3)) {
        try { await runCleanup(admin, null, job.id); } catch { /* The pending job is retried by Cron. */ }
      }
      return reply({ success: true });
    }
    const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return reply({ error: "Sign in required" }, 401);
    const auth = createClient(url, publishable, options);
    const caller = await auth.auth.getUser(token);
    const actor = caller.data.user;
    if (caller.error || !actor?.email || !actor.email_confirmed_at || actor.is_anonymous)
      return reply({ error: "Verified sign-in required" }, 401);
    const profile = await admin.from("profiles").select("role").eq("user_id", actor.id).maybeSingle();
    if (profile.error || profile.data?.role !== "super_admin")
      return reply({ error: "Super administrator access required" }, 403);

    const reader = request.body?.getReader();
    if (!reader) return reply({ error: "Invalid request" }, 400);
    const decoder = new TextDecoder();
    let raw = "", length = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > 16384) {
          await reader.cancel();
          return reply({ error: "Request too large" }, 413);
        }
        raw += decoder.decode(chunk.value, { stream: true });
      }
      raw += decoder.decode();
    } finally {
      reader.releaseLock();
    }
    let body;
    try { body = JSON.parse(raw); } catch { return reply({ error: "Invalid request" }, 400); }
    if (!body || typeof body !== "object" ||
        !["preview", "recycle", "restore", "delete", "pending", "retry"].includes(body.action))
      return reply({ error: "Invalid action" }, 400);

    const cleanup = (job: string | null, files: string[] = [], runAccounts = false) =>
      admin.rpc("institution_deletion_cleanup", {
        p_actor: actor.id, p_job: job, p_done_files: files, p_run_accounts: runAccounts,
      });

    if (body.action === "pending") {
      const result = await cleanup(null);
      if (result.error) throw result.error;
      return reply({ success: true, jobs: result.data });
    }
    if (!uuid.test(body.id || "")) return reply({ error: "Invalid institution or cleanup ID" }, 400);
    if (body.action === "recycle" || body.action === "restore") {
      const result = await admin.rpc(body.action === "recycle" ? "move_institution_to_recycle_bin" : "restore_recycled_institution",
        { p_actor: actor.id, p_id: body.id });
      if (result.error) {
        if (expectedFailures.has(result.error.message)) return reply({ error: result.error.message }, 409);
        throw result.error;
      }
      return reply({ success: true });
    }
    if (body.action === "preview") {
      const result = await admin.rpc("preview_institution_deletion", { p_actor: actor.id, p_id: body.id });
      if (result.error) throw result.error;
      const { name, code, counts, blocked } = result.data;
      return reply({ success: true, name, code, counts, blocked });
    }
    if (typeof body.password !== "string" || !body.password || body.password.length > 256 ||
        typeof body.captchaToken !== "string" || !body.captchaToken || body.captchaToken.length > 4096)
      return reply({ error: "Enter your current password and complete the security check" }, 400);
    const verified = await auth.auth.signInWithPassword({
      email: actor.email, password: body.password, options: { captchaToken: body.captchaToken },
    });
    const sameUser = !verified.error && verified.data.user?.id === actor.id && !!verified.data.session;
    if (!sameUser) return reply({ error: "Password or security check verification failed" }, 403);
    const signedOut = await auth.auth.signOut({ scope: "local" });
    if (signedOut.error) return reply({ error: "Unable to close the verification session" }, 503);

    let job = body.id;
    if (body.action === "delete") {
      const plan = await admin.rpc("preview_institution_deletion", { p_actor: actor.id, p_id: body.id });
      if (plan.error) throw plan.error;
      if (body.code !== plan.data.code) return reply({ error: "Institution code does not match" }, 400);
      if (plan.data.blocked) return reply({ error: "Examinations or student sessions are active" }, 409);
      if (Object.keys(plan.data.counts).some((key) => plan.data.counts[key] !== body.counts?.[key]))
        return reply({ error: "Institution data changed. Review the counts and try again" }, 409);
      const committed = await admin.rpc("commit_institution_deletion", {
        p_actor: actor.id, p_id: body.id, p_code: body.code, p_counts: plan.data.counts, p_files: plan.data.files,
      });
      if (committed.error) {
        const msg = committed.error.message;
        if (expectedFailures.has(msg)) return reply({ error: msg }, 409);
        throw committed.error;
      }
      job = committed.data;
    }

    // The relational deletion is complete. Every successful external operation is checkpointed.
    try {
      return reply({ success: true, job, complete: await runCleanup(admin, actor.id, job) });
    } catch {
      return reply({ success: true, job, complete: false });
    }
  } catch {
    return reply({ error: "Unable to complete the operation. Check pending cleanup before retrying." }, 500);
  }
});
