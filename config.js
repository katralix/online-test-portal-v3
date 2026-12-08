window.APP_CONFIG = { SUPABASE_URL: "https://mysrxucjmdmsexqxxndi.supabase.co", SUPABASE_ANON_KEY: "sb_publishable_kMXWMm33M-FiAnlhpSQ9PA_IxHbT1Rs" };

// Public Turnstile site key only; never put the secret key here.
window.APP_CONFIG.CAPTCHA_SITE_KEY = "0x4AAAAAAGhDq8kmFSndylOE";
 
// Visible environment warning; no authentication or database changes.
(function(){
  if(location.hostname==="katralix.pages.dev")return;
  function show(){
    if(document.getElementById("katralix-dev-warning"))return;
    const el=document.createElement("div");
    el.id="katralix-dev-warning";
    el.setAttribute("role","status");
    el.textContent="⚠ DEVELOPMENT MODE — FOR TESTING ONLY · Shared production database";
    el.style.cssText="position:fixed;bottom:0;left:0;right:0;z-index:2147483647;background:#b45309;color:white;text-align:center;font:700 12px/1.4 system-ui,sans-serif;padding:5px 10px;box-shadow:0 -1px 5px #0003;pointer-events:none;";
    document.body.appendChild(el);
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",show,{once:true});else show();
})();
