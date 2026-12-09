import { createClient } from 'npm:@supabase/supabase-js@2.120.0';

// ==========================================
// V3 CANDIDATE API
// Production CORS Security Hardening
// ==========================================

const allowedOrigins = new Set([
  'https://selvatamilan006-boop.github.io',
  'https://katralix.pages.dev', 'https://feature-institution-types.katralix.pages.dev'
]);

Deno.serve(async (req) => {

  // ========================================
  // 1. CORS SECURITY
  // ========================================

  const requestOrigin = req.headers.get('Origin');

  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers':
      'authorization, apikey, content-type, x-client-info',

    'Access-Control-Allow-Methods':
      'POST, OPTIONS',

    'Content-Type':
      'application/json',

    'Cache-Control':
      'no-store',

    'Vary':
      'Origin',

    'X-Content-Type-Options':
      'nosniff'
  };

  if (
    requestOrigin !== null &&
    allowedOrigins.has(requestOrigin)
  ) {
    headers['Access-Control-Allow-Origin'] =
      requestOrigin;
  }

  const reply = (
    data: unknown,
    status = 200
  ) => new Response(
    JSON.stringify(data),
    { status, headers }
  );

  // Reject untrusted browser origins.
  // Requests without an Origin header still
  // require full authentication.

  if (
    requestOrigin !== null &&
    !allowedOrigins.has(requestOrigin)
  ) {
    return reply({
      error: 'Origin not allowed'
    }, 403);
  }

  // Handle CORS preflight.

  if (req.method === 'OPTIONS') {

    if (
      requestOrigin === null ||
      !allowedOrigins.has(requestOrigin)
    ) {
      return reply({
        error: 'Origin not allowed'
      }, 403);
    }

    return new Response(null, {
      status: 204,
      headers
    });
  }

  // Only POST requests are permitted.

  if (req.method !== 'POST') {
    return reply({
      error: 'Method not allowed'
    }, 405);
  }

  try {

    // ======================================
    // 2. AUTHENTICATION
    // ======================================

    const token = req.headers
      .get('Authorization')
      ?.match(/^Bearer (\S+)$/i)?.[1];

    if (!token) {
      return reply({
        error: 'Sign in required'
      }, 401);
    }

    const url = Deno.env.get('SUPABASE_URL');

    const key =
      JSON.parse(
        Deno.env.get('SUPABASE_SECRET_KEYS') || '{}'
      ).default ||
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!url || !key) {
      throw new Error(
        'Missing server configuration'
      );
    }

    const db = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });

    const {
      data: { user },
      error
    } = await db.auth.getUser(token);

    if (
      error ||
      !user ||
      !user.email_confirmed_at ||
      user.is_anonymous
    ) {
      return reply({
        error: 'Verified sign-in required'
      }, 401);
    }

    // ======================================
    // 3. RATE LIMITING
    // ======================================

    const quota = await db.rpc(
      'candidate_quota_batch4',
      {
        p_user_id: user.id
      }
    );

    if (quota.error) {
      throw quota.error;
    }

    if (!quota.data) {
      return reply({
        error:
          'Too many requests. Try again in one minute.'
      }, 429);
    }

    // ======================================
    // 4. REQUEST SIZE PROTECTION
    // ======================================

    const reader = req.body?.getReader();
    const decoder = new TextDecoder();

    let raw = '';
    let bytes = 0;

    if (reader) {
      try {

        while (true) {

          const {
            done,
            value
          } = await reader.read();

          if (done) break;

          bytes += value.byteLength;

          if (bytes > 4096) {

            await reader.cancel();

            return reply({
              error: 'Request too large'
            }, 413);
          }

          raw += decoder.decode(value, {
            stream: true
          });
        }

        raw += decoder.decode();

      } finally {
        reader.releaseLock();
      }
    }

    // ======================================
    // 5. REQUEST VALIDATION
    // ======================================

    let body;

    try {
      body = JSON.parse(raw || '{}');
    } catch {
      return reply({
        error: 'Invalid request'
      }, 400);
    }

    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body)
    ) {
      return reply({
        error: 'Invalid request'
      }, 400);
    }

    if(body.action==='change_temporary_password'){
      const identity=await db.rpc('candidate_identity_v3',{p_user_id:user.id});
      if(identity.error||identity.data?.account_type!=='institutional'||user.app_metadata?.must_change_password!==true)return reply({error:'Password change not required or account unavailable'},403);
      const current=body.current_password,next=body.new_password,captcha=body.captchaToken;
      if(typeof current!=='string'||typeof next!=='string'||typeof captcha!=='string'||!captcha||next.length<12||new TextEncoder().encode(next).length>72||current===next||!/[A-Z]/.test(next)||!/[a-z]/.test(next)||!/[0-9]/.test(next)||!/[!@#$%^&*()_+={}\[\];:'"\\|<>?,./~`-]/.test(next))return reply({error:'Choose a different password of at least 12 characters and at most 72 bytes with uppercase, lowercase, a digit and a symbol.'},400);
      const pub=JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')||'{}').default||Deno.env.get('SUPABASE_ANON_KEY');
      const auth=createClient(url,pub,{auth:{persistSession:false,autoRefreshToken:false}});
      const verified=await auth.auth.signInWithPassword({email:user.email!,password:current,options:{captchaToken:captcha}});
      if(verified.error||verified.data.user?.id!==user.id)return reply({error:'Current password or security check is incorrect.'},403);
      const changed=await db.auth.admin.updateUserById(user.id,{password:next,app_metadata:{must_change_password:false}});
      if(changed.error)return reply({error:'Password change failed'},400);
      return reply({success:true});
    }
    if(user.app_metadata?.must_change_password===true)return reply({error:'Change your temporary password before continuing.',code:'PASSWORD_CHANGE_REQUIRED'},403);

    // ======================================
    // 6. ANSWER SHEET ACCESS
    // ======================================

    if (body.action === 'sheet') {

      if (
        typeof body.session_id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
          .test(body.session_id)
      ) {
        return reply({
          error: 'Invalid session'
        }, 400);
      }

      const sheet = await db.rpc(
        'candidate_sheet_batch3',
        {
          p_user_id: user.id,
          p_session_id: body.session_id
        }
      );

      if (sheet.error) {
        throw sheet.error;
      }

      if (!sheet.data) return reply({error: 'Answer sheet unavailable'}, 403);
      // Only enrich a sheet already authorized by the existing RPC.
      const {data: session, error: sessionError} = await db.from('exam_sessions')
        .select('school_id,test_id,status,verified_student_user_id,verified_public_user_id,question_snapshot')
        .eq('id', body.session_id).maybeSingle();
      if (sessionError) throw sessionError;
      if (!session || session.status !== 'submitted' ||
          ![session.verified_student_user_id, session.verified_public_user_id].includes(user.id)) {
        return reply({error: 'Answer sheet unavailable'}, 403);
      }
      const snapshot = Array.isArray(session.question_snapshot) ? session.question_snapshot : [];
      const questions = Array.isArray(sheet.data.questions) ? sheet.data.questions : [];
      for (const question of questions) {
        const matches = snapshot.filter((q: any) => q.question_no === question.number && q.question === question.question);
        const path = matches.length === 1 ? matches[0].image_data : null;
        question.has_image = typeof path === 'string' && !!path;
        question.image_url = null;
        if (typeof path !== 'string' || !path.startsWith(`${session.school_id}/${session.test_id}/`) ||
            path.split('/').length !== 3 || !/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(path.split('/')[2])) continue;
        const {data, error} = await db.storage.from('question-images').createSignedUrl(path, 120);
        if (!error && data) question.image_url = data.signedUrl;
      }
      return reply(sheet.data);
    }

    // ======================================
    // 7. ONBOARDING AND PROFILE MANAGEMENT
    // ======================================

    if (
      body.action === 'onboard' ||
      body.action === 'profile'
    ) {

      if (
        body.action === 'onboard' &&
        (
          !user.email ||
          user.email.toLowerCase().endsWith('.invalid')
        )
      ) {
        return reply({
          error: 'Account not eligible'
        }, 403);
      }

      if (
        typeof body.name !== 'string' ||
        typeof body.target !== 'string' ||
        body.name.trim().length < 1 ||
        body.name.trim().length > 150 ||
        body.target.length > 100
      ) {
        return reply({
          error: 'Invalid profile'
        }, 400);
      }

      const r = await db.rpc(
        body.action === 'onboard'
          ? 'candidate_onboard_batch4'
          : 'candidate_profile_batch4',
        {
          p_user_id: user.id,
          p_name: body.name,
          p_target: body.target
        }
      );

      if (r.error) {
        throw r.error;
      }

      return r.data
        ? reply(r.data)
        : reply({
            error: 'Account not eligible'
          }, 403);
    }

    // ======================================
    // 8. UNSUPPORTED ACTION REJECTION
    // ======================================

    if (
      body.action !== undefined &&
      body.action !== 'dashboard'
    ) {
      return reply({
        error: 'Invalid action'
      }, 400);
    }

    // ======================================
    // 9. CANDIDATE DASHBOARD
    // ======================================

    const result = await db.rpc(
      'candidate_dashboard_batch2',
      {
        p_user_id: user.id
      }
    );

    if (result.error) {
      throw result.error;
    }

    if (!result.data) {
      return reply({
        error:
          'No active candidate account. Contact your administrator.'
      }, 403);
    }

    // ======================================
    // 10. EXAMINATION RESULT HISTORY
    // ======================================

    const history = await db.rpc(
      'candidate_results_batch3',
      {
        p_user_id: user.id
      }
    );

    if (history.error) {
      throw history.error;
    }

    // ======================================
    // 11. PUBLIC CANDIDATE TARGET EXAM
    // ======================================

    let target_exam = '';

    if (result.data.account_type === 'public') {

      const r = await db
        .from('public_candidates')
        .select('target_exam')
        .eq('user_id', user.id)
        .single();

      if (r.error) {
        throw r.error;
      }

      target_exam = r.data.target_exam || '';
    }

    // ======================================
    // 12. FINAL RESPONSE
    // ======================================

    let school_logo_url = null;
    let institution_type = null;
    let batch_name = null;
    if (result.data.account_type !== 'public' && result.data.school_id) {
      const branding = await db.from('schools').select('logo_url,institution_type').eq('id', result.data.school_id).eq('active', true).maybeSingle();
      if (!branding.error) {
        school_logo_url = branding.data?.logo_url || null;
        institution_type = branding.data?.institution_type || null;
      }
      if (institution_type === 'coaching' || institution_type === 'others') {
        const institutionId = result.data.school_id;
        const enrollment = await db.from('students')
          .select('batch_id,student_accounts!inner(user_id)')
          .eq('school_id', institutionId).eq('active', true)
          .eq('student_accounts.user_id', user.id)
          .eq('student_accounts.active', true).maybeSingle();
        if (!enrollment.error && enrollment.data?.batch_id) {
          const batch = await db.from('institution_batches').select('name')
            .eq('school_id', institutionId).eq('id', enrollment.data.batch_id).maybeSingle();
          if (!batch.error) batch_name = batch.data?.name || null;
        }
      }
    }
    return reply({
      ...result.data,
      school_logo_url,
      institution_type,
      batch_name,
      target_exam,
      results: history.data
    });

  } catch {

    // Do not expose internal database errors
    // or sensitive information to candidates.

    console.error(
      'candidate-api request failed'
    );

    return reply({
      error: 'Unable to load candidate account'
    }, 500);
  }
});