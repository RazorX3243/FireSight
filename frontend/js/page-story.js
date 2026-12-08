// «Пожежа зсередини»: спершу 3D-оповідь, яку веде скрол (як розвивається лісова пожежа, з даними цієї пожежі),
// потім реальні розділи: карта, погода, симуляція. Гілка D (DESIGN.md §6 п.14, §7).
// #fire/c/<індекс у fireLayer._clusters> — пожежа зараз, #fire/h/<id> — пожежа з історії.

const STORY_STEPS = [
  { key: "alive", label: "Живий ліс" },
  { key: "drought", label: "Посуха" },
  { key: "spark", label: "Іскра" },
  { key: "crown", label: "Верхова пожежа" },
  { key: "ash", label: "Попіл" },
  { key: "regrow", label: "Відновлення" },
];

let reportMap = null;
let reportLayer = null;
let reportObserver = null;
let reportSimTimer = null;
let storyRun = null; // { forest, trigger, raf, io, … } — поточна оповідь, щоб прибрати при виході

function pluralUk(n, [one, few, many]) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

function stopStory() {
  if (!storyRun) return;
  cancelAnimationFrame(storyRun.raf);
  storyRun.io?.disconnect();
  storyRun.trigger?.kill();
  storyRun.offScroll?.();
  storyRun.forest?.destroy();
  storyRun = null;
}
window.addEventListener("hashchange", () => { if (!location.hash.startsWith("#fire/")) stopStory(); });

// Сцена оповіді вантажиться лише тут, коли вперше відкрили сторінку пожежі.
let story3dPromise = null;
function loadStory3d() {
  return (story3dPromise ??= new Promise((resolve, reject) => {
    if (FS.storyForest) return resolve();
    const s = document.createElement("script");
    s.src = "js/story-3d.js"; s.onload = resolve; s.onerror = () => { story3dPromise = null; reject(new Error("story-3d.js")); };
    document.head.appendChild(s);
  }));
}

const km1 = (v) => v.toLocaleString("uk-UA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const storyMobile = () => window.matchMedia("(max-width: 800px)").matches;

// Загальні тексти етапів. Вони про те, як розвивається будь-яка лісова пожежа; дані цієї пожежі — окремим рядком.
const STORY_TEXT = [
  { h: "Живий ліс", p: "Здоровий ліс тримає вологу: у хвої, моху й лісовій підстилці. Випадкова іскра тут здебільшого гасне сама." },
  { h: "Посуха", p: "Після тижнів спеки без дощу підстилка висихає, і ліс стає паливом. Що сухіше повітря й сильніший вітер, то легше зайнятися." },
  { h: "Іскра і низова пожежа", p: "Більшість лісових пожеж починає людина: багаття, недопалок, підпал сухої трави. Спершу горить те, що лежить на землі: трава, хвоя, хмиз." },
  { h: "Верхова пожежа", p: "Коли вогонь піднімається по стовбурах у крони, вітер жене його далі, а жаринки летять наперед і запалюють нові місця. Таку пожежу дуже важко зупинити." },
  { h: "Попіл", p: "Лишаються чорні стовбури й попіл. На супутникових знімках у хибному кольорі згарище видно ще багато років." },
  { h: "Відновлення", p: "Трава й кущі повертаються вже наступного року. Щоб на згарищі знову виріс ліс, потрібні десятиліття." },
];

async function renderReport(params) {
  stopStory();
  const el = pageSection("fire");
  const [kind, id] = params;
  const isHist = kind === "h";
  if (reportMap) { reportMap.remove(); reportMap = null; }
  clearInterval(reportSimTimer);

  // Заголовок — одразу, до запитів: на нього перетікає рядок зі списку (view-transition-name: fire-title).
  const known = !isHist && fireLayer._clusters ? fireLayer._clusters[+id] : null;
  const head0 = isHist ? (historyList?.fires.find((x) => x.id === id)?.name || "Пожежа з історії") : (known?.region?.split(", ").pop() || "Пожежа зараз");
  el.innerHTML = storyShellHtml(isHist, head0);
  const hero = el.querySelector(".story-hero");
  startStory(hero);

  let story;
  if (isHist) {
    await getHistoryList();
    const f = historyList.fires.find((x) => x.id === id);
    if (!f) return storyMissing(el, "Такої пожежі немає в історії.", "#history", "До історії");
    story = await historyStory(f);
  } else {
    await whenFiresReady();
    const c = fireLayer._clusters[+id];
    if (!c) return storyMissing(el, "Цієї пожежі вже немає в даних супутника: вона згасла або дані оновилися.", "#fires", "До списку пожеж");
    story = await activeStory(c);
  }
  if (location.hash.slice(1).split("/")[0] !== "fire" || !el.isConnected) return;

  // Шапка оповіді і рядки з даними до етапів
  el.querySelector(".story-title").textContent = story.title;
  el.querySelector(".story-sub").innerHTML = story.sub;
  story.stepData.forEach((html, i) => {
    const slot = el.querySelector(`.story-cap[data-i="${i}"] .story-cap-data`);
    if (slot && html) { slot.innerHTML = html; slot.hidden = false; }
  });
  renderStoryData(el, story, isHist);
}

function storyMissing(el, text, href, label) {
  stopStory();
  el.innerHTML = `<div class="page-wrap"><div class="empty-state"><b>${text}</b><a class="btn-ghost" href="${href}">${label}</a></div></div>`;
}

function storyShellHtml(isHist, title) {
  const back = isHist ? ["#history", "Історія"] : ["#fires", "Усі пожежі"];
  return `
  <section class="story-hero" aria-label="Як розвивається лісова пожежа">
    <div class="story-pin">
      <div class="story-stage" aria-hidden="true"></div>
      <header class="story-head">
        <a class="back" href="${back[0]}">${FS.icon("arrow-left", "icon-sm")} ${back[1]}</a>
        <h1 class="story-title">${escapeHtml(title)}</h1>
        <p class="story-sub"><span class="loading-line" aria-label="Завантаження"></span></p>
        <p class="story-note">Сцена показує, як зазвичай розвивається лісова пожежа. Це ілюстрація, а не модель цієї пожежі; цифри під текстом — справжні.</p>
        <p class="story-cue" aria-hidden="true"><i></i>Гортайте</p>
      </header>
      <ol class="story-caps">
        ${STORY_TEXT.map((t, i) => `<li class="story-cap" data-i="${i}"><h2>${t.h}</h2><p>${t.p}</p><p class="story-cap-data" hidden></p></li>`).join("")}
      </ol>
      <nav class="story-rail" aria-label="Етапи оповіді">
        ${STORY_STEPS.map((st, i) => `<button type="button" data-i="${i}"><span>${st.label}</span><i></i></button>`).join("")}
      </nav>
      <button type="button" class="story-skip btn-ghost">${FS.icon("skip", "icon-sm skip-down")} До даних</button>
    </div>
  </section>
  <div class="story-data" id="story-data">
    <div class="split"><div class="split-text" id="report-text"><div class="skeleton" style="height:180px"></div></div><div class="split-map"><div id="report-map" class="page-map"></div></div></div>
  </div>`;
}

// ---------- скрол → оповідь ----------
function startStory(hero) {
  const run = (storyRun = { s: 0, target: 0, last: 0 });
  const pin = hero.querySelector(".story-pin");
  const caps = [...hero.querySelectorAll(".story-cap")];
  const railBtns = [...hero.querySelectorAll(".story-rail button")];
  const head = hero.querySelector(".story-head");
  const reduced = FS.motion.reduced;
  run.forest = { setProgress() {}, destroy() {} };
  loadStory3d().then(() => {
    if (storyRun !== run) return;
    run.forest = FS.storyForest(hero.querySelector(".story-stage"));
    apply(run.s);
  }).catch((err) => console.warn("Оповідь без 3D:", err));

  const scroller = () => (storyMobile() ? window : pagesRoot);
  const topOffset = () => (storyMobile() ? hero.ownerDocument.querySelector(".topbar").offsetHeight : 0);
  const range = () => hero.offsetHeight - pin.offsetHeight;
  const heroTop = () => (storyMobile() ? hero.getBoundingClientRect().top + window.scrollY - topOffset() : hero.offsetTop);

  // запасний шлях без GSAP: рахуємо положення самі
  const manual = () => {
    const r = hero.getBoundingClientRect();
    const top = storyMobile() ? topOffset() : pagesRoot.getBoundingClientRect().top;
    run.target = Math.min(6, Math.max(0, ((top - r.top) / Math.max(1, range())) * 6));
    kick();
  };
  FS.loadGsap().then((gsap) => {
    if (storyRun !== run) return;
    run.trigger = window.ScrollTrigger.create({
      trigger: hero, scroller: scroller(), start: () => `top top+=${topOffset()}`, end: "bottom bottom",
      onUpdate: (self) => { run.target = self.progress * 6; kick(); },
      invalidateOnRefresh: true,
    });
    requestAnimationFrame(() => window.ScrollTrigger.refresh());
  }).catch(() => {
    const sc = scroller();
    sc.addEventListener("scroll", manual, { passive: true });
    run.offScroll = () => sc.removeEventListener("scroll", manual);
    manual();
  });

  // Кліки по етапах і «До даних»
  const goTo = (s) => {
    const top = heroTop() + (s / 6) * range();
    scroller().scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
  };
  railBtns.forEach((b) => (b.onclick = () => goTo(+b.dataset.i + 0.5)));
  hero.querySelector(".story-skip").onclick = () => {
    const data = document.getElementById("story-data");
    const top = storyMobile() ? data.getBoundingClientRect().top + window.scrollY - topOffset() : data.offsetTop;
    scroller().scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
  };

  // Палітра сторінки йде за етапом: тло підписів = небо сцени, текст світлий або темний за світлотою неба.
  const pal = Object.fromEntries(FS.STORY_STAGES.map((k) => [k, FS.rgb(`story-${k}-sky`)]));
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const INK = FS.rgb("ink"), PAPER = FS.rgb("on-ink");
  let lastDark = null, lastActive = -1;
  const apply = (s) => {
    run.forest.setProgress(s);
    const { a, b, t } = FS.storyPaletteAt ? FS.storyPaletteAt(s) : { a: "alive", b: "alive", t: 0 };
    let sky = pal[a].map((v, i) => v + (pal[b][i] - v) * t);
    // Між етапами небо проходить середню світлоту, де жоден текст не читається.
    // Тому табличку відсуваємо від середини: світлу — до Y ≥ 0.44, темну — до Y ≤ 0.05 (WCAG 4.5:1 і для приглушеного тексту).
    const dark = lum(sky) < 0.2;
    const toward = dark ? INK : PAPER, ok = (c) => (dark ? lum(c) <= 0.05 : lum(c) >= 0.44);
    for (let k = 0; k < 20 && !ok(sky); k++) sky = sky.map((v, i) => v + (toward[i] - v) * 0.1);
    sky = sky.map(Math.round);
    pin.style.setProperty("--st-sky", `rgb(${sky.join(",")})`);
    if (dark !== lastDark) { pin.classList.toggle("is-dark", dark); lastDark = dark; }
    // шапка — лише на початку; підписи: проявляються сканом згори, холонуть із розмиттям
    const hk = Math.min(1, Math.max(0, (s - 0.35) / 0.35));
    head.style.opacity = String(1 - hk);
    head.style.transform = reduced ? "" : `translateY(${-hk * 16}px)`;
    head.style.visibility = hk >= 1 ? "hidden" : "";
    caps.forEach((cap, i) => {
      const lo = i === 0 ? 0.6 : i + 0.05, hi = i === 5 ? 6.5 : i + 0.92;
      const tin = Math.min(1, Math.max(0, (s - lo) / 0.28));
      const tout = Math.min(1, Math.max(0, (s - (hi - 0.22)) / 0.22));
      const vis = tin * (1 - tout);
      cap.style.opacity = String(reduced ? (vis > 0.5 ? 1 : 0) : vis);
      cap.style.clipPath = reduced ? "" : `inset(0 0 ${(1 - tin) * 100}% 0)`;
      cap.style.filter = !reduced && tout > 0 ? `blur(${tout * 2}px)` : "";
      cap.style.visibility = vis <= 0.001 ? "hidden" : "visible";
      cap.setAttribute("aria-hidden", vis < 0.5 ? "true" : "false");
    });
    const active = Math.min(5, Math.floor(s));
    if (active !== lastActive) {
      railBtns.forEach((b, i) => { b.classList.toggle("is-active", i === active); b.classList.toggle("is-past", i < active); b.setAttribute("aria-current", i === active ? "step" : "false"); });
      lastActive = active;
    }
  };

  // Згладжування скролу: камера доганяє палець, а не стрибає. Цикл живе, лише поки оповідь на екрані.
  let visible = true;
  function tick(now) {
    run.raf = 0;
    if (storyRun !== run || !visible) return;
    const dt = Math.min(0.05, (now - (run.last || now)) / 1000); run.last = now;
    run.s = reduced ? run.target : run.s + (run.target - run.s) * (1 - Math.exp(-dt * 5));
    if (Math.abs(run.target - run.s) < 0.0005) run.s = run.target;
    apply(run.s);
    if (run.s !== run.target) run.raf = requestAnimationFrame(tick);
  }
  function kick() { if (!run.raf && visible) { run.last = 0; run.raf = requestAnimationFrame(tick); } }
  run.io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; kick(); });
  run.io.observe(hero);
  apply(0);

  // Поява шапки: заголовок проступає сканом, далі підзаголовок і підказка
  FS.motion.scanIn(head.querySelector("h1"), { duration: 900 });
  FS.motion.scanIn(head.querySelector(".story-sub"), { duration: 700, delay: 240 });
  FS.motion.scanIn(head.querySelector(".story-note"), { duration: 700, delay: 380 });
}

// ---------- реальні розділи: текст ліворуч, карта праворуч ----------
function renderStoryData(el, story, isHist) {
  const text = el.querySelector("#report-text");
  reportMap = makePageMap(el.querySelector("#report-map"));
  reportLayer = L.layerGroup().addTo(reportMap);
  text.innerHTML = `<h2 class="story-data-title">${isHist ? "Як це було" : "Що з цією пожежею зараз"}</h2>
    ${story.chapters.map((ch, i) => `<section class="chapter" data-i="${i}"><h3>${ch.title}</h3>${ch.html}</section>`).join("")}
    <div class="chapter-end"></div>`;

  let current = -1;
  const seen = new Set();
  const show = (i) => {
    if (i === current) return;
    current = i;
    text.querySelectorAll(".chapter").forEach((s) => s.classList.toggle("is-active", +s.dataset.i === i));
    const sec = text.querySelector(`.chapter[data-i="${i}"]`);
    if (!seen.has(i)) { seen.add(i); FS.motion.scanIn(sec, { duration: 700 }); }
    clearInterval(reportSimTimer);
    reportLayer.clearLayers();
    story.chapters[i].map(reportMap, reportLayer, sec);
  };
  if (reportObserver) reportObserver.disconnect();
  reportObserver = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) show(+e.target.dataset.i);
  }, { root: storyMobile() ? null : pagesRoot, rootMargin: "-40% 0px -50% 0px" });
  text.querySelectorAll(".chapter").forEach((s) => reportObserver.observe(s));
  setTimeout(() => { reportMap.invalidateSize(); if (current < 0) show(0); window.ScrollTrigger?.refresh(); }, 60);
}

const mapLine = (name) => FS.color(name);

// Розділ із симуляцією: відтворюємо поширення по годинах, повзунок під текстом.
function simChapter(sim, note) {
  return {
    title: "Куди піде вогонь",
    html: `<p>${note}</p>
      <div class="sim-mini"><button type="button" class="sim-mini-play" aria-label="Відтворити">${FS.icon("play")}</button><input type="range" min="0" max="${sim.hours}" step="1" value="0" aria-label="Година"><b class="sim-mini-h">0 год</b></div>
      <div class="facts"><div><span>Через ${sim.hours} год</span><b class="sim-mini-area">—</b><span>гектарів</span></div><div><span>Вітер</span><b>${fmt(sim.weather.wind_speed, "")}</b><span>км/год, з ${sim.weather.wind_direction == null ? "—" : compass(sim.weather.wind_direction)}</span></div></div>
      ${sim.stub ? `<p class="note-demo">Демо: спрощена модель, поки сервер не рахує справжню</p>` : ""}`,
    map(m, layer, section) {
      const renderer = L.canvas({ padding: 0.3 });
      const range = section.querySelector("input");
      const label = section.querySelector(".sim-mini-h");
      const area = section.querySelector(".sim-mini-area");
      const btn = section.querySelector(".sim-mini-play");
      FS.motion.countTo(area, Math.round(simAreaHa(sim, sim.hours)), { duration: 700 });
      let cells = null;
      const setPlaying = (on) => { btn.innerHTML = FS.icon(on ? "pause" : "play"); btn.setAttribute("aria-label", on ? "Пауза" : "Відтворити"); };
      const draw = (h) => {
        if (cells) layer.removeLayer(cells);
        cells = simCellsLayer(sim, h, renderer).addTo(layer);
        range.value = h;
        label.textContent = `${h} год`;
      };
      L.marker([sim.lat, sim.lon], { icon: L.divIcon({ className: "place-pin", iconSize: [0, 0] }), interactive: false }).addTo(layer);
      const pts = sim.cells.map((c) => [c[0], c[1]]);
      if (pts.length) m.flyToBounds(L.latLngBounds(pts).pad(0.25), { duration: 1.2, maxZoom: 13 });
      const stop = () => { clearInterval(reportSimTimer); reportSimTimer = null; setPlaying(false); };
      const play = () => {
        clearInterval(reportSimTimer);
        let h = +range.value >= sim.hours ? 0 : +range.value;
        draw(h); setPlaying(true);
        reportSimTimer = setInterval(() => { h += 1; draw(h); if (h >= sim.hours) stop(); }, Math.max(60, 5000 / sim.hours));
      };
      range.oninput = () => { stop(); draw(+range.value); };
      btn.onclick = () => (reportSimTimer ? stop() : play());
      if (FS.motion.reduced) draw(sim.hours); else play();
    },
  };
}

async function activeStory(c) {
  const { first, last } = clusterTimes(c);
  const w = c.weather || await getJson(`/api/weather?lat=${c.lat.toFixed(4)}&lon=${c.lon.toFixed(4)}`).catch(() => null);
  const region = c.region || regionFromTimezone(w?.timezone) || `${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}°`;
  const [risk, sim] = await Promise.all([fetchRisk(c.lat, c.lon).catch(() => null), fetchSimulation(c.lat, c.lon, 24)]);
  const fires = c.members.map((i) => fireLayer.getFire(i));
  const strongest = fires.reduce((a, f) => (f.frp > a.frp ? f : a));
  const when = (t) => new Date(t * 1000).toLocaleString("uk-UA", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const windTo = w?.wind_direction == null ? 0 : (w.wind_direction + 180) % 360;
  const lvl = risk && !risk.sea ? riskLevel(risk.score) : null;
  const lvlN = lvl ? riskLevelNumber(lvl) : 0;
  const pts = `${formatNumber(c.count)} ${pluralUk(c.count, ["точка", "точки", "точок"])} вогню`;

  return {
    title: region.split(", ").slice(1).join(", ") || region,
    sub: `${region.includes(", ") ? `${escapeHtml(region.split(", ")[0])} · ` : ""}${pts} · востаннє ${timeAgo(last)}`,
    stepData: [
      "",
      w ? `Біля цієї пожежі зараз: повітря ${fmt(w.temperature, "°", 0)}, вологість ${fmt(w.humidity, " %")}, вітер ${fmt(w.wind_speed, " км/год")}.` : "",
      `Супутник уперше побачив цю пожежу ${when(first)}.`,
      `Найсильніша точка цієї пожежі — ${formatNumber(strongest.frp)} МВт теплової потужності (FRP).`,
      `Вогонь цієї пожежі зараз охоплює ≈ ${c.areaKm2.toLocaleString("uk-UA", { maximumFractionDigits: 1 })} км²${c.lengthKm >= 0.1 ? `, уздовж ${c.lengthKm.toLocaleString("uk-UA", { maximumFractionDigits: 1 })} км` : ""}.`,
      "",
    ],
    chapters: [
      {
        title: "Що бачить супутник",
        html: `<p>Кожна точка на карті — піксель 375 × 375 м, де супутник побачив вогонь. Що світліша точка, то потужніша пожежа, як на головній карті.</p>
          <div class="facts"><div><span>Площа вогню</span><b>≈ ${km1(c.areaKm2)}</b><span>км²</span></div><div><span>Уздовж</span><b>${km1(c.lengthKm)}</b><span>км</span></div><div><span>Найсильніша точка</span><b>${strongest.frp.toFixed(0)}</b><span>МВт</span></div></div>`,
        map(m, layer) {
          const renderer = L.canvas({ padding: 0.3 });
          fires.forEach((f) => firePointMarker(f, renderer).addTo(layer));
          m.flyToBounds(L.latLngBounds(fires.map((f) => [f.lat, f.lon])).pad(0.6), { duration: 1.2, maxZoom: 13 });
        },
      },
      {
        title: "Погода на місці",
        html: w ? `<p>Вітер вирішує, куди піде фронт. Стрілка на карті показує, куди він дме.</p>
          <div class="facts"><div><span>Повітря</span><b>${fmt(w.temperature, "°", 0)}</b></div><div><span>Вологість</span><b>${fmt(w.humidity, "%")}</b></div><div><span>Вітер</span><b>${fmt(w.wind_speed, "")}</b><span>км/год, з ${w.wind_direction == null ? "—" : compass(w.wind_direction)}</span></div></div>
          ${lvl ? `<p class="story-risk"><span class="risk-swatch" data-level="${lvlN}"></span><span>Ризик пожежі тут: <b>${lvlN} з 5</b>, ${lvl.label.toLowerCase()} (індекс ${risk.score})${risk.stub ? ` <span class="note-demo">демо</span>` : ""}</span></p>` : ""}`
          : `<div class="empty-state"><b>Погоду не вдалося завантажити</b><span>Сервер погоди не відповів. Спробуйте оновити сторінку пізніше.</span></div>`,
        map(m, layer) {
          const renderer = L.canvas({ padding: 0.3 });
          fires.forEach((f) => firePointMarker(f, renderer).addTo(layer));
          if (w?.wind_direction != null) L.marker([c.lat, c.lon], { icon: L.divIcon({ className: "wind-big", html: `<span style="transform:rotate(${windTo}deg)">${FS.icon("arrow-up")}</span>`, iconSize: [0, 0] }), interactive: false }).addTo(layer);
          m.flyTo([c.lat, c.lon], 10, { duration: 1 });
        },
      },
      simChapter(sim, "Модель бере вітер і вологість просто зараз і показує, яку площу вогонь може охопити за добу, якщо його не гасити."),
      {
        title: "Що це означає",
        html: `<p>Якщо поруч є села, люди мають знати напрямок вітру і два шляхи виїзду. Пожежна служба — <b>101</b>, єдиний номер екстрених служб — <b>112</b>.</p>
          <div class="row-btns"><a class="btn-main" href="#kraj/${c.lat.toFixed(4)},${c.lon.toFixed(4)},${encodeURIComponent(region.split(", ")[1] || "Місце пожежі")}">Ризик на тиждень тут</a><a class="btn-ghost" href="#fires">Інші пожежі</a></div>`,
        map(m, layer) {
          const renderer = L.canvas({ padding: 0.3 });
          fires.forEach((f) => firePointMarker(f, renderer).addTo(layer));
          L.circle([c.lat, c.lon], { radius: 20000, color: mapLine("on-ink"), weight: 1.5, dashArray: "4 6", fill: false, interactive: false }).addTo(layer);
          m.flyTo([c.lat, c.lon], 8.5, { duration: 1 });
        },
      },
    ],
  };
}

async function historyStory(f) {
  const areaKm2 = f.area_ha / 100;
  const rArea = Math.sqrt((f.area_ha * 1e4) / Math.PI);
  const rKyiv = Math.sqrt((KYIV_AREA_KM2 * 1e6) / Math.PI);
  const sim = await fetchSimulation(f.lat, f.lon, 24);
  const year = historyYear(f);
  const demo = historyList?.stub ? ` <span class="note-demo">демо-дані</span>` : "";
  return {
    title: f.name,
    sub: `${[year, escapeHtml(f.country || "")].filter(Boolean).join(" · ")}${demo}`,
    stepData: [
      "",
      "",
      `${escapeHtml(f.name)} почалася ${formatHistoryDate(f.start)}. Причина: ${escapeHtml((f.cause || "невідома").toLowerCase())}.`,
      f.summary ? escapeHtml(f.summary) : "",
      `Згоріло ${formatNumber(f.area_ha)} га — ${kyivComparison(areaKm2)}.${f.deaths ? ` Загинули ${formatNumber(f.deaths)} ${pluralUk(f.deaths, ["людина", "людини", "людей"])}.` : ""}`,
      "",
    ],
    chapters: [
      {
        title: "Де і коли",
        html: `<div class="facts"><div><span>Початок</span><b class="facts-date">${formatHistoryDate(f.start)}</b></div></div><p>Причина: ${escapeHtml(f.cause || "невідома")}.</p>`,
        map(m, layer) {
          L.marker([f.lat, f.lon], { icon: L.divIcon({ className: "place-pin", iconSize: [0, 0] }), interactive: false }).addTo(layer);
          m.flyTo([f.lat, f.lon], 8, { duration: 1.4 });
        },
      },
      {
        title: "Масштаб",
        html: `<p>Вогонь пройшов <b>${formatNumber(f.area_ha)} га</b>, тобто ${kyivComparison(areaKm2)}.</p><p class="muted">Темне коло — площа згарища, пунктир — Київ у тому самому масштабі. Межі кола умовні: справжня пожежа мала неправильну форму.</p>`,
        map(m, layer) {
          const a = L.circle([f.lat, f.lon], { radius: rArea, color: mapLine("scar"), weight: 2.5, fillColor: mapLine("scar"), fillOpacity: 0.35, interactive: false }).addTo(layer);
          L.circle([f.lat, f.lon], { radius: rKyiv, color: mapLine("on-ink"), weight: 2, dashArray: "6 6", fill: false, interactive: false }).addTo(layer);
          m.flyToBounds(a.getBounds().extend(L.latLng(f.lat, f.lon).toBounds(rKyiv * 2)).pad(0.15), { duration: 1.2 });
        },
      },
      simChapter(sim, "Так могла б поширюватися пожежа в цьому місці за сьогоднішньої погоди. Це модель, а не запис тієї пожежі."),
      {
        title: "Наслідки",
        html: `<div class="facts">${f.deaths ? `<div><span>Загинули</span><b>${formatNumber(f.deaths)}</b><span>${pluralUk(f.deaths, ["людина", "людини", "людей"])}</span></div>` : ""}<div><span>Площа</span><b>${formatNumber(f.area_ha)}</b><span>га</span></div></div>
          <p>Більшість великих пожеж починаються з людини: багаття, іскри з ЛЕП, підпал сухої трави. У спеку й вітер вони за години стають некерованими.</p>
          <div class="row-btns"><a class="btn-main" href="#kraj/${f.lat},${f.lon},${encodeURIComponent(f.name)}">Ризик тут сьогодні</a><a class="btn-ghost" href="#history">Інші пожежі</a></div>`,
        map(m, layer) {
          L.circle([f.lat, f.lon], { radius: rArea, color: mapLine("scar"), weight: 1.5, fillColor: mapLine("fire-halo"), fillOpacity: 0.5, interactive: false }).addTo(layer);
          m.flyTo([f.lat, f.lon], 9, { duration: 1 });
        },
      },
    ],
  };
}

registerPage("fire", renderReport);
