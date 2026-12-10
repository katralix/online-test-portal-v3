import {createClient} from "npm:@supabase/supabase-js@2.120.0";
Deno.serve(async req=>{
const allowedOrigins = new Set([Deno.env.get("DEMO_FRONTEND_ORIGIN")].filter((origin): origin is string => !!origin));
const origin = req.headers.get("Origin");
const originAllowed = origin !== null && allowedOrigins.has(origin);
const headers={...(originAllowed ? {"Access-Control-Allow-Origin": origin!} : {}),"Access-Control-Allow-Headers":"apikey, content-type, authorization","Access-Control-Allow-Methods":"POST, OPTIONS","Cache-Control":"no-store","Content-Type":"application/json","Vary":"Origin"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
if(!originAllowed)return reply({error:"Forbidden"},403);
if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
if(req.method!=="POST")return reply({error:"Method not allowed"},405);
try{
if(!req.body)return reply({error:"Invalid request"},400);
const reader=req.body.getReader();let size=0,raw="";const dec=new TextDecoder();while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();return reply({error:"Invalid request"},400);}raw+=dec.decode(value,{stream:true});}raw+=dec.decode();
const b=JSON.parse(raw);
if(!["school_code","student_id","captchaToken"].every(k=>typeof b[k]==="string"&&b[k].trim().length>0)||b.school_code.length>100||b.student_id.length>100||b.captchaToken.length>4096)return reply({error:"Invalid request"},400);
const captchaSecret=Deno.env.get("TURNSTILE_SECRET_KEY");
if(!captchaSecret)return reply({error:"Security check unavailable. Contact your school administrator."},503);
const v=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:new URLSearchParams({secret:captchaSecret,response:b.captchaToken}),signal:AbortSignal.timeout(10000)});
const check=await v.json();if(!v.ok||check.success!==true||check.hostname!==new URL(origin!).hostname)return reply({error:"Security check failed. Try again."},400);
const secret=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default||Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const db=createClient(Deno.env.get("SUPABASE_URL")!,secret,{auth:{persistSession:false,autoRefreshToken:false}});
const {error}=await db.rpc("record_student_reset_request",{p_school_code:b.school_code,p_student_id:b.student_id});
if(error)return reply({error:"Unable to process request. Try again later."},503);
return reply({message:"If your account is eligible, your school administrator will receive your request. Contact your school for assistance."});
}catch{return reply({error:"Unable to process request. Try again later."},503);}
});