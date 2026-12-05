// Shared candidate session, not the administrator session.
const authDb=window.supabase.createClient(APP_CONFIG.SUPABASE_URL,APP_CONFIG.SUPABASE_ANON_KEY,{auth:{storageKey:'v3-candidate-auth',detectSessionInUrl:false}});
const $=id=>document.getElementById(id);
const mode=document.body.dataset.mode;
const message=t=>{$('message').textContent=t;};
const redirect=page=>new URL(page,location.href).href;
const passwordOK=p=>p.length>=12&&new TextEncoder().encode(p).length<=72;
let captchaWidget = null;
function renderCaptcha() {
 if (captchaWidget !== null || !document.getElementById('captcha')) return;
 try {
  if (!window.APP_CONFIG.CAPTCHA_SITE_KEY || !window.turnstile) throw new Error('Security check unavailable. Reload the page.');
  captchaWidget = window.turnstile.render('#captcha', {sitekey:window.APP_CONFIG.CAPTCHA_SITE_KEY});
 } catch (e) { message(e.message); }
}
if (document.readyState === 'complete') renderCaptcha();
else window.addEventListener('load', renderCaptcha, {once:true});
function captcha() {
 if (captchaWidget === null || !window.turnstile) throw new Error('Security check unavailable. Reload the page.');
 const token = window.turnstile.getResponse(captchaWidget);
 if (!token) throw new Error('Complete the security check.');
 return token;
}
function resetCaptcha() {
 if (captchaWidget !== null && window.turnstile) {
  try { window.turnstile.reset(captchaWidget); } catch { message('Security check unavailable. Reload the page.'); }
 }
}
let submitting = false;
async function candidateCall(session,body){const r=await fetch(APP_CONFIG.SUPABASE_URL+'/functions/v1/candidate-api',{method:'POST',headers:{apikey:APP_CONFIG.SUPABASE_ANON_KEY,Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw new Error('Candidate account unavailable. Contact support.');return r.json();}
let recoverySession=null;
async function consumeLink(){
 const params=new URLSearchParams(location.hash.slice(1));
 const query=new URLSearchParams(location.search);
 history.replaceState(null,'',location.pathname);
 if(params.get('error')||query.get('error'))throw new Error('Link expired or invalid. Request a new email.');
 const expected=mode==='reset'?'recovery':'signup';
 if(params.get('type')!==expected||!params.get('access_token')||!params.get('refresh_token'))throw new Error('Open the link from your email on this device.');
 const {data,error}=await authDb.auth.setSession({access_token:params.get('access_token'),refresh_token:params.get('refresh_token')});if(error||!data.session)throw new Error('Invalid or expired session.');
 const {data:verified,error:err}=await authDb.auth.getUser();if(err||!verified.user?.email_confirmed_at)throw new Error('Email verification required.');
 if(mode==='callback'){
  const m=verified.user.user_metadata||{};
  await candidateCall(data.session,{action:'onboard',name:m.full_name||'',target:m.target_exam||''});location.replace('student-dashboard.html');
 }else{
  const p=await candidateCall(data.session,{action:'dashboard'});if(p.account_type!=='public')throw new Error('Contact your school administrator for password assistance.');
  recoverySession=data.session;$('form').hidden=false;message('Enter your new password.');
 }
}
if(mode==='callback'||mode==='reset')consumeLink().catch(async e=>{await authDb.auth.signOut({scope:'local'});message(e.message);});
if($('form'))$('form').onsubmit=async e=>{
 e.preventDefault();if(submitting)return;submitting=true;$('submit').disabled=true;
 try{
  if(mode==='register'){
   const p=$('password').value;if(!passwordOK(p)||p!==$('confirm').value)throw new Error('Use matching passwords of at least 12 characters and at most 72 UTF-8 bytes.');
   const email=$('email').value.trim();if(email.toLowerCase().endsWith('.invalid'))throw new Error('Use a real email address.');
   const {error}=await authDb.auth.signUp({email,password:p,options:{emailRedirectTo:redirect('auth-callback.html'),captchaToken:captcha(),data:{registration_kind:'public_v4',full_name:$('name').value.trim(),target_exam:$('target').value.trim()}}});
   if(error)throw new Error('Unable to submit registration. Check your details or try later.');message('If eligible, check your inbox and spam for the verification email.');
  }else if(mode==='forgot'){
   const email=$('email').value.trim();if(email.toLowerCase().endsWith('.invalid'))throw new Error('School accounts: contact your administrator.');
   await authDb.auth.resetPasswordForEmail(email,{redirectTo:redirect('reset-password.html'),captchaToken:captcha()});message('If eligible, check your inbox and spam for a recovery email.');
  }else if(mode==='reset'){
   if(!recoverySession)throw new Error('Recovery link required.');const p=$('password').value;if(!passwordOK(p)||p!==$('confirm').value)throw new Error('Use matching passwords of at least 12 characters and at most 72 UTF-8 bytes.');
   const {data}=await authDb.auth.getSession();if(data.session?.user.id!==recoverySession.user.id)throw new Error('Recovery session changed.');
   const {error}=await authDb.auth.updateUser({password:p});if(error)throw error;await authDb.auth.signOut();location.replace('student-login.html');
  }
 }catch(err){message(err.message||'Request failed.');}finally{submitting=false;$('submit').disabled=false;resetCaptcha();}
};
