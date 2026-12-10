// Симуляція «Що, якщо загориться тут?»: кнопка у вікні точки на карті, панель-плеєр і вогонь на карті.
// Дані — з simulation-data.js (бекенд /api/simulate або заглушка).
//
// Як кіно (DESIGN.md §6 п. 9): час іде плавно, не стрибками по годинах. Фронт спалахує світлим (--sim-new),
// горить (--sim-burning), а позаду холоне до згарища (--sim-burned). Те саме видно в 3D-сцені (sim-3d.js)
// і на карті (власний canvas-шар: тисячі клітинок перемальовуються за кадр без L.rectangle).

const SIM_BURN_HOURS = 2;       // скільки годин клітинка горить, перш ніж почати холонути
const SIM_COOL_HOURS = 3;       // за скільки годин згарище остаточно «холоне»
const SIM_PLAY_TOTAL_MS = 7000; // скільки триває програвання всього таймлайну

const simPanel = document.getElementById("sim-panel");

map.createPane("simPane");
map.getPane("simPane").style.zIndex = 380;          // над шаром ризику (350), під маркерами (400)
map.getPane("simPane").style.pointerEvents = "none"; // кліки проходять на карту

let simHours = SIM_DEFAULT_HOURS;
let simPoint = null;     // { lat, lon } — де «підпалили»
let sim = null;          // поточний результат + підготовлені дані
let simRequestId = 0;
let simLayer = null;
let simMarker = null;
let simView = null;      // вузли панелі
let simScene = null;     // 3D-сцена (js/sim-3d.js)
let simPlay = null;      // { raf, start, from } під час програвання

// ---------- кольори стану клітинки за віком (години від займання) ----------

const simColors = () => ({
  fresh: FS.rgb("sim-new"), burning: FS.rgb("sim-burning"), burned: FS.rgb("sim-burned"), glow: FS.rgb("fire-3"),
});
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// → [r, g, b, alpha] або null, якщо клітинка ще не загорілась.
function simCellColor(age, c) {
  if (age < 0) return null;
  if (age < 0.6) return [...c.fresh, 0.95];
  if (age < SIM_BURN_HOURS) return [...mix(c.fresh, c.burning, (age - 0.6) / (SIM_BURN_HOURS - 0.6)), 0.92];
  const t = Math.min(1, (age - SIM_BURN_HOURS) / SIM_COOL_HOURS);
  return [...mix(c.burning, c.burned, t), 0.92 - 0.12 * t];
}

// ---------- шар на карті: одне полотно, клітинки за поточним часом ----------

// Зум: полотно масштабується разом з картою (CSS-трансформ) на кожному кадрі — і для звичайної
// анімації (кнопки, flyTo: zoomanim), і для плавного зуму коліщатком/щипком (подія zoom).
// Запас SIM_PAD навколо екрана, щоб при віддаленні краї згарища не обрізались, а перемальовуємо,
// коли картинка вже надто розтягнута чи стиснута, і остаточно — на moveend.
const SIM_PAD = 0.3;

const SimCanvasLayer = L.Layer.extend({
  initialize(simData) { this.sim = simData; this.hour = 0; },

  onAdd(map) {
    this._canvas = L.DomUtil.create("canvas", "sim-canvas leaflet-zoom-animated");
    map.getPane("simPane").appendChild(this._canvas);
    map.on("moveend resize viewreset", this._reset, this);
    map.on("zoomanim", this._animateZoom, this);
    map.on("zoom", this._onZoomFrame, this);
    this._reset();
  },

  onRemove(map) {
    map.off("moveend resize viewreset", this._reset, this);
    map.off("zoomanim", this._animateZoom, this);
    map.off("zoom", this._onZoomFrame, this);
    this._canvas.remove();
  },

  setHour(hour) { this.hour = hour; this._draw(); },

  _reset() {
    const map = this._map;
    if (!map) return;
    const size = map.getSize();
    if (!size.x || !size.y) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const padX = Math.round(size.x * SIM_PAD), padY = Math.round(size.y * SIM_PAD);
    const w = size.x + padX * 2, h = size.y + padY * 2;
    this._topLeft = map.containerPointToLatLng([-padX, -padY]);
    L.DomUtil.setPosition(this._canvas, map.containerPointToLayerPoint([-padX, -padY])); // скидає і масштаб
    this._canvas.width = Math.round(w * dpr);
    this._canvas.height = Math.round(h * dpr);
    this._canvas.style.width = `${w}px`;
    this._canvas.style.height = `${h}px`;
    this._dpr = dpr;
    // Проєкція клітинок для поточного зуму: [x, y] у пікселях світу.
    const zoom = map.getZoom();
    if (this._zoom !== zoom) {
      this._zoom = zoom;
      const s = this.sim;
      this._xy = new Float64Array(s.cells.length * 2);
      s.cells.forEach((c, i) => { const p = map.project([c.lat, c.lon], zoom); this._xy[i * 2] = p.x; this._xy[i * 2 + 1] = p.y; });
      const a = map.project([s.lat + s.halfLat, s.lon - s.halfLon], zoom), b = map.project([s.lat - s.halfLat, s.lon + s.halfLon], zoom);
      this._cw = Math.max(1.5, b.x - a.x); this._ch = Math.max(1.5, b.y - a.y);
    }
    this._origin = map.project(this._topLeft, zoom); // світові пікселі лівого верхнього кута полотна
    this._resetTime = performance.now();
    this._draw();
  },

  // Ставимо вже намальоване полотно туди, де воно має бути при зумі `zoom` і центрі `center`.
  _place(zoom, center) {
    if (!this._topLeft) return;
    const map = this._map;
    const scale = map.getZoomScale(zoom, this._zoom);
    const offset = map._latLngToNewLayerPoint(this._topLeft, zoom, center);
    L.DomUtil.setTransform(this._canvas, offset, scale);
  },

  _animateZoom(e) { this._place(e.zoom, e.center); },

  _onZoomFrame(e) {
    if (!e || !(e.flyTo || e.pinch)) return; // кінець звичайного зуму: далі буде moveend
    const map = this._map;
    const dz = map.getZoom() - this._zoom;
    // Віддалення швидко відкриває порожні краї, тож тоді перемальовуємо частіше.
    if (Math.abs(dz) > (dz < 0 ? 0.35 : 0.8) && performance.now() - this._resetTime > 90) this._reset();
    else this._place(map.getZoom(), map.getCenter());
  },

  _draw() {
    if (!this._map || !this._xy) return;
    const ctx = this._canvas.getContext("2d");
    const dpr = this._dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const origin = this._origin;
    const cells = this.sim.cells, xy = this._xy, hour = this.hour, w = this._cw, h = this._ch;
    const colors = simColors();
    const front = [];
    // Клітинки відсортовані за часом займання: як тільки наступна ще не горить — далі можна не дивитися.
    for (let i = 0; i < cells.length; i++) {
      const age = hour - cells[i].t;
      if (age < 0) break;
      const col = simCellColor(age, colors);
      const x = xy[i * 2] - origin.x - w / 2, y = xy[i * 2 + 1] - origin.y - h / 2;
      ctx.fillStyle = `rgba(${col[0] | 0},${col[1] | 0},${col[2] | 0},${col[3]})`;
      ctx.fillRect(x, y, w + 0.5, h + 0.5);
      if (age < 0.8) front.push(x, y);
    }
    // Фронт світиться: м'який ореол навколо щойно спалахнулих клітинок (світиться лише вогонь).
    if (front.length) {
      const [r, g, b] = colors.glow;
      ctx.fillStyle = `rgba(${r},${g},${b},0.28)`;
      const pad = Math.max(1.5, Math.min(w, h) * 0.6);
      for (let i = 0; i < front.length; i += 2) ctx.fillRect(front[i] - pad, front[i + 1] - pad, w + pad * 2, h + pad * 2);
    }
  },
});

// ---------- вікно точки на карті ----------

// Точку обирає weather.js. Клік по пожежі: кнопку додаємо у вікно пожежі (його відкриває fires.js),
// клік по порожньому місцю: відкриваємо маленьке вікно лише з кнопкою.
onPointSelected(({ lat, lon, fire, popup }) => {
  const box = document.createElement("div");
  box.className = "sim-popup";
  box.innerHTML = `
    <button type="button" class="btn sim-popup-btn">${FS.icon("flame", "icon-sm")}${fire ? "Як пошириться ця пожежа?" : "Що, якщо загориться тут?"}</button>
    <div class="sim-popup-hint">${isLand(lat, lon)
      ? "Покаже, як вогонь пошириться за вітром"
      : "Схоже, тут вода, результат буде умовним"}</div>`;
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
  const place = popupPlacement(L.latLng(lat, lon), 90);
  L.popup({ className: `sim-popup-wrap${place.className}`, autoPan: place.autoPan, offset: [0, -6], autoPanPaddingTopLeft: [40, 120], autoPanPaddingBottomRight: [40, 40] })
    .setLatLng([lat, lon])
    .setContent(box)
    .openOn(map);
});

// ---------- стани панелі ----------

function simHead(extra = "") {
  return `<div class="bp-head"><h2>Симуляція пожежі</h2>${extra}</div>`;
}

function renderSimEmpty() {
  simView = null;
  simPanel.classList.remove("is-busy");
  simPanel.innerHTML = `${simHead()}
    <div class="bp-body"><div class="empty-state">
      <b>Що, якщо загориться тут?</b>
      Клікніть на карті й натисніть цю кнопку у вікні точки. Покажемо, як вогонь пошириться за справжнім вітром за 6–48 годин.
    </div></div>`;
}

function renderSimMessage(title, text, retry) {
  simView = null;
  simPanel.classList.remove("is-busy");
  simPanel.innerHTML = `${simHead()}
    <div class="bp-body"><div class="empty-state"><b>${escapeHtml(title)}</b>${escapeHtml(text)}
      ${retry ? `<button type="button" class="btn-quiet bp-retry" data-action="retry">Спробувати ще</button>` : ""}
    </div></div>`;
  FS.motion.scanIn(simPanel.querySelector(".bp-body"));
}

function renderSimLoading(hours) {
  if (simView) { simPanel.classList.add("is-busy"); return; }
  simPanel.innerHTML = `${simHead()}
    <div class="bp-body" aria-busy="true">
      <div class="skeleton" style="aspect-ratio:16/10;border-radius:var(--r-md)"></div>
      <p class="muted" style="margin-top:var(--s-3)">Моделюємо ${hours} год поширення вогню…</p>
    </div>`;
}

// ---------- запуск ----------

async function runSimulation(lat, lon, hours = simHours) {
  stopSimPlay();
  simPoint = { lat, lon };
  simHours = hours;
  const requestId = ++simRequestId;

  renderSimLoading(hours);
  scrollSidebarToSimPanel();
  try {
    const result = await fetchSimulation(lat, lon, hours, { strict: true });
    if (requestId !== simRequestId) return;
    sim = prepareSimulation(result);
    drawSimulation();
    renderSimPanel();
    setSimHour(0);
    playSim();
  } catch (err) {
    if (requestId !== simRequestId) return;
    renderSimMessage("Не вдалося змоделювати", err.message, true);
  }
}

// Панель внизу бічної колонки — прокручуємо саму колонку (не всю сторінку), щоб панель було видно.
function scrollSidebarToSimPanel() {
  const sidebar = simPanel.closest(".sidebar");
  if (!sidebar) return;
  const top = sidebar.scrollTop + simPanel.getBoundingClientRect().top - sidebar.getBoundingClientRect().top - 12;
  sidebar.scrollTo({ top, behavior: FS.motion.reduced ? "auto" : "smooth" });
}

// Сортуємо клітинки за часом і заздалегідь рахуємо площу та відстань фронту для кожної години.
function prepareSimulation(result) {
  const hours = Math.max(1, Math.round(result.hours));
  const cells = result.cells
    .map(([lat, lon, t]) => ({ lat, lon, t: Number(t) || 0 }))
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

  return {
    ...result, hours, cells, areaHa, frontKm, heading, hour: 0, kmPerDegLat, kmPerDegLon, cellHa,
    halfLat: result.cell_size_m / 2000 / kmPerDegLat, halfLon: result.cell_size_m / 2000 / kmPerDegLon,
  };
}

// ---------- карта ----------

function drawSimulation() {
  clearSimMap();
  simLayer = new SimCanvasLayer(sim).addTo(map);
  simMarker = L.marker([sim.lat, sim.lon], {
    icon: L.divIcon({ className: "sim-ignition", html: "<i></i>", iconSize: [24, 24] }),
    interactive: false,
    keyboard: false,
  }).addTo(map);

  const bounds = L.latLngBounds(sim.cells.map((c) => [c.lat, c.lon])).pad(0.25);
  if (bounds.isValid()) map.flyToBounds(bounds, { maxZoom: 13, duration: FS.motion.reduced ? 0 : 0.9 });
}

function clearSimMap() {
  if (simLayer) map.removeLayer(simLayer);
  if (simMarker) map.removeLayer(simMarker);
  simLayer = simMarker = null;
}

// Між годинами площа й фронт інтерполюються, тож цифри теж «їдуть» плавно.
function simAt(arr, hour) {
  const i = Math.floor(hour), t = hour - i;
  return i >= arr.length - 1 ? arr[arr.length - 1] : arr[i] + (arr[i + 1] - arr[i]) * t;
}

function setSimHour(hour) {
  if (!sim) return;
  hour = Math.max(0, Math.min(sim.hours, Number(hour) || 0));
  sim.hour = hour;
  simLayer?.setHour(hour);
  simScene?.setHour(hour);
  refreshSimPanel();
}

// ---------- програвання ----------

function playSim() {
  if (!sim) return;
  stopSimPlay();
  if (sim.hour >= sim.hours) setSimHour(0);
  const msPerHour = SIM_PLAY_TOTAL_MS / sim.hours;
  // Без руху — крок у годину раз на пів секунди; інакше — плавний час.
  const play = { from: sim.hour, start: performance.now(), raf: 0 };
  simPlay = play;
  const tick = (now) => {
    if (simPlay !== play || !sim) return;
    const raw = play.from + (now - play.start) / msPerHour;
    const hour = FS.motion.reduced ? Math.floor(play.from + (now - play.start) / 500) : raw;
    setSimHour(Math.min(sim.hours, hour));
    if (sim.hour >= sim.hours) return stopSimPlay();
    play.raf = requestAnimationFrame(tick);
  };
  play.raf = requestAnimationFrame(tick);
  refreshSimPlayButton();
}

function stopSimPlay() {
  if (simPlay) cancelAnimationFrame(simPlay.raf);
  simPlay = null;
  refreshSimPlayButton();
}

function refreshSimPlayButton() {
  const button = simView?.play;
  if (!button) return;
  const label = simPlay ? "Пауза" : sim && sim.hour >= sim.hours ? "Програти ще раз" : "Програти";
  button.innerHTML = FS.icon(simPlay ? "pause" : "play");
  button.title = label;
  button.setAttribute("aria-label", label);
}

// ---------- панель ----------

function fmtArea(ha) {
  if (ha < 100) return `${ha < 10 ? ha.toFixed(1) : Math.round(ha)} га`;
  return `${(ha / 100).toFixed(ha < 1000 ? 1 : 0)} км²`;
}

// Графік площі згарища по годинах; вертикальна лінія — поточний час.
const SIM_CHART = { width: 300, height: 64, top: 4, bottom: 16 };
function simChartSvg() {
  const { width, height, top, bottom } = SIM_CHART;
  const plot = height - top - bottom;
  const maxArea = Math.max(...sim.areaHa, 0.01);
  const x = (h) => (h / sim.hours) * width;
  const y = (a) => top + plot * (1 - a / maxArea);
  const line = sim.areaHa.map((a, h) => `${x(h).toFixed(1)},${y(a).toFixed(1)}`).join(" ");
  const ticks = [0, Math.round(sim.hours / 2), sim.hours]
    .map((h, i) => `<text x="${x(h)}" y="${height - 3}" text-anchor="${["start", "middle", "end"][i]}">${h} год</text>`).join("");
  return `
    <svg class="sim-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Площа згарища по годинах, до ${fmtArea(sim.areaHa[sim.hours])}">
      <defs><clipPath id="sim-chart-clip"><rect class="sim-chart-reveal" x="0" y="0" width="${width}" height="${height}"/></clipPath></defs>
      <polygon points="0,${top + plot} ${line} ${width},${top + plot}" class="sim-chart-area"/>
      <polyline points="${line}" class="sim-chart-line" clip-path="url(#sim-chart-clip)"/>
      <line class="sim-chart-cursor" x1="0" x2="0" y1="${top}" y2="${top + plot}"/>
      ${ticks}
      <rect x="0" y="0" width="${width}" height="${height}" fill="transparent" class="sim-chart-hit"/>
    </svg>`;
}

function renderSimPanel() {
  const w = sim.weather || {};
  const windTo = w.wind_direction == null ? null : (w.wind_direction + 180) % 360;
  const hoursButtons = SIM_HOURS_OPTIONS.map((h) =>
    `<button type="button" data-hours="${h}" aria-pressed="${h === sim.hours}">${h} год</button>`).join("");
  simPanel.classList.remove("is-busy");
  simPanel.innerHTML = `${simHead(sim.stub ? `<span class="note-demo" title="Вітер, вологість і температура справжні. Рельєф і гасіння модель не враховує.">спрощена модель</span>` : "")}
    <div class="bp-body">
      <div class="bp-stage sim-stage" aria-label="Об'ємний вигляд симуляції: стовпчики — клітинки, що горять">
        ${windTo == null ? "" : `<div class="sim-stage-wind">${FS.icon("arrow-up").replace("<svg", `<svg style="transform:rotate(${windTo}deg)"`)}вітер ${fmt(w.wind_speed, " км/год")}</div>`}
        <div class="bp-stage-note">Ілюстрація: рельєф не враховано</div>
      </div>
      <div class="sim-meta">${sim.lat.toFixed(3)}°, ${sim.lon.toFixed(3)}° · клітинка ${sim.cell_size_m} м${w.humidity == null ? "" : ` · вологість ${fmt(w.humidity, "%")}`}${w.temperature == null ? "" : ` · ${fmt(w.temperature, "°C", 0)}`}</div>
      <div class="seg sim-hours" role="group" aria-label="Скільки годин моделювати">${hoursButtons}</div>
      <div class="sim-player">
        <button type="button" class="sim-play"></button>
        <div>
          <div class="sim-clock"><b class="sim-clock-h">0</b><span>год з ${sim.hours}</span></div>
          <div class="sim-scrub" role="slider" tabindex="0" aria-label="Година симуляції" aria-valuemin="0" aria-valuemax="${sim.hours}">
            <div class="sim-scrub-rail"><span></span></div>
            <div class="sim-scrub-head-track"><span class="sim-scrub-head"></span></div>
          </div>
        </div>
      </div>
      <div class="sim-numbers">
        <div><span>Згарище</span><b class="sim-area">—</b></div>
        <div><span>Фронт від точки</span><b class="sim-front">—</b></div>
        <div><span>Зараз горить</span><b class="sim-burning">—</b></div>
      </div>
      <div class="sim-heading">${sim.heading == null
        ? `${FS.icon("wind")} <span>Вітру майже немає: вогонь іде <b>у всі боки</b></span>`
        : `${FS.icon("arrow-up").replace("<svg", `<svg style="transform:rotate(${sim.heading}deg)"`)} <span>Вогонь іде <b>на ${compass(sim.heading)}</b>, за вітром</span>`}</div>
      ${simChartSvg()}
      <div class="sim-legend">
        <span><i data-s="new"></i>спалахнуло</span>
        <span><i data-s="burning"></i>горить</span>
        <span><i data-s="burned"></i>згарище</span>
      </div>
      <div class="sim-actions">
        <button type="button" class="btn-quiet" data-action="clear">${FS.icon("close", "icon-sm")}Очистити</button>
      </div>
    </div>`;

  const q = (s) => simPanel.querySelector(s);
  simView = {
    play: q(".sim-play"), clock: q(".sim-clock-h"), scrub: q(".sim-scrub"),
    fill: q(".sim-scrub-rail > span"), head: q(".sim-scrub-head-track"),
    area: q(".sim-area"), front: q(".sim-front"), burning: q(".sim-burning"),
    cursor: q(".sim-chart-cursor"), reveal: q(".sim-chart-reveal"), stage: q(".sim-stage"),
  };
  refreshSimPlayButton();
  FS.motion.scanIn(q(".bp-body"), { duration: FS.motion.ms("--d-panel") });

  // 3D вантажиться лише тепер. Якщо WebGL немає — sim-3d.js сам малює 2D-вигляд згори.
  const stage = simView.stage, data = sim;
  simScene?.destroy();
  simScene = null;
  loadScriptOnce("js/sim-3d.js").then(() => {
    if (sim !== data || !stage.isConnected) return;
    simScene = FS.simScene(stage, data);
    simScene.setHour(sim.hour);
  }, () => stage.remove());
}

function refreshSimPanel() {
  if (!sim || !simView) return;
  const h = sim.hour, v = simView;
  const p = h / sim.hours;
  v.clock.textContent = Math.floor(h);
  v.scrub.setAttribute("aria-valuenow", Math.round(h));
  v.scrub.setAttribute("aria-valuetext", `${Math.round(h)} год з ${sim.hours}`);
  v.fill.style.transform = `scaleX(${p})`;
  v.head.style.transform = `translateX(${p * v.scrub.clientWidth}px)`;
  v.area.textContent = fmtArea(simAt(sim.areaHa, h));
  v.front.textContent = `${simAt(sim.frontKm, h).toFixed(1)} км`;
  // Горить — клітинки, що займались не раніше ніж SIM_BURN_HOURS тому (клітинки відсортовані за часом).
  let burning = 0;
  for (const c of sim.cells) { if (c.t > h) break; if (h - c.t < SIM_BURN_HOURS) burning++; }
  v.burning.textContent = fmtArea(burning * sim.cellHa);
  const cx = p * SIM_CHART.width;
  v.cursor.setAttribute("transform", `translate(${cx.toFixed(1)} 0)`);
  v.reveal.setAttribute("width", cx.toFixed(1));
  refreshSimPlayButton();
}

// Доріжка: тягнути пальцем або мишею, стрілки на клавіатурі.
function scrubTo(event) {
  const r = simView.scrub.getBoundingClientRect();
  setSimHour(((event.clientX - r.left) / r.width) * sim.hours);
}

simPanel.addEventListener("pointerdown", (event) => {
  const scrub = event.target.closest(".sim-scrub");
  if (!scrub || !sim) return;
  stopSimPlay();
  scrub.setPointerCapture(event.pointerId);
  scrub.classList.add("is-dragging");
  scrubTo(event);
  const move = (e) => scrubTo(e);
  const up = () => { scrub.classList.remove("is-dragging"); scrub.removeEventListener("pointermove", move); };
  scrub.addEventListener("pointermove", move);
  scrub.addEventListener("pointerup", up, { once: true });
  scrub.addEventListener("pointercancel", up, { once: true });
});

simPanel.addEventListener("keydown", (event) => {
  if (!event.target.closest(".sim-scrub") || !sim) return;
  const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -6, PageUp: 6 }[event.key];
  if (event.key === "Home" || event.key === "End" || step) {
    event.preventDefault();
    stopSimPlay();
    setSimHour(event.key === "Home" ? 0 : event.key === "End" ? sim.hours : Math.round(sim.hour) + step);
  } else if (event.key === " ") {
    event.preventDefault();
    simPlay ? stopSimPlay() : playSim();
  }
});

simPanel.addEventListener("click", (event) => {
  const target = event.target;
  const hoursBtn = target.closest("[data-hours]");
  if (hoursBtn && simPoint) return runSimulation(simPoint.lat, simPoint.lon, Number(hoursBtn.dataset.hours));
  if (target.closest(".sim-play")) return simPlay ? stopSimPlay() : playSim();
  if (target.closest('[data-action="clear"]')) return clearSimulation();
  if (target.closest('[data-action="retry"]') && simPoint) return runSimulation(simPoint.lat, simPoint.lon);
  if (target.closest(".sim-chart-hit") && sim) {
    const svg = target.closest("svg").getBoundingClientRect();
    stopSimPlay();
    setSimHour(((event.clientX - svg.left) / svg.width) * sim.hours);
  }
});

window.addEventListener("resize", () => refreshSimPanel());

function clearSimulation() {
  stopSimPlay();
  simRequestId++;
  clearSimMap();
  simScene?.destroy();
  simScene = null;
  sim = simPoint = null;
  renderSimEmpty();
}

renderSimEmpty();
