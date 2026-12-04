// Симуляція «Що, якщо загориться тут?»: кнопка у вікні точки на карті, панель з вибором годин і таймлайном,
// клітинки вогню на карті. Дані — з simulation-data.js (бекенд /api/simulate або заглушка).

const SIM_BURN_HOURS = 2;        // скільки годин клітинка «горить», перш ніж стати згарищем
const SIM_PLAY_TOTAL_MS = 6000;  // скільки триває програвання всього таймлайну

const simPanel = document.getElementById("sim-panel");
const SIM_PANEL_EMPTY = simPanel.innerHTML;

map.createPane("simPane");
map.getPane("simPane").style.zIndex = 380;          // над шаром ризику (350), під маркерами (400)
map.getPane("simPane").style.pointerEvents = "none"; // кліки проходять на карту
const simRenderer = L.canvas({ pane: "simPane", padding: 0.3 });

const SIM_STYLES = {
  future:  { stroke: false, fillOpacity: 0 },
  new:     { stroke: false, fillColor: "#ffd23f", fillOpacity: 0.95 }, // щойно спалахнуло
  burning: { stroke: false, fillColor: "#ff5a1f", fillOpacity: 0.9 },
  burned:  { stroke: false, fillColor: "#4a1a12", fillOpacity: 0.8 },
};

let simHours = SIM_DEFAULT_HOURS;
let simPoint = null;     // { lat, lon } — де «підпалили»
let sim = null;          // поточний результат + підготовлені дані
let simRequestId = 0;
let simPlayTimer = null;
let simLayer = null;
let simMarker = null;

// ---------- вікно точки на карті ----------

// Точку обирає weather.js. Клік по пожежі: кнопку додаємо у вікно пожежі (його відкриває fires.js),
// клік по порожньому місцю: відкриваємо маленьке вікно лише з кнопкою.
onPointSelected(({ lat, lon, fire, popup }) => {
  const box = document.createElement("div");
  box.className = "sim-popup";
  box.innerHTML = `
    <button type="button" class="sim-popup-btn">🔥 ${fire ? "Як пошириться ця пожежа?" : "Що, якщо загориться тут?"}</button>
    <div class="sim-popup-hint">${isLand(lat, lon)
      ? "Покаже, як вогонь пошириться за вітром"
      : "Схоже, тут вода — результат буде умовним"}</div>`;
  box.querySelector("button").addEventListener("click", () => {
    map.closePopup();
    runSimulation(lat, lon);
  });

  if (popup) {
    const wrapper = document.createElement("div");
    const content = popup.getContent();
    if (typeof content === "string") wrapper.innerHTML = content;
    else wrapper.appendChild(content);
    box.classList.add("sim-popup-inline");
    wrapper.appendChild(box);
    popup.setContent(wrapper);
    return;
  }
  L.popup({ className: "sim-popup-wrap", offset: [0, -6], autoPanPadding: [40, 40] })
    .setLatLng([lat, lon])
    .setContent(box)
    .openOn(map);
});

// ---------- запуск ----------

async function runSimulation(lat, lon, hours = simHours) {
  stopSimPlay();
  simPoint = { lat, lon };
  simHours = hours;
  const requestId = ++simRequestId;

  simPanel.innerHTML = `<h2>Симуляція пожежі</h2><p class="muted">Моделюємо ${hours} год поширення вогню…</p>`;
  scrollSidebarToSimPanel();
  try {
    const result = await fetchSimulation(lat, lon, hours);
    if (requestId !== simRequestId) return;
    sim = prepareSimulation(result);
    drawSimulation();
    renderSimPanel();
    setSimHour(0);
    playSim();
  } catch (err) {
    if (requestId !== simRequestId) return;
    simPanel.innerHTML = `<h2>Симуляція пожежі</h2><p class="error">Не вдалося змоделювати: ${escapeHtml(err.message)}</p>`;
  }
}

// Панель внизу бічної колонки — прокручуємо саму колонку (не всю сторінку), щоб панель було видно.
function scrollSidebarToSimPanel() {
  const sidebar = simPanel.closest(".sidebar");
  if (!sidebar) return;
  const top = sidebar.scrollTop + simPanel.getBoundingClientRect().top - sidebar.getBoundingClientRect().top - 12;
  sidebar.scrollTo({ top, behavior: "smooth" });
}

// Сортуємо клітинки за часом і заздалегідь рахуємо площу та відстань фронту для кожної години.
function prepareSimulation(result) {
  const hours = Math.max(1, Math.round(result.hours));
  const cells = result.cells
    .map(([lat, lon, t]) => ({ lat, lon, t: Number(t) || 0, state: null }))
    .sort((a, b) => a.t - b.t);
  const cellHa = (result.cell_size_m * result.cell_size_m) / 10000;
  const kmPerDegLat = 111.32;
  const kmPerDegLon = 111.32 * Math.max(0.05, Math.cos(result.lat * Math.PI / 180));

  const areaHa = [], frontKm = [];
  let k = 0, maxKm = 0;
  for (let h = 0; h <= hours; h++) {
    while (k < cells.length && cells[k].t <= h) {
      const c = cells[k++];
      maxKm = Math.max(maxKm, Math.hypot((c.lat - result.lat) * kmPerDegLat, (c.lon - result.lon) * kmPerDegLon));
    }
    areaHa.push(k * cellHa);
    frontKm.push(maxKm);
  }

  // Куди зрушилося згарище: від точки займання до «центру ваги» всіх клітинок.
  let sx = 0, sy = 0;
  for (const c of cells) { sx += (c.lon - result.lon) * kmPerDegLon; sy += (c.lat - result.lat) * kmPerDegLat; }
  const shiftKm = cells.length ? Math.hypot(sx, sy) / cells.length : 0;
  const cellKm = result.cell_size_m / 1000;
  const heading = shiftKm > cellKm ? (Math.atan2(sx, sy) * 180 / Math.PI + 360) % 360 : null;

  return { ...result, hours, cells, areaHa, frontKm, heading, hour: 0, kmPerDegLat, kmPerDegLon };
}

// ---------- карта ----------

function drawSimulation() {
  clearSimMap();
  const halfLat = sim.cell_size_m / 2000 / sim.kmPerDegLat;
  const halfLon = sim.cell_size_m / 2000 / sim.kmPerDegLon;
  simLayer = L.layerGroup();
  for (const c of sim.cells) {
    c.state = "future";
    c.rect = L.rectangle([[c.lat - halfLat, c.lon - halfLon], [c.lat + halfLat, c.lon + halfLon]],
      { ...SIM_STYLES.future, renderer: simRenderer, interactive: false });
    simLayer.addLayer(c.rect);
  }
  simLayer.addTo(map);
  simMarker = L.marker([sim.lat, sim.lon], {
    icon: L.divIcon({ className: "sim-ignition", html: "🔥", iconSize: [24, 24] }),
    interactive: false,
    keyboard: false,
  }).addTo(map);

  const bounds = L.latLngBounds(sim.cells.map((c) => [c.lat, c.lon])).pad(0.25);
  if (bounds.isValid()) map.fitBounds(bounds, { maxZoom: 13 });
}

function clearSimMap() {
  if (simLayer) map.removeLayer(simLayer);
  if (simMarker) map.removeLayer(simMarker);
  simLayer = simMarker = null;
}

function cellState(cell, hour) {
  if (cell.t > hour) return "future";
  const age = hour - cell.t;
  if (age < 1) return "new";
  if (age < SIM_BURN_HOURS) return "burning";
  return "burned";
}

function setSimHour(hour) {
  if (!sim) return;
  hour = Math.max(0, Math.min(sim.hours, Math.round(Number(hour) || 0)));
  sim.hour = hour;
  for (const c of sim.cells) {
    const state = cellState(c, hour);
    if (state !== c.state) { c.state = state; c.rect.setStyle(SIM_STYLES[state]); } // оновлюємо лише змінені
  }
  refreshSimPanel();
}

// ---------- програвання ----------

function playSim() {
  if (!sim) return;
  stopSimPlay();
  if (sim.hour >= sim.hours) setSimHour(0);
  const step = Math.max(80, Math.min(600, SIM_PLAY_TOTAL_MS / sim.hours));
  simPlayTimer = setInterval(() => {
    if (!sim || sim.hour >= sim.hours) return stopSimPlay();
    setSimHour(sim.hour + 1);
  }, step);
  refreshSimPlayButton();
}

function stopSimPlay() {
  clearInterval(simPlayTimer);
  simPlayTimer = null;
  refreshSimPlayButton();
}

function refreshSimPlayButton() {
  const button = simPanel.querySelector(".sim-play");
  if (!button) return;
  const playing = Boolean(simPlayTimer);
  button.textContent = playing ? "⏸" : "▶";
  button.title = playing ? "Пауза" : "Програти";
  button.setAttribute("aria-label", button.title);
}

// ---------- панель ----------

function fmtArea(ha) {
  if (ha < 100) return `${ha < 10 ? ha.toFixed(1) : Math.round(ha)} га`;
  return `${(ha / 100).toFixed(ha < 1000 ? 1 : 0)} км²`;
}

function simHourLabel(hour) {
  return hour === 0 ? "Займання" : `Через ${hour} год`;
}

// Графік площі згарища по годинах; вертикальна лінія — вибрана година.
function simChartSvg() {
  const width = 300, height = 70, top = 6, bottom = 16;
  const plot = height - top - bottom;
  const maxArea = Math.max(...sim.areaHa, 0.01);
  const x = (h) => (h / sim.hours) * width;
  const y = (a) => top + plot * (1 - a / maxArea);
  const line = sim.areaHa.map((a, h) => `${x(h).toFixed(1)},${y(a).toFixed(1)}`).join(" ");
  const ticks = [0, Math.round(sim.hours / 2), sim.hours]
    .map((h, i) => `<text x="${x(h)}" y="${height - 3}" text-anchor="${["start", "middle", "end"][i]}">${h} год</text>`).join("");
  return `
    <svg class="sim-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Площа згарища по годинах">
      <polygon points="0,${top + plot} ${line} ${width},${top + plot}" class="sim-chart-area"/>
      <polyline points="${line}" class="sim-chart-line"/>
      <line class="sim-chart-cursor" x1="0" x2="0" y1="${top}" y2="${top + plot}"/>
      ${ticks}
      <rect x="0" y="0" width="${width}" height="${height}" fill="transparent" class="sim-chart-hit"/>
    </svg>`;
}

function renderSimPanel() {
  const w = sim.weather || {};
  const hoursButtons = SIM_HOURS_OPTIONS.map((h) =>
    `<button type="button" class="sim-hours-btn${h === sim.hours ? " is-selected" : ""}" data-hours="${h}">${h} год</button>`).join("");
  const windTo = w.wind_direction == null ? null : (w.wind_direction + 180) % 360;
  simPanel.innerHTML = `
    <h2>Симуляція пожежі ${sim.stub ? `<span class="badge" title="Бекенд ще не віддає /api/simulate. Вітер, вологість і температура справжні, модель поширення спрощена.">демо-дані</span>` : ""}</h2>
    <div class="coords">${sim.lat.toFixed(3)}°, ${sim.lon.toFixed(3)}° · клітинка ${sim.cell_size_m} м</div>
    <div class="sim-hours" role="group" aria-label="Скільки годин моделювати">${hoursButtons}</div>
    <div class="sim-weather">
      ${windTo == null ? "" : `<span class="wind-arrow" style="transform: rotate(${windTo}deg)">↑</span>`}
      Вітер ${fmt(w.wind_speed, " км/год")}${windTo == null ? "" : `, дме на ${compass(windTo)}`}${w.humidity == null ? "" : ` · вологість ${fmt(w.humidity, "%")}`}
    </div>
    <div class="grid sim-stats">
      <div class="cell"><div class="label">Площа згарища</div><div class="value sim-area"></div></div>
      <div class="cell"><div class="label">Фронт від точки</div><div class="value sim-front"></div></div>
      <div class="cell"><div class="label">Зараз горить</div><div class="value sim-burning"></div></div>
      <div class="cell"><div class="label">Куди йде вогонь</div><div class="value">${sim.heading == null ? "у всі боки" : `
        <span class="wind-arrow" style="transform: rotate(${sim.heading}deg)">↑</span> на ${compass(sim.heading)}`}</div></div>
    </div>
    <h3>Таймлайн</h3>
    <div class="sim-timeline">
      <button type="button" class="sim-play">▶</button>
      <div class="sim-timeline-main">
        <div class="sim-hour-label"></div>
        <input class="sim-range" type="range" min="0" max="${sim.hours}" step="1" value="${sim.hour}" aria-label="Година симуляції">
      </div>
    </div>
    ${simChartSvg()}
    <div class="sim-legend">
      <span><i style="background:${SIM_STYLES.new.fillColor}"></i>спалахнуло</span>
      <span><i style="background:${SIM_STYLES.burning.fillColor}"></i>горить</span>
      <span><i style="background:${SIM_STYLES.burned.fillColor}"></i>згарище</span>
    </div>
    <button type="button" class="sim-clear">Очистити</button>`;
  refreshSimPlayButton();
}

function refreshSimPanel() {
  if (!sim || !simPanel.querySelector(".sim-range")) return;
  const h = sim.hour;
  const burning = sim.cells.reduce((n, c) => n + (c.state === "new" || c.state === "burning"), 0);
  simPanel.querySelector(".sim-range").value = h;
  simPanel.querySelector(".sim-hour-label").innerHTML = `<b>${simHourLabel(h)}</b> <span class="muted">з ${sim.hours} год</span>`;
  simPanel.querySelector(".sim-area").textContent = fmtArea(sim.areaHa[h]);
  simPanel.querySelector(".sim-front").textContent = `${sim.frontKm[h].toFixed(1)} км`;
  simPanel.querySelector(".sim-burning").textContent = fmtArea((burning * sim.cell_size_m * sim.cell_size_m) / 10000);
  const cx = (h / sim.hours) * 300;
  const cursor = simPanel.querySelector(".sim-chart-cursor");
  cursor.setAttribute("x1", cx);
  cursor.setAttribute("x2", cx);
}

simPanel.addEventListener("input", (event) => {
  if (event.target.classList.contains("sim-range")) { stopSimPlay(); setSimHour(event.target.value); }
});

simPanel.addEventListener("click", (event) => {
  const target = event.target;
  const hoursBtn = target.closest(".sim-hours-btn");
  if (hoursBtn && simPoint) return runSimulation(simPoint.lat, simPoint.lon, Number(hoursBtn.dataset.hours));
  if (target.closest(".sim-play")) return simPlayTimer ? stopSimPlay() : playSim();
  if (target.closest(".sim-clear")) return clearSimulation();
  if (target.closest(".sim-chart-hit") && sim) {
    const svg = target.closest("svg").getBoundingClientRect();
    stopSimPlay();
    setSimHour(((event.clientX - svg.left) / svg.width) * sim.hours);
  }
});

function clearSimulation() {
  stopSimPlay();
  simRequestId++;
  clearSimMap();
  sim = simPoint = null;
  simPanel.innerHTML = SIM_PANEL_EMPTY;
}
