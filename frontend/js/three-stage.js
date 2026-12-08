// Спільний 3D-модуль (DESIGN.md §7). Three.js вантажиться з CDN лише при першій сцені.
// FS.stage(container, { setup, frame, fallback, minTier }) → { destroy() }.
//   setup({ THREE, scene, camera, renderer, size, tier }) — будує сцену (може бути async);
//   frame({ t, dt, scene, camera, renderer, size }) — кадр; рендер робить модуль;
//   fallback(container, reason) — 2D-версія, коли WebGL немає або пристрій слабкий.
// Рендер зупиняється поза екраном і на прихованій вкладці. DPR ≤ 2 (на слабкому — 1).

(() => {
  const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.187.0/+esm";
  const GSAP_URLS = [
    "https://cdn.jsdelivr.net/npm/gsap@3.15.1/dist/gsap.min.js",
    "https://cdn.jsdelivr.net/npm/gsap@3.15.1/dist/ScrollTrigger.min.js",
  ];

  // Наскільки потужний пристрій: none — без WebGL, low — телефон/слабкий ноутбук, high — решта.
  function detectTier() {
    try {
      const c = document.createElement("canvas");
      const gl = c.getContext("webgl2") || c.getContext("webgl");
      if (!gl) return "none";
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    } catch { return "none"; }
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 8;
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    if (navigator.connection?.saveData) return "low";
    if (cores <= 4 || mem <= 4 || (coarse && Math.min(screen.width, screen.height) < 768)) return "low";
    return "high";
  }

  let tier = null;
  FS.device = { get tier() { return tier ??= detectTier(); } };

  let threePromise = null;
  FS.loadThree = () => (threePromise ??= import(THREE_URL));

  let gsapPromise = null;
  FS.loadGsap = () => (gsapPromise ??= GSAP_URLS.reduce((p, src) => p.then(() => new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.async = false; s.onload = resolve; s.onerror = () => reject(new Error(`Не завантажився ${src}`));
    document.head.appendChild(s);
  })), Promise.resolve()).then(() => { window.gsap.registerPlugin(window.ScrollTrigger); return window.gsap; }));

  FS.stage = function stage(container, { setup, frame, fallback, minTier = "low", alpha = true, clearColor = null } = {}) {
    const rank = { none: 0, low: 1, high: 2 };
    const ctl = { destroyed: false, destroy() {} };
    const useFallback = (reason) => { container.classList.add("stage-2d"); fallback?.(container, reason); };
    if (rank[FS.device.tier] < rank[minTier]) { useFallback(FS.device.tier === "none" ? "no-webgl" : "weak-device"); return ctl; }

    let raf = 0, visible = true, running = false, last = 0, t = 0;
    let io = null, ro = null, renderer = null, scene = null, camera = null, THREE = null;
    const size = { w: 1, h: 1 };

    const loop = (now) => {
      raf = 0;
      if (!running || ctl.destroyed) return;
      const dt = Math.min(0.05, (now - (last || now)) / 1000);
      last = now; t += dt;
      frame?.({ t, dt, scene, camera, renderer, size, THREE });
      renderer.render(scene, camera);
      if (!FS.motion.reduced) raf = requestAnimationFrame(loop);
    };
    const play = () => { if (running || ctl.destroyed || !renderer) return; running = true; last = 0; raf = requestAnimationFrame(loop); };
    const pause = () => { running = false; cancelAnimationFrame(raf); raf = 0; };
    const sync = () => (visible && !document.hidden ? play() : pause());

    FS.loadThree().then(async (mod) => {
      if (ctl.destroyed) return;
      THREE = mod;
      renderer = new THREE.WebGLRenderer({ antialias: FS.device.tier === "high", alpha, powerPreference: "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, FS.device.tier === "high" ? 2 : 1));
      if (clearColor) renderer.setClearColor(clearColor, 1);
      renderer.domElement.className = "stage-canvas";
      container.appendChild(renderer.domElement);
      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
      const resize = () => {
        size.w = Math.max(1, container.clientWidth); size.h = Math.max(1, container.clientHeight);
        renderer.setSize(size.w, size.h, false);
        camera.aspect = size.w / size.h; camera.updateProjectionMatrix();
        if (!running && renderer) renderer.render(scene, camera);
      };
      ro = new ResizeObserver(resize); ro.observe(container); resize();
      await setup?.({ THREE, scene, camera, renderer, size, tier: FS.device.tier, ctl });
      if (ctl.destroyed) return;
      io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; sync(); }, { threshold: 0 });
      io.observe(container);
      document.addEventListener("visibilitychange", sync);
      renderer.render(scene, camera);
      sync();
    }).catch((err) => { console.warn("3D недоступне:", err); useFallback("load-error"); });

    ctl.renderOnce = () => renderer && renderer.render(scene, camera);
    ctl.destroy = () => {
      ctl.destroyed = true; pause();
      io?.disconnect(); ro?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      scene?.traverse((o) => {
        o.geometry?.dispose();
        [].concat(o.material || []).forEach((m) => { Object.values(m).forEach((v) => v?.isTexture && v.dispose()); m.dispose(); });
      });
      renderer?.dispose(); renderer?.domElement.remove();
    };
    return ctl;
  };
})();
