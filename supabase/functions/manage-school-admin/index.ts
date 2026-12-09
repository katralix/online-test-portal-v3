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



class PublicError extends Error {}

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
  function response(data: unknown, status = 200) {
    return new Response(JSON.stringify(data), { status, headers });
  }
  if (origin !== null && !allowedOrigins.has(origin)) {
    return response({ error: "Origin not allowed" }, 403);
  }
  if (req.method === "OPTIONS") {
    if (origin === null || !allowedOrigins.has(origin)) return response({ error: "Origin not allowed" }, 403);
    return new Response(null, { status: 204, headers });
  }

  if (req.method !== "POST") {
    return response({
      error: "Method not allowed"
    }, 405);
  }

  try {

    const supabaseUrl =
      Deno.env.get("SUPABASE_URL") ?? "";

    const publishableKey =
      JSON.parse(
        Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}"
      ).default ??
      Deno.env.get("SUPABASE_ANON_KEY") ?? "";

    const serviceKey =
      JSON.parse(
        Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"
      ).default ??
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !publishableKey || !serviceKey) {
      return response({ error: "Unexpected server error" }, 500);
    }

    const authorization =
      req.headers.get("Authorization") ?? "";

    if (!authorization.startsWith("Bearer ")) {
      return response({
        error: "Authentication required"
      }, 401);
    }

    const token = authorization.slice(7);

    const authClient = createClient(
      supabaseUrl,
      publishableKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false
        }
      }
    );

    const admin = createClient(
      supabaseUrl,
      serviceKey,
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false
        }
      }
    );

    // Verify the logged-in user

    const { data: authData, error: authError } =
      await authClient.auth.getUser(token);

    if (authError || !authData.user) {
      return response({
        error: "Invalid login session"
      }, 401);
    }

    // Verify Super Admin role

    const { data: profile, error: profileError } =
      await admin
        .from("profiles")
        .select("role")
        .eq("user_id", authData.user.id)
        .single();

    if (profileError || profile?.role !== "super_admin") {
      return response({
        error: "Super administrator access required"
      }, 403);
    }

    const input = await readBody(req, 16384);
    if (input.status) return response({ error: input.status === 413 ? "Request too large" : "Invalid request" }, input.status);
    let body;
    try { body = JSON.parse(input.raw); } catch { return response({ error: "Invalid request" }, 400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return response({ error: "Invalid request" }, 400);

    const action = String(body.action ?? "");

    const uuidPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


    // ==========================================
    // ADD AN ADMINISTRATOR TO AN EXISTING SCHOOL
    // ==========================================

    if (action === "add_admin") {

      const schoolId =
        String(body.school_id ?? "").trim();

      const fullName =
        String(body.full_name ?? "").trim();

      const email =
        String(body.email ?? "").trim().toLowerCase();

      const password =
        String(body.password ?? "");

      if (!uuidPattern.test(schoolId)) {
        throw new PublicError("Invalid school ID");
      }

      if (!fullName || fullName.length > 150) {
        throw new PublicError("Enter a valid administrator name");
      }

      if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        || email.length > 254
      ) {
        throw new PublicError("Enter a valid email address");
      }

      if (!isValidAdministratorPassword(password)) {
        throw new PublicError(
          administratorPasswordRequirements
        );
      }

      const { data: school, error: schoolError } =
        await admin
          .from("schools")
          .select("id, name, active")
          .eq("id", schoolId)
          .single();

      if (schoolError || !school) {
        throw new PublicError("School not found");
      }

      if (!school.active) {
        throw new PublicError(
          "Activate the school before adding administrators"
        );
      }

      const { data: newUser, error: userError } =
        await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: {
            full_name: fullName
          }
        });

      if (userError || !newUser.user) {
        throw new PublicError(
          userError?.code === "weak_password" ? administratorPasswordRequirements :
          userError?.code === "email_exists" ? "This administrator email is already registered." : "Unable to create account"
        );
      }

      const { error: insertError } =
        await admin
          .from("profiles")
          .insert({
            user_id: newUser.user.id,
            full_name: fullName,
            role: "school_admin",
            school_id: schoolId
          });

      if (insertError) {

        const rollback =
          await admin.auth.admin.deleteUser(
            newUser.user.id
          );

        if (rollback.error) {
          console.error("Account rollback failed");
          throw new PublicError(
            "Account setup failed. Manual cleanup required."
          );
        }

        throw new PublicError("Unable to assign administrator profile");
      }

      return response({
        success: true,
        message: "Administrator created successfully",
        administrator: {
          user_id: newUser.user.id,
          full_name: fullName,
          email,
          school_id: schoolId,
          school_name: school.name
        }
      });

    }


    // ==========================================
    // LIST SCHOOL ADMINISTRATORS
    // ==========================================

    if (action === "list_admins") {

      const schoolId =
        String(body.school_id ?? "").trim();

      if (!uuidPattern.test(schoolId)) {
        throw new PublicError("Invalid school ID");
      }

      const administrators = [];

      let offset = 0;

      while (true) {

        const { data, error } =
          await admin
            .from("profiles")
            .select("user_id, full_name, school_id")
            .eq("role", "school_admin")
            .eq("school_id", schoolId)
            .order("user_id")
            .range(offset, offset + 99);

        if (error) {
          throw new PublicError("Unable to complete administrator operation");
        }

        for (const item of data ?? []) {

          const { data: userData, error: userError } =
            await admin.auth.admin.getUserById(
              item.user_id
            );

          administrators.push({
            user_id: item.user_id,
            full_name: item.full_name,
            school_id: item.school_id,
            email: userError
              ? null
              : userData.user?.email ?? null,

            last_sign_in_at: userError
              ? null
              : userData.user?.last_sign_in_at ?? null
          });

        }

        if (!data || data.length < 100) {
          break;
        }

        offset += 100;

      }

      return response({
        success: true,
        administrators
      });

    }


    // ==========================================
    // RESET SCHOOL ADMINISTRATOR PASSWORD
    // ==========================================

    if (action === "reset_password") {

      const userId =
        String(body.user_id ?? "").trim();

      const password =
        String(body.password ?? "");

      if (!uuidPattern.test(userId)) {
        throw new PublicError("Invalid administrator ID");
      }

      if (!isValidAdministratorPassword(password)) {
        throw new PublicError(
          administratorPasswordRequirements
        );
      }

      const { data: target, error: targetError } =
        await admin
          .from("profiles")
          .select("user_id, role, school_id")
          .eq("user_id", userId)
          .single();

      if (
        targetError ||
        !target ||
        target.role !== "school_admin"
      ) {
        return response({
          error: "Only school administrator accounts can be reset"
        }, 403);
      }

      const { error } =
        await admin.auth.admin.updateUserById(
          userId,
          { password }
        );

      if (error) {
        throw new PublicError(error.code === "weak_password" ? administratorPasswordRequirements : "Unable to complete administrator operation");
      }

      return response({
        success: true,
        message: "Administrator password updated successfully"
      });

    }


    // ==========================================
    // UPDATE ADMINISTRATOR NAME
    // ==========================================

    if (action === "update_admin_name") {

      const userId =
        String(body.user_id ?? "").trim();

      const fullName =
        String(body.full_name ?? "").trim();

      if (!uuidPattern.test(userId)) {
        throw new PublicError("Invalid administrator ID");
      }

      if (!fullName || fullName.length > 150) {
        throw new PublicError("Enter a valid administrator name");
      }

      const { data, error } =
        await admin
          .from("profiles")
          .update({
            full_name: fullName
          })
          .eq("user_id", userId)
          .eq("role", "school_admin")
          .select("user_id")
          .single();

      if (error || !data) {
        throw new PublicError(
          "Unable to update school administrator"
        );
      }

      return response({
        success: true,
        message: "Administrator name updated"
      });

    }

    return response({
      error: "Unsupported action"
    }, 400);

  } catch (error) {

    return response({
      error: error instanceof PublicError
        ? error.message
        : "Unexpected server error"
    }, error instanceof PublicError ? 400 : 500);

  }

});
