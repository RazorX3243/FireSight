(() => {
  const mq = window.matchMedia("(max-width: 800px)");
  const sidebar = document.querySelector(".layout .sidebar");
  const layout = document.querySelector(".layout");
  if (!sidebar || !layout) return;

  const PEEK = 112;
  const TOP_GAP = 64;
  const FLICK = 0.45;
  const ORDER = ["full", "half", "peek"];

  const head = document.createElement("div");
  head.className = "sheet-head";
  head.innerHTML = `<span class="sheet-grabber" aria-hidden="true"></span>
    <button type="button" class="sheet-toggle" aria-expanded="false"><span class="sheet-title">Оберіть точку на карті</span></button>`;
  sidebar.prepend(head);
  const toggle = head.querySelector(".sheet-toggle");
  const title = head.querySelector(".sheet-title");

  let snap = "peek";
  let y = 0;
  let drag = null;

  const H = () => layout.clientHeight;
  const posOf = (name) => (name === "full" ? TOP_GAP : name === "half" ? Math.round(H() * 0.48) : H() - PEEK);

  function setY(v, animate) {
    y = v;
    sidebar.classList.toggle("is-dragging", !animate);
    sidebar.style.transform = `translate3d(0, ${v}px, 0)`;
  }

  function go(name, animate = true) {
    snap = name;
    sidebar.dataset.snap = name;
    toggle.setAttribute("aria-expanded", String(name !== "peek"));
    setY(posOf(name), animate);
  }

  function rubber(v) {
    const min = posOf("full"), max = posOf("peek");
    if (v < min) return min - Math.sqrt(min - v) * 4;
    if (v > max) return max + Math.sqrt(v - max) * 4;
    return v;
  }

  function release(velocity) {
    const here = y;
    let target;
    if (Math.abs(velocity) > FLICK) {
      const sorted = ORDER.map((n) => [n, posOf(n)]).sort((a, b) => a[1] - b[1]);
      target = velocity > 0
        ? (sorted.find(([, p]) => p > here + 8) || sorted[sorted.length - 1])[0]
        : ([...sorted].reverse().find(([, p]) => p < here - 8) || sorted[0])[0];
    } else {
      target = ORDER.reduce((best, n) => (Math.abs(posOf(n) - here) < Math.abs(posOf(best) - here) ? n : best), "peek");
    }
    go(target);
  }

  const IGNORE = "button:not(.sheet-toggle), a, input, select, textarea, label, [data-sheet-ignore], .leaflet-container";
  function start(clientY, target) {
    if (!mq.matches || target.closest(IGNORE)) return false;
    const now = sidebar.getBoundingClientRect().top - layout.getBoundingClientRect().top;
    drag = { startY: clientY, from: now, samples: [[performance.now(), clientY]], decided: false, active: false, onHead: head.contains(target) };
    return true;
  }
  function move(clientY, event) {
    if (!drag) return;
    const dy = clientY - drag.startY;
    if (!drag.decided) {
      if (Math.abs(dy) < 6) return;
      drag.decided = true;
      drag.active = drag.onHead || snap !== "full" || (dy > 0 && sidebar.scrollTop <= 0);
      if (drag.active) { drag.startY = clientY; setY(drag.from, false); }
    }
    if (!drag.active) return;
    event.preventDefault();
    setY(rubber(drag.from + (clientY - drag.startY)), false);
    drag.samples.push([performance.now(), clientY]);
    if (drag.samples.length > 6) drag.samples.shift();
  }
  function end() {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.active) return;
    const [t0, y0] = d.samples[0];
    const [t1, y1] = d.samples[d.samples.length - 1];
    release(t1 > t0 ? (y1 - y0) / (t1 - t0) : 0);
  }

  sidebar.addEventListener("touchstart", (e) => { if (e.touches.length === 1) start(e.touches[0].clientY, e.target); }, { passive: true });
  sidebar.addEventListener("touchmove", (e) => { if (drag) move(e.touches[0].clientY, e); }, { passive: false });
  sidebar.addEventListener("touchend", end);
  sidebar.addEventListener("touchcancel", end);
  sidebar.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    if (!start(e.clientY, e.target)) return;
    const mv = (ev) => move(ev.clientY, ev);
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); end(); };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  });

  toggle.addEventListener("click", () => {
    if (drag) return;
    go(snap === "peek" ? "half" : "peek");
  });
  sidebar.addEventListener("keydown", (e) => { if (e.key === "Escape" && snap !== "peek" && mq.matches) { go("peek"); toggle.focus(); } });

  function apply() {
    layout.style.setProperty("--sheet-peek", `${PEEK}px`);
    if (mq.matches) {
      sidebar.classList.add("is-sheet");
      go(snap, false);
      requestAnimationFrame(() => sidebar.classList.remove("is-dragging"));
    } else {
      sidebar.classList.remove("is-sheet", "is-dragging");
      sidebar.style.transform = "";
      delete sidebar.dataset.snap;
    }
  }
  mq.addEventListener("change", apply);
  new ResizeObserver(() => { if (mq.matches && !drag && H() > 0) go(snap, false); }).observe(layout);
  apply();

  function updateTitle() {
    if (!document.body.classList.contains("has-point")) return;
    title.textContent = "Погода, ризик і симуляція";
  }

  const simPanel = document.getElementById("sim-panel");
  if (simPanel) new MutationObserver(() => {
    if (mq.matches && snap === "peek" && simPanel.querySelector("button, canvas, svg, input")) go("half");
  }).observe(simPanel, { childList: true });

  window.fsSheet = {
    get active() { return mq.matches; },
    snap: go,
    reveal(el, latlng) {
      updateTitle();
      if (!mq.matches) return;
      if (snap === "peek") go("half");
      if (latlng) setTimeout(() => {
        const cp = map.latLngToContainerPoint(latlng);
        const visible = posOf(snap);
        const want = Math.max(200, visible - 40);
        if (cp.y > visible - 30 || cp.y < 120) map.panBy([0, cp.y - want], { animate: !FS.motion.reduced });
      }, 280);
      if (el) sidebar.scrollTo({ top: Math.max(0, el.offsetTop - head.offsetHeight), behavior: FS.motion.reduced ? "auto" : "smooth" });
    },
  };
})();
