// No UI actions. Check the data the production app exposes after its first
// geometry-worker result and its first successful renderer.draw() callback.
(() => {
  if (window !== top || location.origin !== "https://isotopia.localhost") return;
  let ended = false;
  function signal(code) {
    if (!ended) window.chrome.webview.postMessage("isotopia-test:" + code);
    ended = true;
  }
  window.addEventListener("error", event => {
    if (event.error) signal("error");
  });
  window.addEventListener("unhandledrejection", () => signal("error"));
  window.addEventListener("DOMContentLoaded", () => {
    if (!isSecureContext || typeof Worker !== "function") return signal("error");
    const tick = () => {
      if (ended) return;
      if (document.querySelector(".stage .blocker")) return signal("error");
      const canvas = document.querySelector(".viewport:not(.waiting) canvas");
      const metrics = Array.from(document.querySelectorAll(".metrics dd"), el => el.textContent.trim());
      const [backend, triangles] = Array.from(document.querySelectorAll(".panel-foot span"), el => el.textContent.trim());
      const telemetry = document.querySelector(".telemetry")?.textContent || "";
      const hasTelemetry = /CPU\s+\d+(?:\.\d+)?\s*ms/.test(telemetry) &&
        /(?:Frame|帧耗时)\s+\d+(?:\.\d+)?\s*ms/.test(telemetry) &&
        /(?:Mesh|网格)\s+[1-9][\d,]*v\s*·\s*[1-9][\d,]*t/.test(telemetry);
      const noSchematicEllipses = document.querySelectorAll(".layout-options ellipse, .panel-body ellipse").length === 0;
      if (canvas && canvas.width > 0 && canvas.height > 0 && canvas.getBoundingClientRect().width > 0 &&
          metrics.join() === "3,4,1,1" && /^[1-9]/.test(triangles || "") &&
          (backend === "WebGL 2" || backend === "CPU") && document.fonts.status === "loaded" &&
          hasTelemetry && noSchematicEllipses) {
        return signal(backend === "CPU" ? "cpu" : "gpu");
      }
      setTimeout(tick, 100);
    };
    tick();
  }, { once: true });
})();
