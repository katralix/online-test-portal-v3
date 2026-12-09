import { administratorPasswordRequirements, isValidAdministratorPassword } from "../_shared/administrator-password.ts";

import { createClient } from "npm:@supabase/supabase-js@2.120.0";

// Phase A: bounded streaming JSON input; no database or auth changes.
async function readBody(req: Request, limit: number): Promise<{raw: string; status: 0 | 400 | 413}> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) {
    void req.body?.cancel().catch(() => {});
    return { raw: "", status: 413 };
  }
  if (!req.body) return { raw: "", status: 400 };
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let raw = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        return { raw: "", status: 413 };
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    return { raw, status: 0 };
  } catch {
    return { raw: "", status: 400 };
  } finally {
    reader.releaseLock();
  }
}



Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const allowedOrigins = new Set(["https://katralix.pages.dev", "https://feature-institution-types.katralix.pages.dev"]);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (origin !== null && allowedOrigins.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  function respond(data: unknown, status = 200) {
    return new Response(JSON.stringify(data), { status, headers });
  }
  if (origin !== null && !allowedOrigins.has(origin)) {
    return respond({ error: "Origin not allowed" }, 403);
  }
  if (req.method === "OPTIONS") {
    if (origin === null || !allowedOrigins.has(origin)) return respond({ error: "Origin not allowed" }, 403);
    return new Response(null, { status: 204, headers });
  }

  if (req.method !== "POST") {
    return respond({ error: "Method not allowed" }, 405);
  }

  const authHeader = req.headers.get("Authorization");

  if (!authHeader?.startsWith("Bearer ")) {
    return respond({ error: "Please log in first." }, 401);
  }

  const token = authHeader.replace("Bearer ", "");

  try {
    const url = Deno.env.get("SUPABASE_URL")!;

    const publishableKeys = JSON.parse(
      Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}"
    );

    const secretKeys = JSON.parse(
      Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"
    );

    const publishableKey =
      publishableKeys.default ?? Deno.env.get("SUPABASE_ANON_KEY");

    const secretKey =
      secretKeys.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!publishableKey || !secretKey) {
      throw new Error("Supabase server keys are unavailable.");
    }

    // Verify the signed-in caller.
    const authClient = createClient(url, publishableKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const { data: userData, error: userError } =
      await authClient.auth.getUser(token);

    if (userError || !userData.user) {
      return respond({ error: "Invalid login session." }, 401);
    }

    // Server-side administrative client.
    const admin = createClient(url, secretKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    // Verify that the caller is the Super Admin.
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("role")
      .eq("user_id", userData.user.id)
      .maybeSingle();

    if (profileError || profile?.role !== "super_admin") {
      return respond({ error: "Super Admin access required." }, 403);
    }

    const input = await readBody(req, 16384);
    if (input.status) return respond({ error: input.status === 413 ? "Request too large" : "Invalid request" }, input.status);
    let body;
    try { body = JSON.parse(input.raw); } catch { return respond({ error: "Invalid request" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return respond({ error: "Invalid request" }, 400);

    const institutionType = body.institution_type ?? "school";
    if (!["school", "coaching", "others"].includes(institutionType)) {
      return respond({ error: "Invalid institution type." }, 400);
    }
    const schoolName = String(body.school_name ?? "").trim();
    const schoolCode = String(body.school_code ?? "").trim().toUpperCase();
    const adminName = String(body.admin_name ?? "").trim();
    const adminEmail = String(body.admin_email ?? "").trim().toLowerCase();
    const adminPassword = String(body.admin_password ?? "");
    const schoolEmail = String(body.school_email ?? "").trim();
    const schoolPhone = String(body.school_phone ?? "").trim();
    const schoolAddress = String(body.school_address ?? "").trim();

    if (!schoolName || !schoolCode || !adminName || !adminEmail || !adminPassword) {
      return respond({
        error: "School name, school code, administrator name, email and password are required."
      }, 400);
    }

    if (!/^[A-Z0-9_-]{3,20}$/.test(schoolCode)) {
      return respond({
        error: "School code must be 3–20 characters using letters, numbers, _ or -."
      }, 400);
    }

    if (!isValidAdministratorPassword(adminPassword)) {
      return respond({
        error: administratorPasswordRequirements
      }, 400);
    }

    // Create the school.
    const { data: school, error: schoolError } = await admin
      .from("schools")
      .insert({
        name: schoolName,
        code: schoolCode,
        institution_type: institutionType,
        email: schoolEmail || null,
        phone: schoolPhone || null,
        address: schoolAddress || null,
        active: true,
      })
      .select("id, name, code, institution_type")
      .single();

    if (schoolError) {
      return respond({
        error: "Could not create school. Check whether the school code already exists.",

      }, 400);
    }

    // Create the school administrator's Auth account.
    const { data: newUser, error: createUserError } =
      await admin.auth.admin.createUser({
        email: adminEmail,
        password: adminPassword,
        email_confirm: true,
        user_metadata: { full_name: adminName },
      });

    if (createUserError || !newUser.user) {
      await admin.from("schools").delete().eq("id", school.id);

      return respond({
        error: createUserError?.code === "weak_password" ? administratorPasswordRequirements :
          createUserError?.code === "email_exists" ? "This administrator email is already registered." : "Could not create administrator account.",

      }, 400);
    }

    // Assign the administrator to this school.
    const { error: insertProfileError } = await admin
      .from("profiles")
      .insert({
        user_id: newUser.user.id,
        full_name: adminName,
        role: "school_admin",
        school_id: school.id,
      });

    if (insertProfileError) {
      await admin.auth.admin.deleteUser(newUser.user.id);
      await admin.from("schools").delete().eq("id", school.id);

      return respond({
        error: "Administrator profile creation failed. Contact support to verify cleanup.",

      }, 500);
    }

    return respond({
      success: true,
      message: "School and administrator created successfully.",
      school: school,
      administrator: {
        name: adminName,
        email: adminEmail,
      },
    });

  } catch (error) {
    console.error("create-school-admin request failed");
    return respond({
      error: "Unexpected server error.",
    }, 500);
  }
});
