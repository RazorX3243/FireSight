// Вступ (DESIGN.md §6 п.16, §7 сцена 2): Земля очима супутника з реальними пожежами NASA,
// політ до України, глобус «розгортається» в карту Меркатора й передає естафету Leaflet.
// Раз за сеанс, лише на головній адресі (порожня або «#»), не на глибоких посиланнях.
// «Пропустити» (кнопка, Esc, клік, коліщатко). Без WebGL або на слабкому пристрої — 2D-версія.
// prefers-reduced-motion — вступу немає, одразу карта.
//
// Файл підключається першим у <body> (до карти), щоб завіса з'явилась до першого кадру карти.
// Сцена Three.js — у js/intro-globe.js, вантажиться лише тоді, коли вступ справді показується.

window.FS = window.FS || {};

(() => {
  const SEEN_KEY = "fs-intro-seen";
  const UA = { lat: 48.6, lon: 31.3 };     // центр України для камери й карти
  const Z_HANDOFF = 4;                      // зум Leaflet, на якому площина глобуса збігається з картою
  const Z_FINAL = 5.2;                      // куди карта долітає після вступу
  const LAND_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-110m.json";
  const LOAD_LIMIT = 2600;                  // мс: якщо сцена не готова — одразу карта, щоб не тримати людину

  // Таймлайн (секунди від готовності сцени). Лід — глобус; цифра й підпис ідуть слідом, кнопка лише проявляється.
  const T = {
    scan: [0, 0.9],        // глобус проявляється лінією сканера
    approach: [0, 1.1],    // глобус наближається з глибини
    turn: [0.15, 2.45],    // поворот до України
    dive: [1.1, 2.45],     // наближення до України
    copyIn: 0.25,          // цифра й підпис
    lock: [1.55, 2.35],    // приціл «захоплює» Україну
    morph: [2.2, 3.35],    // сфера → площина Меркатора
    copyOut: 2.15,
    reveal: [3.3, 3.95],   // скан відкриває справжню карту
  };

  const hash = location.hash.replace(/^#\/?/, "");
  let seen = false;
  try { seen = sessionStorage.getItem(SEEN_KEY) === "1"; } catch { /* приватний режим */ }
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (hash !== "" || seen || reduced || new URLSearchParams(location.search).has("nointro")) return;
  try { sessionStorage.setItem(SEEN_KEY, "1"); } catch { /* нічого */ }

  // ---------- маленькі допоміжні ----------
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const prog = ([a, b], t) => clamp01((t - a) / (b - a));
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  // cubic-bezier з токенів DESIGN.md (--ease-out, --ease-in-out), щоб 3D рухалось тією ж мовою, що й CSS.
  function bezier(str, fallback) {
    const m = (str || fallback).match(/cubic-bezier\(([^)]+)\)/);
    const [x1, y1, x2, y2] = (m ? m[1] : fallback.slice(13, -1)).split(",").map(Number);
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = (t) => ((ax * t + bx) * t + cx) * t;
    const sy = (t) => ((ay * t + by) * t + cy) * t;
    const dx = (t) => (3 * ax * t + 2 * bx) * t + cx;
    return (x) => {
      if (x <= 0) return 0; if (x >= 1) return 1;
      let t = x;
      for (let i = 0; i < 6; i++) { const d = dx(t); if (Math.abs(d) < 1e-6) break; t -= (sx(t) - x) / d; }
      return sy(clamp01(t));
    };
  }

  // Українська множина: 1 точка, 2 точки, 5 точок.
  function pointsWord(n) {
    const a = n % 10, b = n % 100;
    if (a === 1 && b !== 11) return "точка вогню";
    if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return "точки вогню";
    return "точок вогню";
  }

  // ---------- завіса: з'являється одразу, до першого кадру карти ----------
  const root = document.createElement("section");
  root.className = "intro";
  root.setAttribute("aria-label", "Вступ: пожежі на Землі зараз");
  root.innerHTML = `
    <div class="intro-stage" aria-hidden="true"></div>
    <span class="intro-target" aria-hidden="true"><span class="intro-target-label">Україна</span></span>
    <div class="intro-brand" aria-hidden="true">
      <svg viewBox="0 0 22 22"><rect x="0" y="0" width="6" height="6"/><rect x="8" y="0" width="6" height="6"/><rect x="16" y="0" width="6" height="6"/><rect x="0" y="8" width="6" height="6"/><rect class="px-hot" x="8" y="8" width="6" height="6"/><rect x="16" y="8" width="6" height="6"/><rect x="0" y="16" width="6" height="6"/><rect x="8" y="16" width="6" height="6"/><rect x="16" y="16" width="6" height="6"/></svg>
      <span>FireSight</span>
    </div>
    <div class="intro-copy" aria-live="polite">
      <p class="intro-num"><span class="intro-num-value">&nbsp;</span></p>
      <p class="intro-caption">Супутники NASA шукають тепло на Землі…</p>
    </div>
    <button type="button" class="intro-skip">Пропустити <kbd>Esc</kbd></button>`;
  // Лінія скан-відкриття живе поза завісою: завісу обрізає clip-path, а лінія має йти по її краю.
  const scanline = document.createElement("span");
  scanline.className = "intro-scanline";
  scanline.setAttribute("aria-hidden", "true");
  (document.body || document.documentElement).append(root, scanline);
  document.documentElement.classList.add("intro-on");

  const el = {
    stage: root.querySelector(".intro-stage"),
    copy: root.querySelector(".intro-copy"),
    brand: root.querySelector(".intro-brand"),
    num: root.querySelector(".intro-num"),
    numValue: root.querySelector(".intro-num-value"),
    caption: root.querySelector(".intro-caption"),
    target: root.querySelector(".intro-target"),
    skip: root.querySelector(".intro-skip"),
    scanline,
  };

  let done = false, started = false, globe = null, rafId = 0, loadTimer = 0;
  let copyShown = false, copyHidden = false, countShown = false, revealStarted = false;
  const inertTargets = [];

  // ---------- дані: суша (world-atlas, TopoJSON) і пожежі з шару карти ----------
  // Пожежі не просимо вдруге: беремо з шару карти (fires-panel.js уже робить запит /api/fires).
  function readFires() {
    const layer = typeof fireLayer !== "undefined" ? fireLayer : null;
    if (!layer || !layer._count || !layer._rows) return null;
    const f = layer._field, n = Math.min(layer._count, 150000);
    const step = layer._count / n;
    const lon = new Float32Array(n), lat = new Float32Array(n), cls = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const row = layer._rows[Math.floor(i * step)];
      lon[i] = row[f.lon]; lat[i] = row[f.lat];
      cls[i] = typeof frpClass === "function" ? frpClass(row[f.frp]) : 0;
    }
    return { n, lon, lat, cls, total: layer._count };
  }

  // TopoJSON → багатокутники: [[кільце, дірка, …], …], кільце = [[lon, lat], …]. Дельта-кодовані дуги, квантування з transform.
  function topoRings(topo, objectName) {
    const { scale: [sx, sy], translate: [tx, ty] } = topo.transform;
    const arcs = topo.arcs.map((arc) => {
      let x = 0, y = 0;
      return arc.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; });
    });
    // Кільця, що перетинають 180° (Чукотка, Фіджі) або оточують полюс (Антарктида), розгортаємо в неперервну
    // довготу: тоді їх можна малювати зі зсувами −360/0/+360 без смуг через увесь світ.
    const ring = (ids) => {
      const out = [];
      ids.forEach((id) => {
        const a = id < 0 ? arcs[~id].slice().reverse() : arcs[id];
        a.forEach((p, i) => { if (i > 0 || out.length === 0) out.push(p.slice()); });
      });
      for (let i = 1; i < out.length; i++) {
        let d = out[i][0] - out[i - 1][0];
        while (d > 180) { out[i][0] -= 360; d -= 360; }
        while (d < -180) { out[i][0] += 360; d += 360; }
      }
      const drift = out[out.length - 1][0] - out[0][0];
      if (Math.abs(drift) > 180) { // кільце навколо полюса: замикаємо через полюс
        const pole = out.reduce((s, p) => s + p[1], 0) < 0 ? -90 : 90;
        out.push([out[out.length - 1][0], pole], [out[0][0], pole]);
      }
      return out;
    };
    const polys = [];
    const walk = (g) => {
      if (g.type === "GeometryCollection") g.geometries.forEach(walk);
      else if (g.type === "Polygon") polys.push(g.arcs.map(ring));
      else if (g.type === "MultiPolygon") g.arcs.forEach((poly) => polys.push(poly.map(ring)));
    };
    walk(topo.objects[objectName]);
    return polys;
  }

  const landPromise = fetch(LAND_URL).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
    .then((topo) => topoRings(topo, "land"))
    .catch(() => []); // без суші глобус усе одно чесний: пожежі на місцях, сітка координат

  // ---------- завершення ----------
  function setInert(on) {
    if (on) {
      document.querySelectorAll("body > :not(.intro, .intro-scanline)").forEach((n) => {
        if (!n.inert && n.tagName !== "SCRIPT") { n.inert = true; inertTargets.push(n); }
      });
    } else {
      inertTargets.splice(0).forEach((n) => { n.inert = false; });
    }
  }

  // Карта має бути видима (на іншій сторінці на телефоні #map прихована, розмір 0 → NaN у Leaflet).
  function mapReady() {
    if (typeof map === "undefined" || !map || !map.setView) return false;
    if (location.hash && location.hash !== "#") return false;
    const el = document.getElementById("map");
    return !!el && el.clientWidth > 0 && el.clientHeight > 0;
  }

  function placeMap(zoom) {
    if (!mapReady()) return;
    map.invalidateSize();
    map.setView([UA.lat, UA.lon], Math.max(zoom, map.getMinZoom()), { animate: false });
  }

  function cleanup() {
    done = true;
    cancelAnimationFrame(rafId); clearTimeout(loadTimer);
    window.removeEventListener("keydown", onKey, true);
    globe?.destroy(); globe = null;
    root.remove(); scanline.remove();
    document.documentElement.classList.remove("intro-on");
    setInert(false);
  }

  // Карта долітає до України вже сама: камера не зупиняється на стику.
  function landMap() {
    if (!mapReady()) return;
    map.flyTo([UA.lat, UA.lon], Z_FINAL, { duration: 1.1, easeLinearity: 0.2 });
  }

  // Скан відкриває карту згори вниз: та сама «лінія сканера», що й скрізь на сайті.
  function reveal(duration) {
    if (revealStarted || done) return;
    revealStarted = true;
    placeMap(Z_HANDOFF);
    setInert(false);
    const easing = cssVar("--ease-in-out") || "ease-in-out";
    const h = window.innerHeight;
    root.animate([{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(100% 0 0 0)" }], { duration, easing, fill: "forwards" });
    const a = el.scanline.animate([{ transform: "translateY(0)", opacity: 1 }, { transform: `translateY(${h}px)`, opacity: 1 }],
      { duration, easing, fill: "forwards" });
    a.finished.catch(() => {}).finally(() => { cleanup(); landMap(); });
  }

  // «Пропустити»: усе холоне одразу (160 мс) і карта вже на Україні.
  function skip() {
    if (done) return;
    if (revealStarted) { root.getAnimations().forEach((a) => a.finish()); return; }
    revealStarted = true;
    placeMap(Z_FINAL);
    setInert(false);
    root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "linear", fill: "forwards" })
      .finished.catch(() => {}).finally(cleanup);
  }

  function onKey(e) { if (e.key === "Escape") { e.preventDefault(); skip(); } }
  window.addEventListener("keydown", onKey, true);
  el.skip.addEventListener("click", (e) => { e.stopPropagation(); skip(); });
  root.addEventListener("click", skip);
  root.addEventListener("wheel", skip, { passive: true });
  // Перейшли на іншу сторінку під час вступу — просто прибрати завісу.
  window.addEventListener("hashchange", () => { if (!done) { revealStarted = true; setInert(false); cleanup(); } }, { once: true });

  // ---------- копірайт: справжнє число з даних, або чесно «дані недоступні» ----------
  let firesData = null, firesFailed = false;
  function updateCopy(t) {
    if (!copyShown && t >= T.copyIn) {
      copyShown = true;
      el.copy.classList.add("is-in");
    }
    if (!countShown && firesData && t >= T.copyIn) {
      countShown = true;
      el.num.classList.add("has-value");
      el.numValue.dataset.value = 0;
      FS.motion?.countTo ? FS.motion.countTo(el.numValue, firesData.total, { duration: 1100 })
        : (el.numValue.textContent = firesData.total.toLocaleString("uk-UA"));
      el.caption.textContent = `${pointsWord(firesData.total)} за останні 24 години. Так Землю бачать супутники NASA: не полум'я, а тепло.`;
    } else if (!countShown && firesFailed) {
      el.caption.textContent = "Дані NASA зараз недоступні. Карта покаже збережені, щойно вони будуть.";
    }
    if (!copyHidden && t >= T.copyOut) { copyHidden = true; el.copy.classList.add("is-out"); el.brand.classList.add("is-out"); }
  }

  // Шукаємо пожежі, поки йде вступ (дані можуть прийти посеред польоту — тоді точки проступають).
  function pollFires() {
    if (done || firesData) return;
    const f = readFires();
    if (f) { firesData = f; globe?.setFires(f); return; }
    const status = typeof firesEl !== "undefined" ? firesEl.meta?.textContent || "" : "";
    if (/^Помилка/.test(status)) { firesFailed = true; return; }
    setTimeout(pollFires, 120);
  }

  // ---------- старт ----------
  async function start() {
    if (done || started) return;
    started = true;
    setInert(true);
    // Підпис видно одразу: поки вантажиться глобус, людина вже знає, що це за сайт.
    copyShown = true;
    el.copy.classList.add("is-in");
    el.skip.focus({ preventScroll: true });
    placeMap(Z_HANDOFF);
    pollFires();

    // Якщо 3D/дані вантажаться задовго — не тримаємо людину: одразу карта.
    loadTimer = setTimeout(() => { if (!globe?.ready) skip(); }, LOAD_LIMIT);

    const land = await landPromise;
    if (done) return;
    if (!FS.introGlobe) {
      await new Promise((resolve) => {
        const s = document.createElement("script");
        s.src = "js/intro-globe.js";
        s.onload = resolve; s.onerror = resolve;
        document.head.appendChild(s);
      });
    }
    if (done) return;
    if (!FS.introGlobe) { skip(); return; }

    const easeIO = bezier(cssVar("--ease-in-out"), "cubic-bezier(0.77,0,0.175,1)");
    const easeOut = bezier(cssVar("--ease-out"), "cubic-bezier(0.23,1,0.32,1)");
    const smooth = (k) => k * k * (3 - 2 * k);

    globe = FS.introGlobe(el.stage, {
      land, center: UA, zoom: Z_HANDOFF,
      mapRect: () => document.getElementById("map")?.getBoundingClientRect(),
      onReady() {
        clearTimeout(loadTimer);
        if (done) return;
        root.classList.add("is-ready");
        FS.motion?.scanIn ? FS.motion.scanIn(el.stage, { duration: (T.scan[1] - T.scan[0]) * 1000 }) : null;
        if (firesData) globe.setFires(firesData);
      },
      onFail() { skip(); },
      // Кадр сцени: стан камери й глобуса з таймлайну.
      tick(t) {
        if (done) return null;
        updateCopy(t);
        const turn = easeIO(prog(T.turn, t));
        const lock = prog(T.lock, t);
        const state = {
          lon: lerp(UA.lon - 125, UA.lon, turn),
          lat: lerp(8, UA.lat, turn),
          approach: easeOut(prog(T.approach, t)),
          dive: easeIO(prog(T.dive, t)),
          morph: easeIO(prog(T.morph, t)),
          spin: t,
        };
        // Приціл: кільце стискається на Україні й тихо зникає перед розгортанням.
        if (lock > 0 && lock < 1 && globe) {
          const p = globe.project(UA.lon, UA.lat);
          const k = easeOut(clamp01(lock / 0.6));
          const fade = 1 - smooth(clamp01((lock - 0.7) / 0.3));
          el.target.style.opacity = String(Math.min(k * 1.4, 1) * fade);
          el.target.style.transform = `translate(${p.x}px, ${p.y}px) scale(${lerp(2.4, 1, k)})`;
        } else el.target.style.opacity = "0";
        if (t >= T.reveal[0]) reveal((T.reveal[1] - T.reveal[0]) * 1000);
        return state;
      },
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
