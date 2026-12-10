import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
Deno.serve(async (req) => {
 if(req.method!=="POST")return new Response("Method not allowed",{status:405});
 const credential=req.headers.get("x-cleanup-secret");
 if(!credential || credential.length!==72)return new Response("Forbidden",{status:403});
 const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
 const auth=await db.rpc("katralix_cleanup_authorized",{credential});
 if(auth.error || auth.data!==true)return new Response("Forbidden",{status:403});
 const audit=await db.rpc("katralix_refresh_unused_images");
 if(audit.error)return Response.json({error:"Audit failed"},{status:500});
 const candidates=await db.rpc("katralix_cleanup_candidates");
 if(candidates.error||!Array.isArray(candidates.data))return Response.json({error:"Eligibility check failed"},{status:500});
 let deleted=0,failed=0;
 for(const path of candidates.data){
 if(typeof path!=="string"||!path||path.includes(".."))continue;
 const check=await db.rpc("katralix_cleanup_candidates");
 if(check.error||!Array.isArray(check.data))return Response.json({error:"Recheck failed",deleted},{status:500});
 if(!check.data.includes(path))continue;
 const result=await db.storage.from("question-images").remove([path]);
 if(result.error)failed++;else deleted+=result.data?.length??0;
 }
 const final=await db.rpc("katralix_refresh_unused_images");
 return Response.json({mode:"automatic",counts:final.data,deleted,failed},{status:failed||final.error?500:200});
});