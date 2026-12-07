// Мова руху «тепло проступає» (DESIGN.md §6): проявитися (скан), нагрітися (реакція), охолонути (зникнення).
// Лише transform, opacity, clip-path, filter. Усе переривається. prefers-reduced-motion — лише прозорість.

(() => {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const ms = (name) => parseFloat(css(name)) || 0;
  const ease = (name) => css(name) || "ease-out";

  const motion = {
    get reduced() { return mq.matches; },
    ease, ms,

    // Проявитися лінією сканера згори вниз. Для робочих панелей — коротко, для історій — повільно.
    scanIn(el, { duration = ms("--d-base"), delay = 0 } = {}) {
      if (!el) return null;
      el.getAnimations?.().forEach((a) => a.id === "scan" && a.cancel());
      if (mq.matches) return el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms("--d-fast"), delay, easing: "linear", fill: "backwards" });
      el.classList.add("is-scanning");
      el.style.setProperty("--scan-dur", `${duration}ms`);
      el.style.setProperty("--scan-delay", `${delay}ms`);
      el.style.setProperty("--scan-h", `${el.offsetHeight}px`);
      const a = el.animate(
        [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0% 0)" }],
        { duration, delay, easing: ease("--ease-out"), fill: "backwards", id: "scan" },
      );
      a.finished.catch(() => {}).finally(() => { el.classList.remove("is-scanning"); el.style.removeProperty("--scan-dur"); el.style.removeProperty("--scan-delay"); el.style.removeProperty("--scan-h"); });
      return a;
    },

    // Охолонути: прозорість + легке розмиття, швидше за появу. Повертає Promise.
    coolOut(el, { duration = ms("--d-fast") } = {}) {
      if (!el) return Promise.resolve();
      const frames = mq.matches ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, filter: "blur(0)" }, { opacity: 0, filter: "blur(2px)" }];
      return el.animate(frames, { duration, easing: "linear", fill: "forwards" }).finished.catch(() => {});
    },

    // Розгорнутися з точки (клік по карті → панель): масштаб від 0.96 і прозорість, origin у точці.
    growFrom(el, x, y, { duration = ms("--d-panel") } = {}) {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      el.style.transformOrigin = `${x - r.left}px ${y - r.top}px`;
      const frames = mq.matches ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }];
      return el.animate(frames, { duration, easing: ease("--ease-out") });
    },

    // Число докручується до значення (tabular-nums у CSS). Переривається новим викликом.
    countTo(el, to, { duration = 400, format = (v) => Math.round(v).toLocaleString("uk-UA") } = {}) {
      if (!el) return;
      cancelAnimationFrame(el._countRaf);
      const from = Number(el.dataset.value ?? 0);
      el.dataset.value = to;
      if (mq.matches || !isFinite(from) || from === to) { el.textContent = format(to); return; }
      const t0 = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - t0) / duration);
        const k = 1 - Math.pow(1 - t, 4); // сильний ease-out
        el.textContent = format(from + (to - from) * k);
        if (t < 1) el._countRaf = requestAnimationFrame(step);
      };
      el._countRaf = requestAnimationFrame(step);
    },

    // Нерівний stagger: перші йдуть щільніше, далі — рідше; не більше ~360 мс разом.
    stagger(nodes, { step = 40, max = 360 } = {}) {
      return [...nodes].map((n, i) => Math.min(max, Math.round(step * i * (1 + i * 0.08))));
    },

    // Проявити групу (список, сітку) по черзі одним рухом.
    revealGroup(nodes, opts = {}) {
      const delays = motion.stagger(nodes, opts);
      [...nodes].forEach((n, i) => motion.scanIn(n, { duration: opts.duration ?? ms("--d-base"), delay: delays[i] }));
    },
  };

  FS.motion = motion;
})();
