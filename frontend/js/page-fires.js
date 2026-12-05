// Сторінки «Пожежі» (найбільші пожежі зараз), «Історія» (великі пожежі минулого)
// і «Пожежа зсередини» — розповідь про одну пожежу: гортаєш текст, а карта поруч веде за ним.

let firesTop = null;      // найбільші пожежі зараз (групи точок)
let historyList = null;   // великі пожежі минулого

async function getTopFires() {
  await whenFiresReady();
  if (!firesTop) {
    firesTop = fireLayer._multiClusters.slice().sort((a, b) => b.count - a.count).slice(0, 9);
    // Регіон підписуємо за часовим поясом з /api/weather (зворотного геокодування в нас немає).
    await Promise.all(firesTop.map(async (c) => {
      try { c.weather = await getJson(`/api/weather?lat=${c.lat.toFixed(4)}&lon=${c.lon.toFixed(4)}`); } catch { c.weather = null; }
      c.region = regionFromTimezone(c.weather?.timezone) || `${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}°`;
    }));
  }
  return firesTop;
}

function clusterTimes(c) {
  const t = c.members.map((i) => fireLayer._rows[i][fireLayer._field.time]);
  return { first: Math.min(...t), last: Math.max(...t) };
}

// ---------- «Пожежі» ----------
async function renderFiresList() {
  const el = pageSection("fires");
  el.innerHTML = `<div class="page-wrap"><div class="kicker">Пожежі зараз</div><h1>Найбільші пожежі за добу</h1>
    <p class="lead">Супутник VIIRS бачить Землю «пікселями» 375 × 375 м. Велика пожежа — це багато сусідніх пікселів. Нижче — девʼять найбільших за останню добу.</p>
    <div class="cards" id="fires-cards"><p class="muted">Завантаження…</p></div></div>`;
  const top = await getTopFires();
  el.querySelector("#fires-cards").innerHTML = top.map((c, n) => `
    <a class="card" href="#fire/c/${fireLayer._clusters.indexOf(c)}">
      <span class="card-num">${n + 1}</span>
      <span class="card-place">${escapeHtml(c.region)}</span>
      <span class="card-big">${c.count}<small> точок</small></span>
      <span class="card-row"><span>≈ ${c.areaKm2.toFixed(1)} км²</span><span>${c.lengthKm.toFixed(1)} км уздовж</span><span>${Math.round(c.sumFrp).toLocaleString("uk-UA")} МВт</span></span>
    </a>`).join("");
}

// ---------- «Історія» ----------
async function renderHistoryList() {
  const el = pageSection("history");
  if (!historyList) historyList = await fetchHistoricalFires();
  const fires = historyList.fires.slice().sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const maxArea = Math.max(...fires.map((f) => f.area_ha || 0));
  el.innerHTML = `<div class="page-wrap"><div class="kicker">Історія</div><h1>Великі пожежі минулого</h1>
    <p class="lead">Коло — площа згарища, пунктир — площа Києва в тому самому масштабі. Оберіть пожежу, щоб прочитати її історію.${historyList.stub ? " <span class=\"muted\">(демо-дані)</span>" : ""}</p>
    <div class="cards">${fires.map((f) => {
      const r = 46 * Math.sqrt((f.area_ha || 0) / maxArea);
      const rk = 46 * Math.sqrt((KYIV_AREA_KM2 * 100) / maxArea);
      return `<a class="card hist" href="#fire/h/${encodeURIComponent(f.id)}">
        <svg viewBox="-50 -50 100 100" class="hist-svg"><circle r="${Math.max(1.5, r).toFixed(1)}" class="hist-area"/><circle r="${rk.toFixed(1)}" class="hist-kyiv"/></svg>
        <span><span class="card-country">${historyYear(f) || ""} · ${escapeHtml(f.country)}</span><span class="card-title">${escapeHtml(f.name)}</span></span>
        <span class="card-row"><span>${formatNumber(f.area_ha)} га</span>${f.deaths ? `<span class="bad">загиблих ${formatNumber(f.deaths)}</span>` : ""}</span>
      </a>`;
    }).join("")}</div></div>`;
}

// ---------- «Пожежа зсередини» ----------
let reportMap = null;
let reportLayer = null;
let reportObserver = null;
let reportSimTimer = null;

async function renderReport(params) {
  const el = pageSection("fire");
  const [kind, id] = params;
  el.innerHTML = `<div class="split"><div class="split-text" id="report-text"><p class="muted">Завантаження…</p></div><div class="split-map"><div id="report-map" class="page-map"></div></div></div>`;
  if (reportMap) { reportMap.remove(); reportMap = null; }
  clearInterval(reportSimTimer);
  reportMap = makePageMap(el.querySelector("#report-map"));
  reportLayer = L.layerGroup().addTo(reportMap);

  let story;
  if (kind === "h") {
    if (!historyList) historyList = await fetchHistoricalFires();
    const f = historyList.fires.find((x) => x.id === id);
    if (!f) { el.querySelector("#report-text").innerHTML = `<p>Пожежу не знайдено. <a href="#history">До історії</a></p>`; return; }
    story = await historyStory(f);
  } else {
    await whenFiresReady();
    const c = fireLayer._clusters[+id];
    if (!c) { el.querySelector("#report-text").innerHTML = `<p>Цієї пожежі вже немає в даних. <a href="#fires">До списку</a></p>`; return; }
    story = await activeStory(c);
  }

  const text = el.querySelector("#report-text");
  text.innerHTML = `<a class="back" href="#${kind === "h" ? "history" : "fires"}">← ${kind === "h" ? "Історія" : "Усі пожежі"}</a>
    <div class="kicker">${story.kicker}</div><h1>${escapeHtml(story.title)}</h1><p class="lead">${story.lead}</p>
    ${story.chapters.map((ch, i) => `<section class="chapter" data-i="${i}"><div class="chapter-num">${String(i + 1).padStart(2, "0")}</div><h2>${ch.title}</h2>${ch.html}</section>`).join("")}
    <div class="chapter-end"></div>`;

  // Карта реагує на розділ, який зараз посередині екрана.
  let current = -1;
  const show = (i) => {
    if (i === current) return;
    current = i;
    text.querySelectorAll(".chapter").forEach((s) => s.classList.toggle("is-active", +s.dataset.i === i));
    clearInterval(reportSimTimer);
    reportLayer.clearLayers();
    story.chapters[i].map(reportMap, reportLayer, text.querySelector(`.chapter[data-i="${i}"]`));
  };
  if (reportObserver) reportObserver.disconnect();
  reportObserver = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) show(+e.target.dataset.i);
  }, { root: window.matchMedia("(max-width: 800px)").matches ? null : pagesRoot, rootMargin: "-40% 0px -50% 0px" });
  text.querySelectorAll(".chapter").forEach((s) => reportObserver.observe(s));
  setTimeout(() => { reportMap.invalidateSize(); show(0); }, 60);
}

// Розділ із симуляцією: відтворюємо поширення по годинах, повзунок під текстом.
function simChapter(sim, note) {
  return {
    title: "Куди піде вогонь",
    html: `<p>${note}</p>
      <div class="sim-mini"><button type="button" class="sim-mini-play">▶</button><input type="range" min="0" max="${sim.hours}" step="1" value="0" aria-label="Година"><b class="sim-mini-h">0 год</b></div>
      <div class="facts"><div><span>Через ${sim.hours} год</span><b class="sim-mini-area">—</b><span>гектарів</span></div><div><span>Вітер</span><b>${fmt(sim.weather.wind_speed, "")}</b><span>км/год, з ${sim.weather.wind_direction == null ? "—" : compass(sim.weather.wind_direction)}</span></div></div>
      ${sim.stub ? `<p class="muted small">Модель спрощена (демо), поки сервер не рахує справжню.</p>` : ""}`,
    map(m, layer, section) {
      const renderer = L.canvas({ padding: 0.3 });
      const range = section.querySelector("input");
      const label = section.querySelector(".sim-mini-h");
      const area = section.querySelector(".sim-mini-area");
      area.textContent = formatNumber(simAreaHa(sim, sim.hours));
      let cells = null;
      const draw = (h) => {
        if (cells) layer.removeLayer(cells);
        cells = simCellsLayer(sim, h, renderer).addTo(layer);
        range.value = h;
        label.textContent = `${h} год`;
      };
      L.marker([sim.lat, sim.lon], { icon: L.divIcon({ className: "place-pin", iconSize: [0, 0] }), interactive: false }).addTo(layer);
      const pts = sim.cells.map((c) => [c[0], c[1]]);
      if (pts.length) m.flyToBounds(L.latLngBounds(pts).pad(0.25), { duration: 1.2, maxZoom: 13 });
      const play = () => {
        clearInterval(reportSimTimer);
        let h = 0;
        draw(0);
        reportSimTimer = setInterval(() => { h += 1; draw(h); if (h >= sim.hours) clearInterval(reportSimTimer); }, Math.max(60, 5000 / sim.hours));
      };
      range.oninput = () => { clearInterval(reportSimTimer); draw(+range.value); };
      section.querySelector(".sim-mini-play").onclick = play;
      play();
    },
  };
}

async function activeStory(c) {
  const { first, last } = clusterTimes(c);
  const w = c.weather || await getJson(`/api/weather?lat=${c.lat.toFixed(4)}&lon=${c.lon.toFixed(4)}`).catch(() => null);
  const region = c.region || regionFromTimezone(w?.timezone);
  const [risk, sim] = await Promise.all([fetchRisk(c.lat, c.lon).catch(() => null), fetchSimulation(c.lat, c.lon, 24)]);
  const fires = c.members.map((i) => fireLayer.getFire(i));
  const strongest = fires.reduce((a, f) => (f.frp > a.frp ? f : a));
  const when = (t) => new Date(t * 1000).toLocaleString("uk-UA", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const windTo = w?.wind_direction == null ? 0 : (w.wind_direction + 180) % 360;

  return {
    kicker: `Пожежа зараз · ${escapeHtml(region)}`,
    title: `${c.count} точок вогню`,
    lead: `Супутник бачить цю пожежу з ${when(first)}. Останнє спостереження — ${timeAgo(last)}. Координати центру: ${c.lat.toFixed(4)}°, ${c.lon.toFixed(4)}°.`,
    chapters: [
      {
        title: "Що бачить супутник",
        html: `<p>Кожна точка на карті — піксель 375 × 375 м, де супутник побачив вогонь. Колір — потужність, як на головній карті.</p>
          <div class="facts"><div><span>Площа вогню</span><b>≈ ${c.areaKm2.toFixed(1)}</b><span>км²</span></div><div><span>Уздовж</span><b>${c.lengthKm.toFixed(1)}</b><span>км</span></div><div><span>Найсильніша точка</span><b>${strongest.frp.toFixed(0)}</b><span>МВт</span></div></div>`,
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
          ${risk && !risk.sea ? `<p>Індекс ризику тут: <b style="color:${riskLevel(risk.score).color}">${risk.score}</b>, ${riskLevel(risk.score).label.toLowerCase()}.</p>` : ""}` : `<p class="muted">Погоду не вдалося завантажити.</p>`,
        map(m, layer) {
          const renderer = L.canvas({ padding: 0.3 });
          fires.forEach((f) => firePointMarker(f, renderer).addTo(layer));
          L.marker([c.lat, c.lon], { icon: L.divIcon({ className: "wind-big", html: `<span style="transform:rotate(${windTo}deg)">➜</span>`, iconSize: [0, 0] }), interactive: false }).addTo(layer);
          m.flyTo([c.lat, c.lon], 10, { duration: 1 });
        },
      },
      simChapter(sim, "Модель бере вітер і вологість просто зараз і показує, яку площу вогонь може охопити за добу, якщо його не гасити."),
      {
        title: "Що це означає",
        html: `<p>Якщо поруч є села, люди мають знати напрямок вітру і два шляхи виїзду. Пожежна служба — <b>101</b>, єдиний номер — <b>112</b>.</p>
          <div class="row-btns"><a class="btn-main" href="#kraj/${c.lat.toFixed(4)},${c.lon.toFixed(4)},${encodeURIComponent(region.split(" · ")[1] || "Місце пожежі")}">Ризик на тиждень тут</a><a class="btn-ghost" href="#fires">Інші пожежі</a></div>`,
        map(m, layer) {
          const renderer = L.canvas({ padding: 0.3 });
          fires.forEach((f) => firePointMarker(f, renderer).addTo(layer));
          L.circle([c.lat, c.lon], { radius: 20000, color: "#fff", weight: 1, dashArray: "4 6", fill: false }).addTo(layer);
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
  return {
    kicker: `Історія · ${historyYear(f) || ""}`,
    title: f.name,
    lead: `${escapeHtml(f.country)}. ${escapeHtml(f.summary || "")}`,
    chapters: [
      {
        title: "Початок",
        html: `<p>Дата: <b>${formatHistoryDate(f.start)}</b>.</p><p>Причина: ${escapeHtml(f.cause || "невідома")}.</p>`,
        map(m, layer) {
          L.marker([f.lat, f.lon], { icon: L.divIcon({ className: "place-pin", iconSize: [0, 0] }), interactive: false }).addTo(layer);
          m.flyTo([f.lat, f.lon], 8, { duration: 1.4 });
        },
      },
      {
        title: "Масштаб",
        html: `<p>Вогонь пройшов <b>${formatNumber(f.area_ha)} га</b>, тобто ${kyivComparison(areaKm2)}.</p><p class="muted">Помаранчеве коло — площа згарища, пунктир — Київ у тому самому масштабі. Кордони кола умовні: справжня пожежа мала неправильну форму.</p>`,
        map(m, layer) {
          const a = L.circle([f.lat, f.lon], { radius: rArea, color: "#ff5a1f", weight: 2.5, fillColor: "#ff5a1f", fillOpacity: 0.25 }).addTo(layer);
          L.circle([f.lat, f.lon], { radius: rKyiv, color: "#fff", weight: 2, dashArray: "6 6", fill: false }).addTo(layer);
          m.flyToBounds(a.getBounds().extend(L.latLng(f.lat, f.lon).toBounds(rKyiv * 2)).pad(0.15), { duration: 1.2 });
        },
      },
      simChapter(sim, "Так могла б поширюватися пожежа в цьому місці за сьогоднішньої погоди. Це модель, а не запис тієї пожежі."),
      {
        title: "Наслідки",
        html: `${f.deaths ? `<div class="facts"><div><span>Загиблих</span><b class="bad">${formatNumber(f.deaths)}</b></div><div><span>Площа</span><b>${formatNumber(f.area_ha)}</b><span>га</span></div></div>` : `<div class="facts"><div><span>Площа</span><b>${formatNumber(f.area_ha)}</b><span>га</span></div></div>`}
          <p>Більшість великих пожеж починаються з людини: багаття, іскри з ЛЕП, підпал сухої трави. У спеку й вітер вони за години стають некерованими.</p>
          <div class="row-btns"><a class="btn-main" href="#kraj/${f.lat},${f.lon},${encodeURIComponent(f.name)}">Ризик тут сьогодні</a><a class="btn-ghost" href="#history">Інші пожежі</a></div>`,
        map(m, layer) {
          L.circle([f.lat, f.lon], { radius: rArea, color: "#ff5a1f", weight: 1.5, fillColor: "#1a0d08", fillOpacity: 0.45 }).addTo(layer);
          m.flyTo([f.lat, f.lon], 9, { duration: 1 });
        },
      },
    ],
  };
}

registerPage("fires", renderFiresList);
registerPage("history", renderHistoryList);
registerPage("fire", renderReport);
routePage();
