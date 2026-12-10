import {createClient} from "npm:@supabase/supabase-js@2.120.0";
Deno.serve(async req=>{
const allowedOrigins = new Set([Deno.env.get("DEMO_FRONTEND_ORIGIN")].filter((origin): origin is string => !!origin));
const origin = req.headers.get("Origin");
const originAllowed = origin !== null && allowedOrigins.has(origin);
const headers={...(originAllowed ? {"Access-Control-Allow-Origin": origin!} : {}),"Access-Control-Allow-Headers":"apikey, content-type, authorization","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store","Content-Type":"application/json","Vary":"Origin"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
const denied=()=>reply({error:"Sign-in failed. Check your credentials and security check."},401);
if(!originAllowed)return reply({error:"Forbidden"},403);
if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
if(req.method!=="POST")return reply({error:"Method not allowed"},405);
try{
if(!req.body)return denied();const reader=req.body.getReader();let size=0,raw="";const dec=new TextDecoder();while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();return denied();}raw+=dec.decode(value,{stream:true});}raw+=dec.decode();
const b=JSON.parse(raw);if(!["school_code","student_id","password","captchaToken"].every(k=>typeof b[k]==="string"&&b[k].length>0)||b.school_code.length>100||b.student_id.length>100||b.password.length>256||b.captchaToken.length>4096)return denied();
const url=Deno.env.get("SUPABASE_URL")!;
const secret=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const pub=JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS")||"{}").default||Deno.env.get("SUPABASE_ANON_KEY");
const opts={auth:{persistSession:false,autoRefreshToken:false}};
const db=createClient(url,secret,opts),auth=createClient(url,pub,opts);
const {data:school}=await db.from("schools").select("id").eq("code",b.school_code.trim()).eq("active",true).maybeSingle();
let uid=null,email="unknown."+crypto.randomUUID()+"@students.invalid";
if(school){const id=b.student_id.trim().replace(/[\\%_]/g,(x:string)=>"\\"+x);const {data:student}=await db.from("students").select("id").eq("school_id",school.id).eq("active",true).ilike("student_id",id).maybeSingle();if(student){const {data:a}=await db.from("student_accounts").select("user_id").eq("student_record_id",student.id).eq("active",true).maybeSingle();if(a){const {data:identity}=await db.rpc("candidate_identity_v3",{p_user_id:a.user_id});if(identity?.account_type==="institutional"){const {data:u}=await db.auth.admin.getUserById(a.user_id);if(u.user?.email){uid=a.user_id;email=u.user.email;}}}}}
const {data,error}=await auth.auth.signInWithPassword({email,password:b.password,options:{captchaToken:b.captchaToken}});
if(error||!uid||data.user?.id!==uid||!data.session)return denied();
return reply({access_token:data.session.access_token,refresh_token:data.session.refresh_token});
}catch{return denied();}
});