// «Пожежа зсередини»: заголовок пожежі, потім реальні розділи, які веде скрол: карта, погода, симуляція.
// #fire/c/<індекс у fireLayer._clusters> — пожежа зараз, #fire/h/<id> — пожежа з історії.

let reportMap = null;
let reportLayer = null;
let reportObserver = null;
let reportSimTimer = null;

function pluralUk(n, [one, few, many]) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

const km1 = (v) => v.toLocaleString("uk-UA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });


// Загальні тексти етапів. Вони про те, як розвивається будь-яка лісова пожежа; дані цієї пожежі — окремим рядком.
async function renderReport(params) {
  const el = pageSection("fire");
  const [kind, id] = params;
  const isHist = kind === "h";
  if (reportMap) { reportMap.remove(); reportMap = null; }
  clearInterval(reportSimTimer);

  // Заголовок — одразу, до запитів: на нього перетікає рядок зі списку (view-transition-name: fire-title).
  const known = !isHist && fireLayer._clusters ? fireLayer._clusters[+id] : null;
  const head0 = isHist ? (historyList?.fires.find((x) => x.id === id)?.name || "Пожежа з історії") : (known?.region?.split(", ").pop() || "Пожежа зараз");
  el.innerHTML = storyShellHtml(isHist, head0);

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

  el.querySelector(".story-title").textContent = story.title;
  el.querySelector(".story-sub").innerHTML = story.sub;
  renderStoryData(el, story, isHist);
}

const storyMobile = () => window.matchMedia("(max-width: 800px)").matches;

function storyMissing(el, text, href, label) {
  el.innerHTML = `<div class="page-wrap"><div class="empty-state"><b>${text}</b><a class="btn-ghost" href="${href}">${label}</a></div></div>`;
}

function storyShellHtml(isHist, title) {
  const back = isHist ? ["#history", "Історія"] : ["#fires", "Усі пожежі"];
  return `
  <header class="fire-head">
    <a class="back" href="${back[0]}">${FS.icon("arrow-left", "icon-sm")} ${back[1]}</a>
    <h1 class="story-title">${escapeHtml(title)}</h1>
    <p class="story-sub"><span class="loading-line" aria-label="Завантаження"></span></p>
  </header>
  <div class="story-data" id="story-data">
    <div class="split"><div class="split-text" id="report-text"><div class="skeleton" style="height:180px"></div></div><div class="split-map"><div id="report-map" class="page-map"></div></div></div>
  </div>`;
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
