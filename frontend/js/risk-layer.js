// Шар «Ризик» на карті: плавна кольорова карта ризику пожежі для видимої області і легенда до неї.
//
// Як це працює: після кожного зсуву чи зуму беремо сітку ризику (risk-grid.js) трохи більшу за екран,
// малюємо її в маленьку картинку (1 піксель картинки ≈ RISK_LAYER_PIXEL пікселів екрана),
// плавно змішуючи значення між вузлами, і кладемо картинку на карту. Браузер сам її згладжує при розтягуванні.
// День прогнозу береться з forecast.js (повзунок під картою), повзунок показується разом із шаром.

const RISK_LAYER_PIXEL = 4;      // більше — швидше, але розмитіше
const RISK_LAYER_PAD = 0.25;     // запас навколо екрана, щоб при перетягуванні не було порожніх країв
const RISK_LAYER_DEBOUNCE = 250; // мс тиші після руху карти перед новим запитом

map.createPane("riskPane");
map.getPane("riskPane").style.zIndex = 350;        // над підкладкою (200), під маркерами пожеж (400)
map.getPane("riskPane").style.pointerEvents = "none"; // кліки проходять на карту

// Таблиця кольорів 0…100 з тієї ж шкали, що й смуга в панелі ризику.
const RISK_COLOR_TABLE = (() => {
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const stops = RISK_GRADIENT_STOPS.map(([at, color]) => [at, rgb(color)]);
  const table = [];
  for (let score = 0; score <= 100; score++) {
    let i = 0;
    while (i < stops.length - 2 && score > stops[i + 1][0]) i++;
    const [a, ca] = stops[i], [b, cb] = stops[i + 1];
    const t = b > a ? Math.min(1, Math.max(0, (score - a) / (b - a))) : 0;
    table.push(ca.map((v, k) => Math.round(v + (cb[k] - v) * t)));
  }
  return table;
})();

// Низький ризик — майже прозорий, високий — яскравіший.
function riskAlpha(score) { return 0.25 + 0.45 * (score / 100); }

function drawRiskImage(grid, latLngBounds, zoom) {
  const nw = map.project(latLngBounds.getNorthWest(), zoom);
  const se = map.project(latLngBounds.getSouthEast(), zoom);
  const width = Math.max(1, Math.round((se.x - nw.x) / RISK_LAYER_PIXEL));
  const height = Math.max(1, Math.round((se.y - nw.y) / RISK_LAYER_PIXEL));
  const stepX = (se.x - nw.x) / width, stepY = (se.y - nw.y) / height;

  // Довгота залежить лише від x, широта — лише від y (проєкція Меркатора), тож рахуємо їх один раз.
  const lons = new Float64Array(width), lats = new Float64Array(height);
  for (let x = 0; x < width; x++) lons[x] = map.unproject([nw.x + (x + 0.5) * stepX, nw.y], zoom).lng;
  for (let y = 0; y < height; y++) lats[y] = map.unproject([nw.x, nw.y + (y + 0.5) * stepY], zoom).lat;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width, height);
  const px = image.data;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sample = riskGridSample(grid, lats[y], lons[x]);
      if (!sample) continue; // прозорий піксель
      const score = Math.round(sample.score);
      const [r, g, b] = RISK_COLOR_TABLE[score];
      const i = (y * width + x) * 4;
      px[i] = r; px[i + 1] = g; px[i + 2] = b;
      px[i + 3] = Math.round(255 * riskAlpha(score) * sample.coverage); // м'який край біля води
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

// ---------- легенда ----------

const RiskLegendControl = L.Control.extend({
  options: { position: "bottomright" },
  onAdd() {
    const box = L.DomUtil.create("div", "risk-legend");
    const ticks = [0, 20, 40, 60, 80, 100].map((v) => `<span style="left:${v}%">${v}</span>`).join("");
    const levels = RISK_LEVELS.map((l, i) => {
      const max = i + 1 < RISK_LEVELS.length ? RISK_LEVELS[i + 1].min - 1 : 100;
      return `<li><span class="risk-legend-dot" style="background:${l.color}"></span>${l.label}<span class="risk-legend-range">${l.min}–${max}</span></li>`;
    }).join("");
    box.innerHTML = `
      <div class="risk-legend-title">Ризик пожежі <span class="risk-legend-source"></span></div>
      <div class="risk-legend-bar" style="background:${riskGradientCss()}"></div>
      <div class="risk-legend-ticks">${ticks}</div>
      <ul class="risk-legend-levels">${levels}</ul>
      <div class="risk-legend-hover">Наведіть на карту, щоб побачити значення</div>`;
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    this.sourceEl = box.querySelector(".risk-legend-source");
    this.hoverEl = box.querySelector(".risk-legend-hover");
    return box;
  },
  setSource(grid, loading) {
    if (!this.sourceEl) return;
    if (loading) {
      this.sourceEl.textContent = "· оновлення…";
      this.sourceEl.title = "";
    } else if (grid) {
      const shortDate = (grid.date || "").split("-").reverse().slice(0, 2).join("."); // 2026-12-04 → 04.12
      this.sourceEl.textContent = grid.stub ? "· демо" : `· ${shortDate}`;
      this.sourceEl.title = grid.stub
        ? "Демо-дані: сервер не відповів на /api/risk/grid"
        : `Дані на ${grid.date || "?"}, крок сітки ${grid.step}°`;
    }
  },
  setHover(sample) {
    if (!this.hoverEl) return;
    if (!sample) {
      this.hoverEl.textContent = "Під курсором: немає даних";
      return;
    }
    const score = Math.round(sample.score);
    const level = riskLevel(score);
    this.hoverEl.innerHTML = `Під курсором: <b style="color:${level.color}">${score}</b> · ${level.label}`;
  },
});

// ---------- сам шар ----------

const RiskLayer = L.Layer.extend({
  initialize() {
    this.overlays = L.layerGroup(); // поточна картинка (і попередня, поки нова вантажиться)
    this.overlay = null;
    this.grid = null;
    this.day = getForecastDay(); // 0 — сьогодні … 6; змінюється повзунком прогнозу
    this.requestId = 0;
    this.timer = null;
    this.ready = Promise.resolve(); // виконується, коли на карті намальовано поточний день
    this.legend = new RiskLegendControl();
    this.forecast = new ForecastControl({ whenReady: () => this.ready });
    onForecastDayChange((day) => this.setDay(day));
  },

  onAdd(map) {
    this.legend.addTo(map);
    this.forecast.addTo(map);
    this.overlays.addTo(map);
    map.on("moveend", this.scheduleUpdate, this);
    map.on("mousemove", this.onMouseMove, this);
    this.update();
  },

  onRemove(map) {
    map.off("moveend", this.scheduleUpdate, this);
    map.off("mousemove", this.onMouseMove, this);
    clearTimeout(this.timer);
    this.requestId++; // відповідь, що ще летить, уже не потрібна
    this.overlays.clearLayers();
    map.removeLayer(this.overlays);
    this.overlay = null;
    this.legend.remove();
    this.forecast.remove();
  },

  setDay(day) {
    if (day === this.day) return;
    this.day = day;
    if (this._map) {
      clearTimeout(this.timer);
      this.update();
    }
  },

  scheduleUpdate() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.update(), RISK_LAYER_DEBOUNCE);
  },

  update() {
    this.ready = this.draw();
    return this.ready;
  },

  async draw() {
    const map = this._map;
    if (!map) return;
    const id = ++this.requestId;
    const day = this.day;
    const bounds = map.getBounds().pad(RISK_LAYER_PAD);
    this.legend.setSource(null, true);

    let grid;
    try {
      grid = await fetchRiskGrid(bounds, day);
    } catch (err) {
      if (id !== this.requestId) return;
      this.legend.setSource(null, false);
      this.legend.hoverEl.textContent = `Не вдалося завантажити ризик: ${err.message}`;
      return;
    }
    if (id !== this.requestId || !this._map) return; // за цей час карту вже зсунули, змінили день або вимкнули шар

    // Картинку кладемо рівно на область сітки, обрізану до меж світу.
    const b = grid.bounds;
    const area = L.latLngBounds([[b.south, b.west], [b.north, b.east]]);
    const url = drawRiskImage(grid, area, map.getZoom());
    const next = L.imageOverlay(url, area, { pane: "riskPane", interactive: false, className: "risk-overlay" });
    const previous = this.overlay;
    const loaded = new Promise((resolve) => next.once("load error", resolve));
    loaded.then(() => { if (previous) this.overlays.removeLayer(previous); }); // без блимання при заміні
    this.overlays.addLayer(next);
    this.overlay = next;
    this.grid = grid;
    this.legend.setSource(grid, false);

    // Наперед готуємо наступний день, щоб повзунок і «програти тиждень» перемикались без затримки.
    if (day + 1 < FORECAST_DAYS) fetchRiskGrid(bounds, day + 1).catch(() => {});
    await loaded;
  },

  onMouseMove(e) {
    if (!this.grid) return;
    this.legend.setHover(riskGridSample(this.grid, e.latlng.lat, e.latlng.lng));
  },
});

const riskLayer = new RiskLayer();
// Типово показуємо пожежі, а ризик вмикається кнопкою «Ризик» (так карта не перевантажена).
registerMapLayer("risk", riskLayer, { visible: false });
