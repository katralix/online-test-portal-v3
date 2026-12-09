(() => {
  "use strict";
  const host = location.hostname.toLowerCase();
  if (host === "katralix.pages.dev" || !host.endsWith(".katralix.pages.dev")) return;
  function mount() {
    if (document.getElementById("kx-dev-mode")) return;
    const badge = document.createElement("div");
    badge.id = "kx-dev-mode";
    badge.setAttribute("role", "note");
    badge.textContent = "DEV MODE · PREVIEW";
    badge.style.cssText = "position:fixed;left:50%;bottom:0;transform:translateX(-50%);z-index:2147483647;background:#fbbf24;color:#172033;font:700 11px/1.4 system-ui,sans-serif;letter-spacing:1px;padding:4px 12px;border-radius:8px 8px 0 0;box-shadow:0 1px 6px #0004;pointer-events:none;white-space:nowrap;";
    document.body.appendChild(badge);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, {once:true}); else mount();
})();
