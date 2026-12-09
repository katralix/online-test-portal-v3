import { generateStudentPassword } from "../_shared/student-password.ts";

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



function validPassword(password: string) {
  return password.length >= 12 &&
    new TextEncoder().encode(password).length <= 72;
}

function studentEmail(recordId: string) {
  return `student.${recordId.toLowerCase()}@students.invalid`;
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
  function reply(data: unknown, status = 200) {
    return new Response(JSON.stringify(data), { status, headers });
  }
  if (origin !== null && !allowedOrigins.has(origin)) {
    return reply({ error: "Origin not allowed" }, 403);
  }
  if (req.method === "OPTIONS") {
    if (origin === null || !allowedOrigins.has(origin)) return reply({ error: "Origin not allowed" }, 403);
    return new Response(null, { status: 204, headers });
  }

  if (req.method !== "POST") {
    return reply({ error: "Method not allowed" }, 405);
  }

  try {

    const url = Deno.env.get("SUPABASE_URL")!;

    const serviceKey =
      JSON.parse(
        Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"
      ).default ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    const publicKey =
      JSON.parse(
        Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}"
      ).default ||
      Deno.env.get("SUPABASE_ANON_KEY");

    if (!url || !serviceKey || !publicKey) {
      return reply({
        error: "Server configuration unavailable",
      }, 500);
    }

    const authorization =
      req.headers.get("Authorization") || "";

    if (!authorization.startsWith("Bearer ")) {
      return reply({ error: "Login required" }, 401);
    }

    const token = authorization.slice(7);

    const authClient = createClient(url, publicKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    const admin = createClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });

    // Verify administrator identity.

    const { data: authData, error: authError } =
      await authClient.auth.getUser(token);

    if (authError || !authData.user) {
      return reply({ error: "Invalid login" }, 401);
    }

    const { data: profile, error: profileError } =
      await admin
        .from("profiles")
        .select("role, school_id")
        .eq("user_id", authData.user.id)
        .single();

    if (
      profileError ||
      !profile ||
      profile.role !== "school_admin" ||
      !profile.school_id
    ) {
      return reply({
        error: "School administrator access required",
      }, 403);
    }

    const { data: school, error: schoolError } =
      await admin
        .from("schools")
        .select("id, active")
        .eq("id", profile.school_id)
        .single();

    if (schoolError || !school?.active) {
      return reply({
        error: "School account is inactive",
      }, 403);
    }

    const input = await readBody(req, 10000);
    if (input.status) return reply({ error: input.status === 413 ? "Request too large" : "Invalid request" }, input.status);
    const raw = input.raw;

    let body;

    try {
      body = JSON.parse(raw);
    } catch {
      return reply({ error: "Invalid request" }, 400);
    }

    if (!body || typeof body !== "object" ||
        Array.isArray(body)) {
      return reply({ error: "Invalid request" }, 400);
    }

    const action = String(body.action || "");

    if(action==="list_reset_requests"){
      const {data,error}=await admin.from("student_password_reset_requests").select("student_record_id,requested_at,students!inner(student_id,full_name,school_standard,school_id,active)").eq("students.school_id",profile.school_id).eq("students.active",true).is("resolved_at",null).order("requested_at",{ascending:true}).limit(200);
      if(error)return reply({error:"Unable to load requests"},500);
      return reply({success:true,requests:data});
    }

    const studentRecordId = String(
      body.student_record_id || ""
    );

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(studentRecordId)
    ) {
      return reply({
        error: "Invalid student record",
      }, 400);
    }

    // Restrict access to the administrator's school.

    const { data: student, error: studentError } =
      await admin
        .from("students")
        .select(
          "id, school_id, student_id, full_name, active"
        )
        .eq("id", studentRecordId)
        .eq("school_id", profile.school_id)
        .maybeSingle();

    if (studentError || !student) {
      return reply({
        error: "Student not found",
      }, 404);
    }

    const { data: account, error: accountError } =
      await admin
        .from("student_accounts")
        .select("user_id, active, created_at")
        .eq("student_record_id", student.id)
        .maybeSingle();

    if (accountError) {
      return reply({
        error: "Unable to load student account",
      }, 500);
    }

    // Protect administrator and public candidate accounts.

    if (account) {

      const { data: protectedProfile, error: protectedError } =
        await admin
          .from("profiles")
          .select("user_id")
          .eq("user_id", account.user_id)
          .maybeSingle();

      const { data: publicCandidate, error: candidateError } =
        await admin
          .from("public_candidates")
          .select("user_id")
          .eq("user_id", account.user_id)
          .maybeSingle();

      if (
        protectedError ||
        candidateError ||
        protectedProfile ||
        publicCandidate
      ) {
        return reply({
          error: "Account cannot be managed here",
        }, 403);
      }
    }

    if(action==="performance"){
      if(!account)return reply({success:true,history:[]});
      const history=[];
      for(let offset=0;;offset+=200){
        const {data,error}=await admin.from("exam_sessions").select("id,test_id,submitted_at,score,correct,wrong,unanswered,marks_per_question").eq("school_id",profile.school_id).eq("verified_student_user_id",account.user_id).not("submitted_at","is",null).not("score","is",null).order("submitted_at",{ascending:false}).order("id").range(offset,offset+199);
        if(error)return reply({error:"Unable to load performance"},500);
        history.push(...(data||[]));
        if(!data||data.length<200)break;
      }
      return reply({success:true,history});
    }

    // ACTION 1: Get account information.

    if (action === "status") {

      if (!account) {
        return reply({
          success: true,
          exists: false,
          suggested_email: studentEmail(student.id),
        });
      }

      const { data, error } =
        await admin.auth.admin.getUserById(
          account.user_id
        );

      if (error || !data.user) {
        return reply({
          error: "Unable to retrieve account",
        }, 500);
      }

      return reply({
        success: true,
        exists: true,
        email: data.user.email,
        login_identifier: data.user.email,
        active: account.active,
        created_at: account.created_at,
        last_sign_in_at: data.user.last_sign_in_at,
        institutional:
          data.user.email === studentEmail(student.id),
      });
    }

    // ACTION 2: Create institutional student account.

    if (action === "create") {

      if (!student.active) {
        return reply({
          error: "Activate the student first",
        }, 400);
      }

      if (account) {
        return reply({
          error: "Student already has an account",
        }, 409);
      }

      // Never confirm an arbitrary real email address.

      const email = studentEmail(student.id);

      const automatic = body.generate_password === true && body.password === undefined;
      const password = automatic ? generateStudentPassword() :
        typeof body.password === "string" ? body.password : "";

      if (!automatic && !validPassword(password)) {
        return reply({
          error:
            "Password must contain at least 12 characters and no more than 72 bytes",
        }, 400);
      }

      const { data: created, error: createError } =
        await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          app_metadata: {
            account_type: "student",
            login_type: "institutional",
            must_change_password: false,
          },
        });

      if (createError || !created.user) {
        return reply({
          error:
            "Institutional account creation failed",
        }, 400);
      }

      const { error: linkError } =
        await admin
          .from("student_accounts")
          .insert({
            user_id: created.user.id,
            student_record_id: student.id,
            active: true,
          });

      if (linkError) {

        const rollback =
          await admin.auth.admin.deleteUser(
            created.user.id
          );

        if (rollback.error) {
          console.error("Account cleanup required");
        }

        return reply({
          error: "Unable to link student account",
        }, 500);
      }

      return reply({
        success: true,
        email,
        login_identifier: email,
        ...(automatic ? { password } : {}),
        message: "Institutional student account created",
      });
    }

    // Remaining actions require an existing account.

    if (!account) {
      return reply({
        error: "Student account does not exist",
      }, 404);
    }

    if(action==="resolve_reset_request"){
      if(!student.active||!account.active)return reply({error:"Account inactive"},400);
      const {data:pending,error:pendingError}=await admin.from("student_password_reset_requests").select("requested_at").eq("student_record_id",student.id).is("resolved_at",null).maybeSingle();
      if(pendingError||!pending)return reply({error:"No pending request"},409);
      const password = generateStudentPassword();
      const {error:resetError}=await admin.auth.admin.updateUserById(account.user_id,{password,app_metadata:{must_change_password: false}});
      if(resetError)return reply({error:"Password reset failed"},400);
      const {error:resolveError}=await admin.from("student_password_reset_requests").update({resolved_at:new Date().toISOString(),resolved_by:authData.user.id}).eq("student_record_id",student.id).eq("requested_at",pending.requested_at).is("resolved_at",null);
      return reply({success:true,password,student_id:student.student_id,student_name:student.full_name,warning:resolveError?"Password changed but request status could not be saved.":null});
    }

    // ACTION 3: Reset password.

    if (action === "reset_password") {

      const automatic = body.generate_password === true && body.password === undefined;
      const password = automatic ? generateStudentPassword() :
        typeof body.password === "string" ? body.password : "";

      if (!automatic && !validPassword(password)) {
        return reply({
          error:
            "Password must contain at least 12 characters and no more than 72 bytes",
        }, 400);
      }

      const { error } =
        await admin.auth.admin.updateUserById(
          account.user_id,
          { password, app_metadata:{must_change_password: false} }
        );

      if (error) {
        return reply({
          error: "Password reset failed",
        }, 400);
      }

      return reply({
        success: true,
        ...(automatic ? { password } : {}),
        message: "Password updated",
      });
    }

    // ACTION 4: Activate or deactivate account.

    if (action === "set_active") {

      if (typeof body.active !== "boolean") {
        return reply({
          error: "Invalid account status",
        }, 400);
      }

      if (body.active && !student.active) {
        return reply({
          error: "Activate the student first",
        }, 400);
      }

      const { error } = await admin
        .from("student_accounts")
        .update({ active: body.active })
        .eq("student_record_id", student.id)
        .eq("user_id", account.user_id);

      if (error) {
        return reply({
          error: "Account status update failed",
        }, 500);
      }

      return reply({
        success: true,
        message: body.active
          ? "Account activated"
          : "Account deactivated",
      });
    }

    return reply({
      error: "Unknown action",
    }, 400);

  } catch {
    return reply({
      error: "Unexpected server error",
    }, 500);
  }
});
