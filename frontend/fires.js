// FireSight — active fires layer (NASA FIRMS).
//
// Tens of thousands of points are too many for ordinary Leaflet markers, so this layer
// draws every fire itself on one <canvas>. Coordinates are projected to Web Mercator
// once when data arrives; each redraw only multiplies by the zoom scale.

const FRP_CLASSES = [
  { max: 5, color: "#ffd23f", label: "до 5 МВт · слабка" },
  { max: 20, color: "#ff9f1c", label: "5–20 МВт" },
  { max: 100, color: "#ff4b1f", label: "20–100 МВт" },
  { max: Infinity, color: "#e0005a", label: "понад 100 МВт · дуже сильна" },
];
const CONFIDENCE_NAMES = ["низька", "нормальна", "висока"];

function frpClass(frp) {
  for (let i = 0; i < FRP_CLASSES.length; i++) {
    if (frp < FRP_CLASSES[i].max) return i;
  }
  return FRP_CLASSES.length - 1;
}

// Point size grows as you zoom in.
function fireRadius(zoom) {
  if (zoom < 4) return 1.2;
  if (zoom < 6) return 2;
  if (zoom < 8) return 3;
  return 5;
}

// ---------- heatmap ----------
// Zoomed out, single points merge into blobs, so we show fire *density* instead.
const HEAT_MAX_ZOOM = 5;   // heatmap up to this zoom, individual points from the next one
const HEAT_CELL = 4;       // screen px per density-grid cell
const HEAT_RADIUS = 10;    // screen px of the soft blob drawn for each cell

// Blurred white dot, drawn once and reused for every grid cell.
const heatSprites = {};
function getHeatSprite(radius) {
  if (heatSprites[radius]) return heatSprites[radius];
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = radius * 2;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createRadialGradient(radius, radius, 0, radius, radius, radius);
  gradient.addColorStop(0, "rgba(0,0,0,1)");
  gradient.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, radius * 2, radius * 2);
  return (heatSprites[radius] = canvas);
}

// 256 colours: density 0..255 -> colour (same palette as the point classes).
let heatPalette = null;
function getHeatPalette() {
  if (heatPalette) return heatPalette;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 256, 0);
  gradient.addColorStop(0.0, "#ffd23f");
  gradient.addColorStop(0.35, "#ff9f1c");
  gradient.addColorStop(0.65, "#ff4b1f");
  gradient.addColorStop(1.0, "#e0005a");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 1);
  return (heatPalette = ctx.getImageData(0, 0, 256, 1).data);
}

// lon/lat -> Web Mercator pixels at zoom 0 (world = 256 x 256 px).
function projectX(lon) { return ((lon + 180) / 360) * 256; }
function projectY(lat) {
  const sin = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 256;
}

const FireLayer = L.Layer.extend({
  initialize() {
    this._count = 0;
    this._rows = [];
    this._field = {};
  },

  // data = response of /api/fires
  setData(data) {
    this._field = Object.fromEntries(data.fields.map((name, i) => [name, i]));
    const frpIndex = this._field.frp;

    // Weak fires first, strong ones last, so strong fires are drawn on top.
    // Sorting also makes each colour class one continuous block (fewer canvas colour switches).
    const rows = data.fires.slice().sort((a, b) => a[frpIndex] - b[frpIndex]);

    const n = rows.length;
    this._x = new Float64Array(n);
    this._y = new Float64Array(n);
    this._cls = new Uint8Array(n);
    this._weight = new Float32Array(n); // heatmap weight: stronger fires count more, but not linearly
    for (let i = 0; i < n; i++) {
      const row = rows[i];
      this._x[i] = projectX(row[this._field.lon]);
      this._y[i] = projectY(row[this._field.lat]);
      this._cls[i] = frpClass(row[frpIndex]);
      this._weight[i] = 1 + Math.log1p(row[frpIndex]) / 2;
    }
    this._rows = rows;
    this._count = n;
    this._redraw();
  },

  // Fire as an object: {lat, lon, frp, confidence, time, day}
  getFire(index) {
    const row = this._rows[index];
    return Object.fromEntries(Object.entries(this._field).map(([name, i]) => [name, row[i]]));
  },

  onAdd(map) {
    this._map = map;
    if (!map.getPane("fires")) {
      map.createPane("fires").style.zIndex = 450; // above tiles, below the selected-point marker
    }
    this._canvas = L.DomUtil.create("canvas", "fires-canvas", map.getPane("fires"));
    this._canvas.style.pointerEvents = "none"; // clicks go to the map; we hit-test ourselves
    this._redraw();
  },

  onRemove() {
    L.DomUtil.remove(this._canvas);
    this._canvas = null;
    this._map = null;
  },

  getEvents() {
    return {
      move: this._scheduleRedraw,
      moveend: this._redraw,
      resize: this._redraw,
      // The canvas is not scaled during the zoom animation, so hide it until the zoom ends.
      zoomstart: () => { if (this._canvas) this._canvas.style.visibility = "hidden"; },
      zoomend: () => { if (this._canvas) this._canvas.style.visibility = ""; this._redraw(); },
    };
  },

  _scheduleRedraw() {
    // The heatmap takes 20–60 ms, too slow for every frame of a drag. The canvas moves
    // together with the map anyway, so the heatmap is redrawn only on "moveend".
    if (this._frame || this.getMode() === "heat") return;
    this._frame = requestAnimationFrame(() => { this._frame = null; this._redraw(); });
  },

  // Offset and scale that turn zoom-0 Mercator pixels into screen (container) pixels.
  _view() {
    const map = this._map;
    const topLeft = map.containerPointToLayerPoint([0, 0]);
    const origin = map.getPixelOrigin();
    return {
      topLeft,
      scale: 2 ** map.getZoom(),
      offsetX: origin.x + topLeft.x,
      offsetY: origin.y + topLeft.y,
    };
  },

  _redraw() {
    const map = this._map;
    const canvas = this._canvas;
    if (!map || !canvas) return;

    const size = map.getSize();
    if (!size.x || !size.y) return; // map is hidden (e.g. background tab): nothing to draw
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.x * dpr;
    canvas.height = size.y * dpr;
    canvas.style.width = `${size.x}px`;
    canvas.style.height = `${size.y}px`;

    const { topLeft, scale, offsetX, offsetY } = this._view();
    L.DomUtil.setPosition(canvas, topLeft);

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);

    const mode = this.getMode();
    if (mode !== this._lastMode) {
      this._lastMode = mode;
      this.fire("modechange", { mode });
    }
    if (!this._count) return;

    if (mode === "heat") {
      this._drawHeat(ctx, size, dpr, scale, offsetX, offsetY);
      return;
    }

    const r = fireRadius(map.getZoom());
    const useRect = r < 2.5; // tiny squares are much faster than circles and look the same
    ctx.globalAlpha = 0.85;

    let currentClass = -1;
    ctx.beginPath();
    for (let i = 0; i < this._count; i++) {
      const px = this._x[i] * scale - offsetX;
      const py = this._y[i] * scale - offsetY;
      if (px < -r || py < -r || px > size.x + r || py > size.y + r) continue; // off screen

      if (this._cls[i] !== currentClass) {
        if (currentClass !== -1) ctx.fill();
        currentClass = this._cls[i];
        ctx.fillStyle = FRP_CLASSES[currentClass].color;
        ctx.beginPath();
      }
      if (useRect) {
        ctx.rect(px - r, py - r, r * 2, r * 2);
      } else {
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, Math.PI * 2);
      }
    }
    if (currentClass !== -1) ctx.fill();
  },

  // Statistics for the visible part of the map:
  // { count, byClass: [weak, ..., very strong], strongest: index or -1 }
  statsInView() {
    const stats = { count: 0, byClass: FRP_CLASSES.map(() => 0), strongest: -1 };
    if (!this._map || !this._count) return stats;
    const bounds = this._map.getPixelBounds();
    const scale = 2 ** this._map.getZoom();
    const minX = bounds.min.x / scale;
    const maxX = bounds.max.x / scale;
    const minY = bounds.min.y / scale;
    const maxY = bounds.max.y / scale;
    for (let i = 0; i < this._count; i++) {
      const x = this._x[i];
      const y = this._y[i];
      if (x < minX || x > maxX || y < minY || y > maxY) continue;
      stats.count++;
      stats.byClass[this._cls[i]]++;
      stats.strongest = i; // rows are sorted by power, so the last match is the strongest
    }
    return stats;
  },

  // "heat" when zoomed out, "points" when zoomed in.
  getMode() {
    return this._map && this._map.getZoom() <= HEAT_MAX_ZOOM ? "heat" : "points";
  },

  // Heatmap in three steps: 1) sum fire weights into a coarse grid,
  // 2) draw a soft blob per cell whose opacity = density, 3) colour pixels by opacity.
  _drawHeat(ctx, size, dpr, scale, offsetX, offsetY) {
    // 1) density grid (with a margin so blobs just off screen still show at the edges)
    const margin = Math.ceil(HEAT_RADIUS / HEAT_CELL);
    const cols = Math.ceil(size.x / HEAT_CELL) + margin * 2;
    const rows = Math.ceil(size.y / HEAT_CELL) + margin * 2;
    const grid = new Float32Array(cols * rows);
    for (let i = 0; i < this._count; i++) {
      const cx = Math.floor((this._x[i] * scale - offsetX) / HEAT_CELL) + margin;
      const cy = Math.floor((this._y[i] * scale - offsetY) / HEAT_CELL) + margin;
      if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) continue;
      grid[cy * cols + cx] += this._weight[i];
    }

    // Normalise by the 98th percentile, not the maximum: one huge cluster
    // would otherwise make every other region almost invisible.
    const values = [];
    for (let k = 0; k < grid.length; k++) if (grid[k] > 0) values.push(grid[k]);
    if (!values.length) return;
    values.sort((a, b) => a - b);
    const norm = values[Math.floor((values.length - 1) * 0.98)];

    // 2) blobs on an off-screen canvas in device pixels
    const width = Math.round(size.x * dpr);
    const height = Math.round(size.y * dpr);
    if (!this._heatCanvas) this._heatCanvas = document.createElement("canvas");
    const heat = this._heatCanvas;
    heat.width = width;
    heat.height = height;
    const hctx = heat.getContext("2d", { willReadFrequently: true });
    const sprite = getHeatSprite(Math.round(HEAT_RADIUS * dpr));
    const half = sprite.width / 2;
    for (let k = 0; k < grid.length; k++) {
      const value = grid[k];
      if (!value) continue;
      const x = ((k % cols) - margin + 0.5) * HEAT_CELL * dpr;
      const y = (Math.floor(k / cols) - margin + 0.5) * HEAT_CELL * dpr;
      hctx.globalAlpha = Math.min(1, 0.1 + value / norm);
      hctx.drawImage(sprite, x - half, y - half);
    }

    // 3) colourise: accumulated opacity 0..255 -> palette colour
    const image = hctx.getImageData(0, 0, width, height);
    const data = image.data;
    const palette = getHeatPalette();
    for (let p = 3; p < data.length; p += 4) {
      const alpha = data[p];
      if (!alpha) continue;
      const c = alpha * 4;
      data[p - 3] = palette[c];
      data[p - 2] = palette[c + 1];
      data[p - 1] = palette[c + 2];
      data[p] = Math.min(255, alpha * 1.3);
    }
    hctx.putImageData(image, 0, 0);

    ctx.globalAlpha = 0.9;
    ctx.drawImage(heat, 0, 0, size.x, size.y);
    ctx.globalAlpha = 1;
  },

  // Index of the fire nearest to a screen point (within maxDistance px), or -1.
  fireAt(containerPoint, maxDistance = 8) {
    if (!this._map || !this._count) return -1;
    const { scale, offsetX, offsetY } = this._view();
    const limit = Math.max(maxDistance, fireRadius(this._map.getZoom()) + 3);
    let best = -1;
    let bestDist = limit * limit;
    for (let i = 0; i < this._count; i++) {
      const dx = this._x[i] * scale - offsetX - containerPoint.x;
      if (dx > limit || dx < -limit) continue;
      const dy = this._y[i] * scale - offsetY - containerPoint.y;
      const dist = dx * dx + dy * dy;
      if (dist <= bestDist) { // "<=" prefers later = stronger fires on ties
        bestDist = dist;
        best = i;
      }
    }
    return best;
  },
});

// ---------- popup ----------
function timeAgo(unixSeconds) {
  const hours = (Date.now() / 1000 - unixSeconds) / 3600;
  if (hours < 1) return "менше години тому";
  if (hours < 48) return `${Math.round(hours)} год тому`;
  return `${Math.round(hours / 24)} дн тому`;
}

function firePopupHtml(fire, sourceName) {
  const cls = FRP_CLASSES[frpClass(fire.frp)];
  const when = new Date(fire.time * 1000).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" });
  return `
    <div class="fire-popup">
      <div class="fire-popup-title"><span class="dot" style="background:${cls.color}"></span>Пожежа</div>
      <table>
        <tr><td>Потужність</td><td><b>${fire.frp.toFixed(1)} МВт</b></td></tr>
        <tr><td>Достовірність</td><td>${CONFIDENCE_NAMES[fire.confidence] ?? "—"}</td></tr>
        <tr><td>Виявлено</td><td>${when}<br><span class="muted">${timeAgo(fire.time)}, ${fire.day ? "вдень" : "вночі"}</span></td></tr>
        <tr><td>Супутник</td><td>${sourceName}</td></tr>
        <tr><td>Координати</td><td>${fire.lat.toFixed(3)}°, ${fire.lon.toFixed(3)}°</td></tr>
      </table>
    </div>`;
}

// ---------- legend + loading status ----------
const FireLegend = L.Control.extend({
  options: { position: "bottomleft" },

  onAdd() {
    const div = L.DomUtil.create("div", "fire-legend");
    div.innerHTML = `
      <div class="fire-legend-status">Пожежі: завантаження…</div>
      <div class="fire-legend-heat">
        <div class="heat-bar"></div>
        <div class="heat-labels"><span>мало пожеж</span><span>багато</span></div>
        <div class="fire-legend-hint">Наблизьте карту, щоб побачити окремі пожежі</div>
      </div>
      <div class="fire-legend-points">
        ${FRP_CLASSES.map((c) => `<div class="fire-legend-row"><span class="dot" style="background:${c.color}"></span>${c.label}</div>`).join("")}
      </div>
      <div class="fire-legend-source">Дані: NASA FIRMS</div>`;
    L.DomEvent.disableClickPropagation(div);
    this._status = div.querySelector(".fire-legend-status");
    this._heatPart = div.querySelector(".fire-legend-heat");
    this._pointsPart = div.querySelector(".fire-legend-points");
    return div;
  },

  setMode(mode) {
    if (!this._heatPart) return;
    this._heatPart.hidden = mode !== "heat";
    this._pointsPart.hidden = mode === "heat";
  },

  setStatus(html, isError = false) {
    if (!this._status) return;
    this._status.innerHTML = html;
    this._status.classList.toggle("error", isError);
  },
});
