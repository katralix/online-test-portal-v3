import { generateStudentPassword } from "../_shared/student-password.ts";
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
const allowedOrigins = new Set(["https://katralix.pages.dev", "https://feature-institution-types.katralix.pages.dev"]);
Deno.serve(async req => {
 const origin = req.headers.get("Origin");
 const originAllowed = origin !== null && allowedOrigins.has(origin);
 const headers = {"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin",...(originAllowed ? {"Access-Control-Allow-Origin": origin!} : {}),"Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
 const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
 if(origin !== null && !originAllowed)return reply({error:"Origin not allowed"},403);
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 try {
 const url=Deno.env.get("SUPABASE_URL")!;
 const key=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 const pub=JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")||"{}").default||Deno.env.get("SUPABASE_ANON_KEY");
 if(!url||!key||!pub)return reply({error:"Configuration unavailable"},500);
 const opts={auth:{persistSession:false,autoRefreshToken:false}};
 const db=createClient(url,key,opts), auth=createClient(url,pub,opts);
 const token=req.headers.get("authorization")||"";
 if(!token.startsWith("Bearer "))return reply({error:"Login required"},401);
 const {data:u,error:ue}=await auth.auth.getUser(token.slice(7));
 if(ue||!u.user)return reply({error:"Invalid login"},401);
 const {data:p,error:pe}=await db.from("profiles").select("role,school_id").eq("user_id",u.user.id).single();
 if(pe||p?.role!=="school_admin"||!p.school_id)return reply({error:"School administrator required"},403);
 const {data:s,error:se}=await db.from("schools").select("id,code,active,institution_type").eq("id",p.school_id).single();
 if(se||!s?.active)return reply({error:"School inactive"},403);
 if(!req.body)return reply({error:"Missing body"},400);
 const reader=req.body.getReader();let size=0,raw="";const decoder=new TextDecoder();
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536){await reader.cancel();return reply({error:"Request too large"},413);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
 let body;try{body=JSON.parse(raw);}catch{return reply({error:"Invalid JSON"},400);}
 if(!Array.isArray(body?.students)||body.students.length<1||body.students.length>20)return reply({error:"Provide 1–20 students"},400);
 const batchMode=["coaching","others"].includes(s.institution_type); const batches=new Map<string,string>(); if(batchMode){const {data,error}=await db.from("institution_batches").select("id,name").eq("school_id",s.id);if(error)return reply({error:"Batch lookup failed"},500);for(const b of data||[])batches.set(b.name.trim().toLowerCase(),b.id);}
 const results=[];const seen=new Set<string>();
 for(const [index,r] of body.students.entries()){
 const fail=(reason:string)=>results.push({row:index+1,status:"failed",reason});
 if(!r||typeof r!=="object"||Array.isArray(r)){fail("Invalid row");continue;}
 const vals=["student_id","student_name","standard","section","roll_number"].map(k=>batchMode&&(k==="standard"||k==="section")?"":typeof r[k]==="string"?r[k].trim():null);
 const batchId=batchMode&&typeof r.batch==="string"?batches.get(r.batch.trim().toLowerCase()):undefined;if(batchMode&&!batchId){fail("Unknown batch");continue;}
 const [id,name,standard,section,roll]=vals;
 if(!id||!name||standard===null||section===null||roll===null||id.length>100||name.length>150||standard.length>50||section.length>50||roll.length>100||vals.some(v=>v&&/[\u0000-\u001f\u007f]/.test(v))){fail("Invalid student information");continue;}
 const normalized=id.toLowerCase();if(seen.has(normalized)){fail("Duplicate in batch");continue;}seen.add(normalized);
 const {data:student,error:ie}=await db.from("students").insert({school_id:s.id,student_id:id,full_name:name,school_standard:standard||null,section:section||null,roll_number:roll||null,...(batchMode?{batch_id:batchId}:{})}).select("id").single();
 if(ie||!student){fail(ie?.code==="23505"?"Duplicate student ID":"Student record creation failed");continue;}
 const password = generateStudentPassword();
 const email="student."+student.id+"@students.invalid";
 const {data:created,error:ce}=await db.auth.admin.createUser({email,password,email_confirm:true,app_metadata:{account_type:"student",login_type:"institutional",must_change_password: false}});
 if(ce||!created.user){const cleanup=await db.from("students").delete().eq("id",student.id).eq("school_id",s.id);fail(cleanup.error?"Account creation failed; administrator cleanup required":"Account creation failed");continue;}
 const {error:le}=await db.from("student_accounts").insert({user_id:created.user.id,student_record_id:student.id,active:true});
 if(le){const a=await db.auth.admin.deleteUser(created.user.id);const b=await db.from("students").delete().eq("id",student.id).eq("school_id",s.id);fail(a.error||b.error?"Account linking failed; administrator cleanup required":"Account linking failed");continue;}
 results.push({row:index+1,status:"created",school_code:s.code,student_id:id,student_name:name,password});
 }
 return reply({results,created:results.filter(r=>r.status==="created").length,failed:results.filter(r=>r.status==="failed").length});
 }catch{return reply({error:"Unexpected server error"},500);}
});