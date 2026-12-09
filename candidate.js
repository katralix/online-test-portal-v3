const db=window.supabase.createClient(window.APP_CONFIG.SUPABASE_URL,window.APP_CONFIG.SUPABASE_ANON_KEY,{auth:{storageKey:'v3-candidate-auth'}});
const el=id=>document.getElementById(id);
async function profile(body={}){
 const {data,error}=await db.auth.getSession();
 if(error||!data.session) throw new Error('Please sign in.');
 const r=await fetch(window.APP_CONFIG.SUPABASE_URL+'/functions/v1/candidate-api',{method:'POST',headers:{apikey:window.APP_CONFIG.SUPABASE_ANON_KEY,Authorization:'Bearer '+data.session.access_token,'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
 const p=await r.json(); if(!r.ok){const e=new Error(p.error||'Unable to verify account.');e.code=p.code;throw e;} return p;
}
let loginWidget = null;
let loginBusy = false;
if (el('loginForm')) {
  const submit = el('submit');
  const showMessage = text => { el('message').textContent = text; };
  submit.disabled = true;
  window.addEventListener('load', () => {
    const key = window.APP_CONFIG.CAPTCHA_SITE_KEY;
    if (!key || !window.turnstile) {
      showMessage('Security check unavailable. Please contact support.');
      return;
    }
    try {
      loginWidget = window.turnstile.render('#loginCaptcha', {
        sitekey: key,
        callback: () => { submit.disabled = loginBusy; },
        'expired-callback': () => {
          submit.disabled = true;
          showMessage('Security check expired. Please complete it again.');
        },
        'error-callback': () => {
          submit.disabled = true;
          showMessage('Security check failed. Please refresh the page.');
        }
      });
    } catch {
      showMessage('Unable to initialize security check.');
    }
  });
  el('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (loginBusy) return;
    loginBusy = true;
    submit.disabled = true;
    showMessage('');
    let signedIn = false;
    let navigating = false;
    try {
      if (loginWidget == null || !window.turnstile) throw new Error('Security check unavailable.');
      const captchaToken = window.turnstile.getResponse(loginWidget);
      if (!captchaToken) throw new Error('Please complete the security check.');
      if(el('schoolCode') && !el('schoolCode').disabled){
        const response=await fetch(window.APP_CONFIG.SUPABASE_URL+'/functions/v1/institutional-login',{method:'POST',headers:{apikey:window.APP_CONFIG.SUPABASE_ANON_KEY,'Content-Type':'application/json'},body:JSON.stringify({school_code:el('schoolCode').value.trim(),student_id:el('institutionalId').value.trim(),password:el('password').value,captchaToken}),cache:'no-store'});
        const result=await response.json();
        if(!response.ok)throw Error(result.error||'Sign-in failed.');
        const {error}=await db.auth.setSession({access_token:result.access_token,refresh_token:result.refresh_token});
        if(error)throw error;
      }else{
        const {error}=await db.auth.signInWithPassword({email:el('email').value.trim(),password:el('password').value,options:{captchaToken}});
        if(error)throw error;
      }
      signedIn = true;
      try { await profile(); } catch (err) {
        if(err.code==='PASSWORD_CHANGE_REQUIRED'){navigating=true;location.replace('student-change-password.html');return;}
        const { data } = await db.auth.getUser();
        if (data.user?.user_metadata?.registration_kind !== 'public_v4') throw err;
        await profile({action:'onboard', name:data.user.user_metadata.full_name||'', target:data.user.user_metadata.target_exam||''});
      }
      location.replace('student-dashboard.html');
      navigating = true;
    } catch (err) {
      if (signedIn) { try { await db.auth.signOut({scope:'local'}); } catch {} }
      showMessage(err.message || 'Sign-in failed.');
    } finally {
      loginBusy = false;
      submit.disabled = true;
      if (!navigating && loginWidget != null && window.turnstile) {
        try { window.turnstile.reset(loginWidget); }
        catch { showMessage('Please refresh to restart the security check.'); }
      }
    }
  });
}
if(el('dashboard')){
 let busy=false; let exams=[];
 function navigateStudent(page){document.querySelectorAll('[data-pane]').forEach(n=>n.hidden=n.dataset.pane!==page);document.querySelectorAll('[data-page]').forEach(n=>n.setAttribute('aria-current',String(n.dataset.page===page)));}document.querySelectorAll('[data-page]').forEach(n=>n.onclick=()=>navigateStudent(n.dataset.page));navigateStudent('home');
 function summary(p){const rows=p.results||[], active=exams.filter(e=>['open','waiting'].includes(e.status)), percentages=rows.filter(r=>Number(r.maximum_marks)>0).map(r=>100*r.score/r.maximum_marks);el('examBadge').textContent=active.length?'('+active.length+')':'';const tiles=el('summaryTiles');tiles.replaceChildren();for(const [label,value] of [['Upcoming / ongoing',active.length],['Released results',rows.length],['Average',percentages.length?(percentages.reduce((a,b)=>a+b,0)/percentages.length).toFixed(1)+'%':'—'],['Highest',percentages.length?Math.max(...percentages).toFixed(1)+'%':'—']]){const d=document.createElement('div');d.className='summaryTile';d.textContent=label;const b=document.createElement('strong');b.textContent=value;d.append(b);tiles.append(d);}el('nextExam').textContent=active.length?'Next available examination: '+active[0].title:'No upcoming examinations.';}

 function renderExams(){const list=el('examList');list.replaceChildren();const q=el('search').value.toLowerCase();const f=el('filter').value;for(const exam of exams){if(!['open','waiting'].includes(exam.status)||f&&exam.status!==f||!exam.title.toLowerCase().includes(q))continue;const item=document.createElement('p');item.textContent=exam.title+' · '+exam.access_type+' · '+exam.status+' ';if(['open','waiting'].includes(exam.status)){const a=document.createElement('a');a.textContent='Open exam';a.href='student.html?'+new URLSearchParams({school:exam.school_code,test:exam.slug,verified:'1'});item.append(a);}list.append(item);}if(!list.children.length)list.textContent='No matching examinations.';}
 el('search').oninput=renderExams;el('filter').onchange=renderExams;
 el('profileForm').onsubmit=async e=>{e.preventDefault();try{await profile({action:'profile',name:el('profileName').value,target:el('profileTarget').value});await refresh();el('message').textContent='Profile saved.';}catch(err){el('message').textContent=err.message;}};
 async function refresh(){if(busy)return;busy=true;el('dashboard').hidden=true;try{const p=await profile();for(const k of ['name','student_id','school'])el(k).textContent=p[k]||'—';const batchMode=['coaching','others'].includes(p.institution_type);const grouping=batchMode?p.batch_name:p.standard;const groupingLabel=el('studentGroupingLabel');if(groupingLabel)groupingLabel.textContent=batchMode?'Batch':'Class';const groupingRow=el('studentGrouping');if(groupingRow)groupingRow.hidden=p.account_type==='public'||!grouping;el('standard').textContent=grouping||'';el('studentHeaderDetails').textContent=p.account_type==='public'?'Public candidate':[p.name,p.student_id,grouping].filter(Boolean).join(' · ');if(p.account_type==='public')el('school').textContent='Public Candidate';const logo=el('dashboardSchoolLogo');logo.hidden=true;if(p.account_type!=='public'&&typeof p.school_logo_url==='string'&&/^https:\/\//i.test(p.school_logo_url)){logo.src=p.school_logo_url;logo.hidden=false;}el('message').textContent='';exams=p.exams||[];renderExams();el('publicProfile').hidden=p.account_type!=='public';el('profileName').value=p.name||'';el('profileTarget').value=p.target_exam||'';renderHistory(p);summary(p);el('dashboard').hidden=false;}catch(e){if(e.code==='PASSWORD_CHANGE_REQUIRED'){location.replace('student-change-password.html');return;}el('message').textContent=e.message||'Unable to load account';}finally{busy=false;}}
 el('logout').onclick=async()=>{await db.auth.signOut({scope:'local'});location.replace('student-login.html');};el('refresh').onclick=refresh;refresh();
}

function renderHistory(p){
 const root=el('history');if(!root)return;root.replaceChildren();el('report').replaceChildren();el('report').hidden=true;
 const rows=[...(p.results||[])].sort((a,b)=>new Date(b.submitted_at)-new Date(a.submitted_at));const pct=r=>r.maximum_marks?100*r.score/r.maximum_marks:0;
 const accuracy=rows.reduce((a,r)=>a+r.correct,0);const attempted=rows.reduce((a,r)=>a+r.correct+r.wrong,0);
 el('metrics').textContent=rows.length?`Completed: ${rows.length} · Average: ${(rows.reduce((a,r)=>a+pct(r),0)/rows.length).toFixed(1)}% · Highest: ${Math.max(...rows.map(pct)).toFixed(1)}% · Accuracy: ${attempted?(100*accuracy/attempted).toFixed(1):'0'}%`:'No released results yet.';
 const bars=el('performanceBars');bars.replaceChildren();for(const r of [...rows].reverse()){const d=document.createElement('div');d.className='performanceRow';d.textContent=r.title+' · '+pct(r).toFixed(1)+'%';const b=document.createElement('progress');b.max=100;b.value=Math.max(0,Math.min(100,pct(r)));d.append(b);bars.append(d);}if(!rows.length)root.textContent='No released examinations yet.';for(const r of rows){const section=document.createElement('details');section.className='result-row';const h=document.createElement('summary');h.textContent=r.title+' · '+new Date(r.submitted_at).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'});section.append(h);const info=document.createElement('p');info.textContent=`${r.school} · ${new Date(r.submitted_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} · ${r.score}/${r.maximum_marks} · Correct ${r.correct}, wrong ${r.wrong}, unanswered ${r.unanswered}`;section.append(info);const bar=document.createElement('progress');bar.max=100;bar.value=Math.max(0,Math.min(100,pct(r)));bar.setAttribute('aria-label',`Score ${pct(r).toFixed(1)} percent`);section.append(bar);const b=document.createElement('button');b.textContent='Print / Save result PDF';b.onclick=()=>printReport(r.title,[p.name+' · '+p.student_id,info.textContent]);section.append(b);const sheet=document.createElement('button');sheet.textContent='Print / Save answer sheet';sheet.disabled=!r.sheet_available;sheet.onclick=async()=>{sheet.disabled=true;try{const d=await profile({action:'sheet',session_id:r.id});const lines=[d.name+' · '+d.student_id,d.school+' · Score '+d.score];const label=l=>d.tamil_option_labels===true?({'A':'அ','B':'ஆ','C':'இ','D':'ஈ'}[l]||l):l;for(const q of d.questions){lines.push(`${q.number}. ${q.question}`, ...Object.entries(q.options||{}).map(([k,v])=>`${label(Array.isArray(q.options)?'ABCD'[Number(k)]:k)}: ${v}`),`Selected: ${label(q.selected)||'Unanswered'} | Correct: ${label(q.correct)} | Marks: ${q.marks}`,q.explanation||'');}printReport(d.title,lines);}catch(e){el('message').textContent=e.message;}finally{sheet.disabled=false;}};section.append(sheet);root.append(section);}
}
function printReport(title,lines){const root=el('report');root.replaceChildren();const h=document.createElement('h1');h.textContent=title;root.append(h);for(const line of lines){const p=document.createElement('p');p.textContent=line;root.append(p);}root.hidden=false;window.print();}
