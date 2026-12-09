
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



const url = Deno.env.get("SUPABASE_URL")!;

const keys = JSON.parse(
  Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}"
);

const secret =
  keys.default ??
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const db = createClient(url, secret!, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

async function hashToken(token: string) {
  const bytes = new TextEncoder().encode(token);

  const hash = await crypto.subtle.digest(
    "SHA-256",
    bytes
  );

  return Array.from(new Uint8Array(hash))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function publicQuestions(questions: any[]) {
  return questions.map(q => ({
    id: q.id,
    question_no: q.question_no,
    question: q.question,
    options: q.options,
    has_image: typeof q.image_data === "string" && !!q.image_data,
    table_data: q.table_data ?? null,
  }));
}

function cleanAnswers(input: any, questions: any[]) {
  const result: Record<string, string> = {};

  if (!input || typeof input !== "object") {
    return result;
  }

  for (const q of questions) {
    const value = input[q.id];

    if (["A", "B", "C", "D"].includes(value)) {
      result[q.id] = value;
    }
  }

  return result;
}

async function identity(req: Request) {
  const token = req.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return null;
  const {data:{user},error} = await db.auth.getUser(token);
  if(error || !user || !user.email_confirmed_at || user.is_anonymous || user.app_metadata?.must_change_password===true) return null;
  const {data,error: e} = await db.rpc("candidate_identity_v3", {p_user_id:user.id});
  if(e) throw e;
  return data;
}
Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const allowedOrigins = new Set(["https://selvatamilan006-boop.github.io", "https://katralix.pages.dev", "https://feature-institution-types.katralix.pages.dev"]);
  const originAllowed = origin !== null && allowedOrigins.has(origin);
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (originAllowed) headers["Access-Control-Allow-Origin"] = origin;
  function reply(data: unknown, status = 200) {
    return new Response(JSON.stringify(data), { status, headers });
  }
  if (origin !== null && !originAllowed) {
    return reply({ error: "Origin not allowed" }, 403);
  }
  if (req.method === "OPTIONS") {
    if (!originAllowed) return reply({ error: "Origin not allowed" }, 403);
    return new Response(null, { status: 204, headers });
  }

  if (req.method !== "POST") {
    return reply({
      error: "Method not allowed",
    }, 405);
  }

  try {

    const input = await readBody(req, 200000);
    if (input.status) return reply({ error: input.status === 413 ? "Request too large" : "Invalid request" }, input.status);
    const raw = input.raw;

    let body;

    try {
      body = JSON.parse(raw);
    } catch {
      return reply({
        error: "Invalid request",
      }, 400);
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) return reply({error:"Invalid request"},400);
    const action = body.action;

    // EXAMINATION DETAILS AND START

    if (action === "details" || action === "start") {

      const schoolCode = String(
        body.school_code ?? ""
      ).trim().toUpperCase();

      const testSlug = String(
        body.test_slug ?? ""
      ).trim();

      if (!schoolCode || !testSlug) {
        return reply({
          error: "Invalid examination link",
        }, 400);
      }

      const { data: school, error: schoolError } =
        await db.from("schools")
          .select("id,name,code,logo_url,active,institution_type")
          .eq("code", schoolCode)
          .eq("active", true)
          .maybeSingle();

      if (schoolError || !school) {
        return reply({
          error: "School is unavailable",
        }, 404);
      }

      const { data: test, error: testError } =
        await db.from("tests")
          .select(
            "id,title,slug,school_standard,section,minutes,marks,negative,start_at,published,access_type,tamil_option_labels,instruction_language,instructions_en,instructions_ta,custom_fields"
          )
          .eq("school_id", school.id)
          .eq("slug", testSlug)
          .eq("published", true)
          .maybeSingle();

      if (testError || !test) {
        return reply({
          error: "Examination is not available",
        }, 404);
      }

      const candidate = test.access_type === "legacy" ? null : await identity(req);
      if(test.access_type !== "legacy" && (!candidate || (test.access_type === "private" && (candidate.account_type !== "institutional" || candidate.school_id !== school.id)))) return reply({error:"Eligible candidate login required"},403);      // Class and section eligibility for private exams
      let batchName: string | null = null;
      if (test.access_type === "private") {
        const { data: account, error: accountError } =
          await db.from("student_accounts")
            .select("student_record_id")
            .eq("user_id", candidate.user_id)
            .eq("active", true)
            .maybeSingle();

        if (accountError) throw accountError;

        if (!account) {
          return reply({
            error: "Student account unavailable"
          }, 403);
        }

        const { data: student, error: studentError } =
          await db.from("students")
            .select("school_standard,section,batch_id")
            .eq("id", account.student_record_id)
            .eq("school_id", school.id)
            .eq("active", true)
            .maybeSingle();

        if (studentError) throw studentError;

        if (!student) {
          return reply({
            error: "Student record unavailable"
          }, 403);
        }

        if (school.institution_type === "coaching" || school.institution_type === "others") {
          // Private examinations are assigned to one or more batches.
          // The assignment is verified on the server for BOTH details and start.
          // An unassigned student or an exam with zero assignments fails closed.
          if (!student.batch_id) {
            return reply({ error: "This examination is not assigned to your batch" }, 403);
          }
          const { data: assigned, error: assignmentError } =
            await db.from("exam_batches")
              .select("batch_id")
              .eq("school_id", school.id)
              .eq("test_id", test.id)
              .eq("batch_id", student.batch_id)
              .maybeSingle();
          if (assignmentError) throw assignmentError;
          if (!assigned) {
            return reply({ error: "This examination is not assigned to your batch" }, 403);
          }
          const batch = await db.from("institution_batches").select("name")
            .eq("school_id", school.id).eq("id", student.batch_id).maybeSingle();
          if (!batch.error) batchName = batch.data?.name || null;
        } else {
        const normalizeClass = (value: unknown) =>
          String(value ?? "")
            .trim()
            .toLowerCase()
            .replace(/^class\s*/, "")
            .replace(/(st|nd|rd|th)?\s*(standard|std)?$/, "")
            .trim();

        const normalizeSection = (value: unknown) =>
          String(value ?? "").trim().toUpperCase();

        const examClass = normalizeClass(test.school_standard);
        const studentClass = normalizeClass(student.school_standard);

        const examSection = normalizeSection(test.section);
        const studentSection = normalizeSection(student.section);

        if (examClass && examClass !== studentClass) {
          return reply({
            error: "This examination is not assigned to your class"
          }, 403);
        }

        if (examSection && examSection !== studentSection) {
          return reply({
            error: "This examination is not assigned to your section"
          }, 403);
        }
        }

      }
      const { count, error: countError } =
        await db.from("questions")
          .select("id", {
            count: "exact",
            head: true,
          })
          .eq("test_id", test.id)
          .eq("school_id", school.id);

      if (countError) {
        throw countError;
      }

      const now = Date.now();

      const startTime = test.start_at
        ? new Date(test.start_at).getTime()
        : null;

      const duration =
        Number(test.minutes) * 60 * 1000;

      if (
        !Number.isFinite(duration) ||
        duration <= 0
      ) {
        return reply({
          error: "Invalid examination duration",
        }, 400);
      }

      const scheduledEnd = startTime !== null
        ? startTime + duration
        : null;

      const examStatus =
        startTime !== null && now < startTime
          ? "waiting"
          : scheduledEnd !== null &&
              now >= scheduledEnd
          ? "closed"
          : "open";

      const details = {
        school: {
          name: school.name,
          code: school.code,
          logo_url: school.logo_url,
          institution_type: school.institution_type,
        },
        test: {
          title: test.title,
          standard: test.school_standard,
          section: test.section,
          batch_name: batchName,
          minutes: test.minutes,
          marks: test.marks,
          negative: test.negative,
          start_at: test.start_at,
          total_questions: count ?? 0,
          tamil_option_labels:test.tamil_option_labels===true,
          instruction_language:test.instruction_language,
          instructions_en:test.instructions_en,
          instructions_ta:test.instructions_ta,
          custom_fields:test.custom_fields,
        },
        access_type: test.access_type,
        candidate: candidate ? {name:candidate.name,student_id:candidate.student_id} : null,
        exam_status: examStatus,
        server_time: new Date().toISOString(),
        scheduled_end: scheduledEnd !== null
          ? new Date(scheduledEnd).toISOString()
          : null,
      };

      if (action === "details") {
        return reply(details);
      }

      if (examStatus !== "open") {
        return reply({
          error: examStatus === "waiting"
            ? "Examination has not started"
            : "Examination has ended",
          ...details,
        }, 403);
      }

      const studentName = candidate ? candidate.name : String(
        body.student_name ?? ""
      ).trim();

      const studentId = candidate ? candidate.student_id : String(
        body.student_id ?? ""
      ).trim();

      if (
        !studentName ||
        !studentId ||
        studentName.length > (candidate ? 150 : 120) ||
        studentId.length > (candidate ? 100 : 60)
      ) {
        return reply({
          error: "Enter a valid student name and ID",
        }, 400);
      }

      const fields = test.custom_fields ?? [];
      const input = body.custom_responses ?? {};
      if (!input || typeof input !== "object" || Array.isArray(input)) return reply({error:"Invalid registration responses"},400);
      const responses: Record<string,string> = Object.create(null);
      if (!Array.isArray(fields) || fields.length > 20) return reply({error:"Invalid exam configuration"},500);
      for (const field of fields) {
        if (!field || typeof field.key !== "string" || !/^[a-f0-9-]{36}$/i.test(field.key) || !["text","number","dropdown"].includes(field.type)) return reply({error:"Invalid exam configuration"},500);
        const value = Object.hasOwn(input,field.key) ? input[field.key] : "";
        if(typeof value !== "string" || value.length > 500) return reply({error:"Invalid registration response"},400);
        const v = value.trim();
        if(field.required && !v) return reply({error:"Complete all required registration fields"},400);
        if(v && field.type === "number" && !Number.isFinite(Number(v))) return reply({error:"Enter a valid number"},400);
        if(v && field.type === "dropdown" && (!Array.isArray(field.choices) || !field.choices.includes(v))) return reply({error:"Select a valid choice"},400);
        responses[field.key]=v;
      }
      if(Object.keys(input).some(k=>!Object.hasOwn(responses,k))) return reply({error:"Unknown registration field"},400);
      const { data: questions, error: qError } =
        await db.from("questions")
          .select(
            "id,question_no,question,options,answer,image_data,table_data"
          )
          .eq("test_id", test.id)
          .eq("school_id", school.id)
          .order("question_no");

      if (qError) {
        throw qError;
      }

      if (!questions?.length) {
        return reply({
          error: "No questions are available",
        }, 400);
      }

      const token =
        crypto.randomUUID() +
        crypto.randomUUID();

      const tokenHash = await hashToken(token);

      const startedAt = Date.now();

      const deadline =
        scheduledEnd ?? startedAt + duration;

      if (deadline <= startedAt) {
        return reply({
          error: "Examination has ended",
        }, 403);
      }

      const { data: session, error: sessionError } =
        await db.from("exam_sessions")
          .insert({
            school_id: school.id,
            test_id: test.id,
            student_name: studentName,
            student_id: studentId,
            verified_student_user_id: candidate?.account_type === "institutional" ? candidate.user_id : null,
            verified_public_user_id: candidate?.account_type === "public" ? candidate.user_id : null,
            custom_responses: responses,
            token_hash: tokenHash,
            started_at:
              new Date(startedAt).toISOString(),
            deadline_at:
              new Date(deadline).toISOString(),
            question_snapshot: questions,
            marks_per_question: test.marks,
            negative_marks: test.negative,
            unanswered: questions.length,
            status: "in_progress",
          })
          .select("deadline_at")
          .single();

      if (sessionError) {

        if (sessionError.code === "23505") {
          return reply({
            error:
              "This student ID already has an examination attempt",
          }, 409);
        }

        throw sessionError;
      }

      return reply({
        success: true,
        ...details,
        server_time: new Date().toISOString(),
        token,
        student_name: studentName,
        student_id: studentId,
        deadline_at: session.deadline_at,
        questions: publicQuestions(questions),
        answers: {},
      });
    }

    // EXISTING EXAMINATION SESSION

    if (
      action === "legacy_sheet" ||
      action === "resume" ||
      action === "image" ||
      action === "save" ||
      action === "submit"
    ) {

      const token = String(body.token ?? "");

      if (token.length !== 72) {
        return reply({
          error: "Invalid examination session",
        }, 401);
      }

      const tokenHash = await hashToken(token);

      const { data: session, error } =
        await db.from("exam_sessions")
          .select("*")
          .eq("token_hash", tokenHash)
          .maybeSingle();

      if (error || !session) {
        return reply({
          error: "Examination session not found",
        }, 404);
      }

      if(session.verified_student_user_id || session.verified_public_user_id) {
        const candidate = await identity(req);
        if(!candidate || candidate.user_id !== (session.verified_student_user_id || session.verified_public_user_id)) return reply({error:"Session owner login required"},403);
      }
      if(action==="legacy_sheet"){
        if(session.verified_student_user_id||session.verified_public_user_id||session.status!=="submitted")return reply({error:"Answer sheet unavailable"},403);
        const {data:t,error:te}=await db.from("tests").select("title,access_type,release_answer_sheet,tamil_option_labels").eq("id",session.test_id).eq("school_id",session.school_id).maybeSingle();
        const {data:school,error:se}=await db.from("schools").select("name,active").eq("id",session.school_id).maybeSingle();
        if(te||se||!school?.active||t?.access_type!=="legacy"||t.release_answer_sheet!==true)return reply({error:"Answer sheet unavailable"},403);
        const {data:rows,error:qe}=await db.from("questions").select("id,explanation").eq("test_id",session.test_id).eq("school_id",session.school_id);
        if(qe)throw qe;
        const explanations=new Map((rows||[]).map(q=>[q.id,q.explanation]));
        const sheetQuestions = [];
        for (const q of session.question_snapshot) {
          const path = q.image_data;
          let image_url: string | null = null;
          const has_image = typeof path === "string" && !!path;
          if (has_image && path.startsWith(session.school_id+"/"+session.test_id+"/") && path.split("/").length===3 && /^[a-f0-9-]+\.(png|jpg|webp)$/i.test(path.split("/")[2])) {
            const {data,error} = await db.storage.from("question-images").createSignedUrl(path,120);
            if (!error && data) image_url = data.signedUrl;
          }
          const selected = session.answers?.[q.id];
          sheetQuestions.push({number:q.question_no,question:q.question,table_data:q.table_data??null,options:q.options,correct:q.answer,selected,marks:selected===q.answer?session.marks_per_question:["A","B","C","D"].includes(selected)?-session.negative_marks:0,explanation:explanations.get(q.id)||"",has_image,image_url});
        }
        return reply({title:t.title,school:school.name,name:session.student_name,student_id:session.student_id,score:session.score,tamil_option_labels:t.tamil_option_labels,questions:sheetQuestions});
      }
      const expired =
        Date.now() >=
        new Date(session.deadline_at).getTime();

      if(action === "image") {
        if(expired || session.status !== "in_progress") return reply({error:"Examination has ended"},403);
        const q = session.question_snapshot.find((q:any)=>q.id===body.question_id);
        const path = q?.image_data;
        if(typeof path !== "string" || !path.startsWith(session.school_id+"/"+session.test_id+"/") || !/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(path.split("/")[2]||"") || path.split("/").length!==3) return reply({error:"Image unavailable"},404);
        const ttl = Math.min(120,Math.floor((new Date(session.deadline_at).getTime()-Date.now())/1000));
        if(ttl<1)return reply({error:"Examination has ended"},403);
        const {data,error} = await db.storage.from("question-images").createSignedUrl(path,ttl);
        if(error || !data)return reply({error:"Image unavailable"},404);
        return reply({success:true,image_url:data.signedUrl,server_time:new Date().toISOString()});
      }
      // FINAL EVALUATION

      if (
        action === "submit" ||
        expired ||
        session.status === "submitted"
      ) {

        const answers =
          action === "submit" && !expired
            ? cleanAnswers(
                body.answers,
                session.question_snapshot
              )
            : session.answers;

        const { data: result, error: resultError } =
          await db.rpc("finish_exam_secure", {
            p_token_hash: tokenHash,
            p_answers: answers,
          });

        if (resultError) {
          throw resultError;
        }

        let sheetAvailable=false;
        if(!session.verified_student_user_id){
          const {data: t}=await db.from("tests").select("access_type,release_answer_sheet").eq("id",session.test_id).eq("school_id",session.school_id).maybeSingle();
          sheetAvailable=t?.release_answer_sheet===true&&((t.access_type==="public"&&!!session.verified_public_user_id)||(t.access_type==="legacy"&&!session.verified_public_user_id));
        }
        return reply({
          success: true,
          finished: true,
          result:{...result,session_id:session.id,sheet_available:sheetAvailable,sheet_legacy:sheetAvailable&&!session.verified_public_user_id},
        });
      }

      // AUTO-SAVE ANSWERS

      if (action === "save") {

        const answers = cleanAnswers(
          body.answers,
          session.question_snapshot
        );

        const { data: saved, error: saveError } =
          await db.rpc("save_exam_answers", {
            p_token_hash: tokenHash,
            p_answers: answers,
          });

        if (saveError) {
          throw saveError;
        }

        return reply({
          success: saved === true,
          server_time: new Date().toISOString(),
        });
      }

      // RESUME AFTER PAGE REFRESH

      const { data: school } =
        await db.from("schools")
          .select("name,code,logo_url")
          .eq("id", session.school_id)
          .single();

      const { data: test } =
        await db.from("tests")
          .select(
            "title,school_standard,minutes,start_at,tamil_option_labels"
          )
          .eq("id", session.test_id)
          .eq("school_id", session.school_id)
          .single();

      return reply({
        success: true,
        finished: false,
        school,
        test: {
          title: test?.title,
          standard: test?.school_standard,
          tamil_option_labels:test?.tamil_option_labels===true,
          minutes: test?.minutes,
          start_at: test?.start_at,
          marks: session.marks_per_question,
          negative: session.negative_marks,
          total_questions:
            session.question_snapshot.length,
        },
        student_name: session.student_name,
        student_id: session.student_id,
        deadline_at: session.deadline_at,
        server_time: new Date().toISOString(),
        questions: publicQuestions(
          session.question_snapshot
        ),
        answers: session.answers,
      });
    }

    return reply({
      error: "Invalid operation",
    }, 400);

  } catch (error) {

    console.error("student-exam request failed");

    return reply({
      error: "Unable to process examination request",
    }, 500);
  }
});
