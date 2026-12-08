// Шар «Ризик» на карті: рівні ризику пожежі для видимої області і легенда до них.
//
// Як це працює: після кожного зсуву чи зуму беремо сітку ризику (risk-grid.js) трохи більшу за екран
// і малюємо її в canvas у два кроки:
// 1) маленька картинка (1 піксель ≈ RISK_LAYER_PIXEL пікселів екрана): у кожному пікселі — РІВЕНЬ 1–5
//    (не плавна веселка), колір рівня з --risk-1…5. Браузер згладжує межі між рівнями при збільшенні;
// 2) на повному розмірі поверх кожного рівня кладемо його штриховку (як у .risk-swatch), щоб рівні
//    розрізнялися і в чорно-білому, і при дальтонізмі (DESIGN.md §2.3).
// Ризик — завжди площа зі штриховкою, пожежі — точки зі світінням, тож разом вони не плутаються.
// Зміна дня — перехресне згасання старої і нової картинки; під час «програти тиждень» — повільніше, як кіно.

const RISK_LAYER_PIXEL = 4;          // більше — швидше, але грубіші межі рівнів
const RISK_LAYER_PAD = 0.25;         // запас навколо екрана, щоб при перетягуванні не було порожніх країв
const RISK_LAYER_DEBOUNCE = 250;     // мс тиші після руху карти перед новим запитом
const RISK_LAYER_MAX_PIXELS = 4.2e6; // межа розміру полотна (≈ 2400 × 1750)
const RISK_LEVEL_ALPHA = [0.55, 0.62, 0.7, 0.76, 0.82]; // вищий рівень — щільніша пляма

map.createPane("riskPane");
map.getPane("riskPane").style.zIndex = 350;        // над підкладкою (200), під маркерами пожеж (400)
map.getPane("riskPane").style.pointerEvents = "none"; // кліки проходять на карту

// ImageOverlay, який показує готове полотно замість картинки: без toDataURL і кодування PNG.
const RiskCanvasOverlay = L.ImageOverlay.extend({
  _initImage() {
    const el = (this._image = this._url);
    L.DomUtil.addClass(el, "leaflet-image-layer");
    if (this._zoomAnimated) L.DomUtil.addClass(el, "leaflet-zoom-animated");
    if (this.options.className) L.DomUtil.addClass(el, this.options.className);
    el.onselectstart = L.Util.falseFn;
    el.onmousemove = L.Util.falseFn;
    setTimeout(() => this.fire("load"));
  },
});

// Штриховки — ті самі, що в .risk-swatch (base.css), у пікселях екрана.
function riskHatchPattern(ctx, level) {
  const dark = FS.cssVar("risk-hatch-dark"), light = FS.cssVar("risk-hatch-light");
  const tile = document.createElement("canvas");
  const t = tile.getContext("2d");
  const diag = (size, width, color, flip = false) => {
    tile.width = tile.height = size;
    t.strokeStyle = color; t.lineWidth = width; t.lineCap = "square";
    for (const k of [-1, 0, 1]) {
      t.beginPath();
      if (flip) { t.moveTo(k * size, 0); t.lineTo(k * size + size, size); }
      else { t.moveTo(k * size, size); t.lineTo(k * size + size, 0); }
      t.stroke();
    }
  };
  if (level === 2) {
    tile.width = tile.height = 5;
    t.fillStyle = dark;
    t.beginPath(); t.arc(2.5, 2.5, 0.95, 0, Math.PI * 2); t.fill();
  } else if (level === 3) {
    diag(7, 1.2, dark);
  } else if (level === 4) {
    diag(7, 1.2, light);
    t.strokeStyle = light; t.lineWidth = 1.2;
    for (const k of [-1, 0, 1]) { t.beginPath(); t.moveTo(k * 7, 0); t.lineTo(k * 7 + 7, 7); t.stroke(); }
  } else if (level === 5) {
    diag(4, 1.6, light);
  } else return null;
  return ctx.createPattern(tile, "repeat");
}

function drawRiskCanvas(grid, latLngBounds, zoom) {
  const nw = map.project(latLngBounds.getNorthWest(), zoom);
  const se = map.project(latLngBounds.getSouthEast(), zoom);
  const width = Math.max(1, Math.round((se.x - nw.x) / RISK_LAYER_PIXEL));
  const height = Math.max(1, Math.round((se.y - nw.y) / RISK_LAYER_PIXEL));
  const stepX = (se.x - nw.x) / width, stepY = (se.y - nw.y) / height;

  // Довгота залежить лише від x, широта — лише від y (проєкція Меркатора), тож рахуємо їх один раз.
  const lons = new Float64Array(width), lats = new Float64Array(height);
  for (let x = 0; x < width; x++) lons[x] = map.unproject([nw.x + (x + 0.5) * stepX, nw.y], zoom).lng;
  for (let y = 0; y < height; y++) lats[y] = map.unproject([nw.x, nw.y + (y + 0.5) * stepY], zoom).lat;

  // 1. Маленька картинка: колір рівня; окремо — маски рівнів 2…5 для штриховки.
  const small = document.createElement("canvas");
  small.width = width; small.height = height;
  const sctx = small.getContext("2d");
  const image = sctx.createImageData(width, height);
  const px = image.data;
  const colors = RISK_LEVELS.map((_, i) => FS.rgb(`risk-${i + 1}`));
  const levels = new Uint8Array(width * height);
  const cover = new Uint8Array(width * height);
  const present = new Set();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sample = riskGridSample(grid, lats[y], lons[x]);
      if (!sample) continue;
      const n = riskLevelNumber(riskLevel(Math.round(sample.score)));
      const k = y * width + x, i = k * 4;
      const [r, g, b] = colors[n - 1];
      px[i] = r; px[i + 1] = g; px[i + 2] = b;
      px[i + 3] = Math.round(255 * RISK_LEVEL_ALPHA[n - 1] * sample.coverage); // м'який край біля води
      levels[k] = n;
      cover[k] = Math.round(255 * sample.coverage);
      present.add(n);
    }
  }
  sctx.putImageData(image, 0, 0);

  // 2. Повний розмір (≈ пікселі екрана): колір рівнів + штриховки.
  const k = Math.min(RISK_LAYER_PIXEL, Math.sqrt(RISK_LAYER_MAX_PIXELS / (width * height)));
  const W = Math.max(1, Math.round(width * k)), H = Math.max(1, Math.round(height * k));
  const out = document.createElement("canvas");
  out.width = W; out.height = H;
  const ctx = out.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(small, 0, 0, W, H);

  const mask = document.createElement("canvas");
  mask.width = width; mask.height = height;
  const mctx = mask.getContext("2d");
  const layer = document.createElement("canvas");
  layer.width = W; layer.height = H;
  const lctx = layer.getContext("2d");
  for (let n = 2; n <= 5; n++) {
    if (!present.has(n)) continue;
    const m = mctx.createImageData(width, height);
    for (let p = 0; p < levels.length; p++) if (levels[p] === n) m.data[p * 4 + 3] = cover[p];
    mctx.putImageData(m, 0, 0);
    lctx.globalCompositeOperation = "copy";
    lctx.imageSmoothingEnabled = true;
    lctx.drawImage(mask, 0, 0, W, H);
    lctx.globalCompositeOperation = "source-in";
    lctx.fillStyle = riskHatchPattern(lctx, n);
    lctx.fillRect(0, 0, W, H);
    ctx.drawImage(layer, 0, 0);
  }
  return out;
}

// ---------- легенда ----------

const RiskLegendControl = L.Control.extend({
  options: { position: "bottomright" },
  onAdd() {
    const box = L.DomUtil.create("div", "risk-legend");
    const levels = RISK_LEVELS.map((l, i) => {
      const max = i + 1 < RISK_LEVELS.length ? RISK_LEVELS[i + 1].min - 1 : 100;
      return `<li title="${i + 1} — ${l.label}, ${l.min}–${max}"><span class="risk-swatch" data-level="${i + 1}"></span><b>${i + 1}</b><span class="rl-name">${l.label}</span><span class="rl-range">${l.min}–${max}</span></li>`;
    }).join("");
    box.innerHTML = `
      <div class="rl-title">Ризик пожежі <span class="rl-src"></span></div>
      <ol class="rl-levels">${levels}</ol>
      <div class="rl-hover">Наведіть на карту, щоб побачити значення</div>`;
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    this.sourceEl = box.querySelector(".rl-src");
    this.hoverEl = box.querySelector(".rl-hover");
    return box;
  },
  setSource(grid, loading) {
    if (!this.sourceEl) return;
    if (loading) {
      this.sourceEl.textContent = "оновлення…";
      this.sourceEl.title = "";
    } else if (grid) {
      const shortDate = (grid.date || "").split("-").reverse().slice(0, 2).join("."); // 2026-12-04 → 04.12
      this.sourceEl.textContent = grid.stub ? "приклад, немає зв'язку" : shortDate;
      this.sourceEl.title = grid.stub
        ? "Сервер ризику не відповів, тому показано приклад, а не справжні дані"
        : `Дані на ${grid.date || "?"}, крок сітки ${grid.step}°`;
    } else this.sourceEl.textContent = "";
  },
  setHover(sample) {
    if (!this.hoverEl) return;
    if (!sample) {
      this.hoverEl.textContent = "Під курсором: немає даних";
      return;
    }
    const score = Math.round(sample.score);
    const level = riskLevel(score);
    const n = riskLevelNumber(level);
    this.hoverEl.innerHTML = `<span class="risk-swatch" data-level="${n}"></span><b>${score}</b> рівень ${n}, ${level.label.toLowerCase()}`;
  },
  setError(message) {
    if (this.hoverEl) this.hoverEl.textContent = `Не вдалося завантажити ризик: ${message}`;
  },
});

// ---------- сам шар ----------

const RiskLayer = L.Layer.extend({
  initialize() {
    this.overlays = L.layerGroup(); // поточна картинка (і попередня, поки нова проявляється)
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
      this.legend.setError(err.message);
      return;
    }
    if (id !== this.requestId || !this._map) return; // за цей час карту вже зсунули, змінили день або вимкнули шар

    // Картинку кладемо рівно на область сітки, обрізану до меж світу.
    const b = grid.bounds;
    const area = L.latLngBounds([[b.south, b.west], [b.north, b.east]]);
    const canvas = drawRiskCanvas(grid, area, map.getZoom());
    const cinema = forecastPlaying;
    // Той самий день після перетягування карти — без перехресного згасання: дві напівпрозорі картинки
    // одна над одною на мить темнішали, і шар «блимав». Згасання лишаємо лише для зміни дня.
    const sameDay = this.shownDay === day;
    this.shownDay = day;
    const next = new RiskCanvasOverlay(canvas, area, {
      pane: "riskPane", interactive: false, opacity: 0, className: `risk-overlay${cinema ? " is-cinema" : ""}`,
    });
    const previous = this.overlay;
    const loaded = new Promise((resolve) => next.once("load", resolve));
    this.overlays.addLayer(next);
    this.overlay = next;
    this.grid = grid;
    this.legend.setSource(grid, false);

    await loaded;
    if (sameDay) {
      const el = next.getElement?.();
      if (el) el.style.transition = "none";
      next.setOpacity(1);
      if (previous) requestAnimationFrame(() => this.overlays.removeLayer(previous));
      if (el) requestAnimationFrame(() => { el.style.transition = ""; });
      if (day + 1 < FORECAST_DAYS) fetchRiskGrid(bounds, day + 1).catch(() => {});
      return;
    }
    // Перехресне згасання: нова проявляється поверх старої, стару прибираємо, коли нова вже видна.
    requestAnimationFrame(() => next.setOpacity(1));
    const fade = FS.motion.reduced ? FS.motion.ms("--d-fast") : cinema ? 700 : 420;
    setTimeout(() => { if (previous) this.overlays.removeLayer(previous); }, fade + 40);

    // Наперед готуємо наступний день, щоб повзунок і «програти тиждень» перемикались без затримки.
    if (day + 1 < FORECAST_DAYS) fetchRiskGrid(bounds, day + 1).catch(() => {});
  },

  onMouseMove(e) {
    if (!this.grid) return;
    this.legend.setHover(riskGridSample(this.grid, e.latlng.lat, e.latlng.lng));
  },
});

const riskLayer = new RiskLayer();
// Типово показуємо пожежі, а ризик вмикається кнопкою «Ризик» (так карта не перевантажена).
registerMapLayer("risk", riskLayer, { visible: false });
