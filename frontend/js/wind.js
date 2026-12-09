// Вітер на карті частинками (DESIGN.md §6, момент 5).
//
// Дані — лише реальні: поточний вітер Open-Meteo з нашого /api/weather у вузлах сітки над
// видимою областю (сітка прив'язана до глобальних градусів, тож бекенд і браузер повторно
// використовують відповіді). Між вузлами — зважена інтерполяція. Там, де вузлів немає,
// частинок немає. Коли карта охоплює пів світу, вузлів забагато — шар чекає наближення.
// Під час руху карти шар схований; поза картою, на прихованій вкладці — стоїть.
// prefers-reduced-motion: замість руху — нерухомі короткі штрихи за напрямком.

(() => {
  const STEPS = [0.25, 0.5, 1, 2, 3, 5, 10, 15];
  const MAX_NODES = 35;           // запитів на один вигляд карти, не більше
  const TTL = 10 * 60 * 1000;     // як кеш погоди на бекенді
  const CONCURRENCY = 4;
  const cache = new Map();        // "lat,lon" → { lat, lon, u, v, speed, t }
  const inflight = new Map();

  const keyOf = (lat, lon) => `${lat.toFixed(2)},${lon.toFixed(2)}`;
  function toVector(w) {
    const s = w.wind_speed ?? 0;
    const to = (((w.wind_direction ?? 0) + 180) * Math.PI) / 180;
    return { lat: w.lat, lon: w.lon, u: s * Math.sin(to), v: s * Math.cos(to), speed: s, t: Date.now() };
  }

  async function fetchNode(lat, lon) {
    const key = keyOf(lat, lon);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < TTL) return hit;
    if (inflight.has(key)) return inflight.get(key);
    const p = getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`)
      .then((w) => {
        if (w.wind_speed == null || w.wind_direction == null) return null;
        const node = toVector({ ...w, lat, lon });
        cache.set(key, node);
        return node;
      })
      .catch(() => null)
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  async function pool(tasks, n) {
    const out = [];
    let i = 0;
    await Promise.all(Array.from({ length: n }, async () => {
      while (i < tasks.length) { const k = i++; out[k] = await tasks[k](); }
    }));
    return out;
  }

  const WindLayer = L.Layer.extend({
    onAdd(m) {
      this._map = m;
      if (!m.getPane("wind")) m.createPane("wind").style.zIndex = 430; // над ризиком, під пожежами
      this._canvas = L.DomUtil.create("canvas", "wind-canvas leaflet-zoom-animated", m.getPane("wind"));
      this._canvas.style.pointerEvents = "none";
      this._nodes = [];
      this._kick = () => this._run();
      document.addEventListener("visibilitychange", this._kick);
      window.addEventListener("hashchange", this._kick);
      this._refresh();
    },
    onRemove() {
      this._stop();
      clearTimeout(this._timer);
      document.removeEventListener("visibilitychange", this._kick);
      window.removeEventListener("hashchange", this._kick);
      L.DomUtil.remove(this._canvas);
      this._canvas = null;
      fireLegend.setWind("");
    },
    getEvents() {
      return {
        // Під час зуму частинки завмирають, а полотно масштабується разом з картою (а не зникає);
        // при перетягуванні полотно їде з картою і частинки летять далі. Нове поле — після руху.
        zoomstart: this._stop, zoomanim: this._animateZoom, zoom: this._onZoomFrame,
        moveend: this._refreshSoon, resize: this._refreshSoon, basechange: this._run,
      };
    },

    _place(zoom, center) {
      if (!this._canvas || !this._topLeft) return;
      const m = this._map;
      L.DomUtil.setTransform(this._canvas, m._latLngToNewLayerPoint(this._topLeft, zoom, center), m.getZoomScale(zoom, this._zoom));
    },
    _animateZoom(e) { this._place(e.zoom, e.center); },
    _onZoomFrame(e) {
      if (e && (e.flyTo || e.pinch)) this._place(this._map.getZoom(), this._map.getCenter());
    },

    _hide() {
      this._stop();
      if (this._canvas) this._canvas.style.visibility = "hidden";
    },
    _refreshSoon() {
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this._refresh(), 350);
    },

    // Вузли сітки над видимою областю.
    _grid() {
      const b = this._map.getBounds();
      const south = Math.max(-80, b.getSouth()), north = Math.min(80, b.getNorth());
      const west = Math.max(-180, b.getWest()), east = Math.min(180, b.getEast());
      for (const step of STEPS) {
        const r0 = Math.floor(south / step), r1 = Math.ceil(north / step);
        const c0 = Math.floor(west / step), c1 = Math.ceil(east / step);
        const n = (r1 - r0 + 1) * (c1 - c0 + 1);
        if (n > MAX_NODES) continue;
        if (n < 12 && step !== STEPS[0]) {
          // надто рідко? беремо дрібніший крок, якщо він ще влазить
          const s = STEPS[STEPS.indexOf(step) - 1];
          const m = (Math.ceil(north / s) - Math.floor(south / s) + 1) * (Math.ceil(east / s) - Math.floor(west / s) + 1);
          if (m <= MAX_NODES) continue;
        }
        const pts = [];
        for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
          const lat = r * step, lon = c * step;
          if (lat < -80 || lat > 80 || lon < -180 || lon > 180) continue;
          pts.push([lat, lon]);
        }
        return { step, pts };
      }
      return null;
    },

    async _refresh() {
      if (!this._map || !this._canvas) return;
      const grid = this._grid();
      if (!grid) {
        this._nodes = [];
        this._hide();
        fireLegend.setWind("Вітер: наблизьте карту, щоб побачити частинки");
        return;
      }
      const id = (this._reqId = (this._reqId || 0) + 1);
      fireLegend.setWind("Вітер: завантаження…");
      const nodes = (await pool(grid.pts.map(([la, lo]) => () => fetchNode(la, lo)), CONCURRENCY)).filter(Boolean);
      if (id !== this._reqId || !this._map) return;
      this._step = grid.step;
      this._nodes = nodes;
      if (!nodes.length) { fireLegend.setWind("Вітер: немає даних для цієї області"); this._hide(); return; }
      const max = Math.max(...nodes.map((n) => n.speed));
      fireLegend.setWind(`Вітер · Open-Meteo, ${nodes.length} ${((n) => (n % 10 === 1 && n % 100 !== 11) ? "точка" : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) ? "точки" : "точок")(nodes.length)}, до ${Math.round(max)} км/год`);
      this._setup();
      this._run();
    },

    // Точне значення з панелі погоди (клік по карті) теж стає вузлом.
    addSample(w) {
      if (w?.wind_speed == null || w.wind_direction == null) return;
      cache.set(keyOf(w.lat, w.lon), toVector(w));
    },

    _setup() {
      const m = this._map;
      const size = m.getSize();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const c = this._canvas;
      c.width = size.x * dpr; c.height = size.y * dpr;
      c.style.width = `${size.x}px`; c.style.height = `${size.y}px`;
      L.DomUtil.setPosition(c, m.containerPointToLayerPoint([0, 0])); // скидає і масштаб після зуму
      this._topLeft = m.containerPointToLatLng([0, 0]);
      this._zoom = m.getZoom();
      c.style.visibility = "";
      this._dpr = dpr;
      this._size = size;
      // Вузли в пікселях екрана; поле — грубою сіткою 16 px (швидко, без обчислень у кадрі).
      const pts = this._nodes.map((n) => ({ ...m.latLngToContainerPoint([n.lat, n.lon]), u: n.u, v: n.v }));
      const cell = 16;
      const cols = Math.ceil(size.x / cell) + 1, rows = Math.ceil(size.y / cell) + 1;
      const field = new Float32Array(cols * rows * 2);
      const mask = new Uint8Array(cols * rows);
      const reach = (this._step / 360) * 256 * 2 ** m.getZoom() * 1.05; // відстань до найближчого вузла, далі даних немає
      for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
        const x = q * cell, y = r * cell;
        let su = 0, sv = 0, sw = 0, near = Infinity;
        for (const p of pts) {
          const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
          near = Math.min(near, d2);
          const w = 1 / (d2 + 1);
          su += p.u * w; sv += p.v * w; sw += w;
        }
        const k = r * cols + q;
        if (near > reach * reach) continue;
        mask[k] = 1;
        field[k * 2] = su / sw;
        field[k * 2 + 1] = -sv / sw; // на екрані y донизу
      }
      this._field = { field, mask, cols, rows, cell };
      const count = Math.round(Math.min(900, (size.x * size.y) / 1700));
      this._parts = Array.from({ length: count }, () => this._spawn({}));
      const ctx = c.getContext("2d");
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
    },

    _sample(x, y) {
      const { field, mask, cols, rows, cell } = this._field;
      const q = Math.round(x / cell), r = Math.round(y / cell);
      if (q < 0 || r < 0 || q >= cols || r >= rows) return null;
      const k = r * cols + q;
      if (!mask[k]) return null;
      return [field[k * 2], field[k * 2 + 1]];
    },

    _spawn(p) {
      for (let tries = 0; tries < 6; tries++) {
        p.x = Math.random() * this._size.x;
        p.y = Math.random() * this._size.y;
        if (this._sample(p.x, p.y)) break;
      }
      p.age = Math.floor(Math.random() * 70);
      return p;
    },

    _color() {
      return document.body.dataset.base === "light" ? FS.rgba("text", 0.42) : FS.rgba("on-ink", 0.5);
    },

    _stop() { cancelAnimationFrame(this._raf); this._raf = 0; },

    _run() {
      this._stop();
      if (!this._canvas || !this._field || !this._nodes.length) return;
      const onMap = !document.body.dataset.page || document.body.dataset.page === "map";
      if (document.hidden || !onMap) return;
      const ctx = this._canvas.getContext("2d");
      const dpr = this._dpr;
      const color = this._color();
      if (FS.motion.reduced) { this._drawStill(ctx, color); return; }
      // швидкість частинок: 10 км/год ≈ 0.45 px за кадр (наочно, не в масштабі карти)
      const k = 0.045;
      let last = 0;
      const frame = (now) => {
        this._raf = requestAnimationFrame(frame);
        if (now - last < 30) return; // ~30 к/с: вітру більше не треба, батарея ціла
        last = now;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = "destination-out";
        ctx.fillStyle = "rgba(0,0,0,0.2)"; // старі сліди холонуть (короткий хвіст, щоб не нагадувало дощ)
        ctx.fillRect(0, 0, this._canvas.width, this._canvas.height);
        ctx.globalCompositeOperation = "source-over";
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.lineCap = "round";
        ctx.beginPath();
        for (const p of this._parts) {
          const v = this._sample(p.x, p.y);
          if (!v || ++p.age > 70) { this._spawn(p); continue; }
          const nx = p.x + v[0] * k * 2, ny = p.y + v[1] * k * 2;
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(nx, ny);
          p.x = nx; p.y = ny;
        }
        ctx.stroke();
      };
      this._raf = requestAnimationFrame(frame);
    },

    // Без руху: короткі штрихи-стрілки за напрямком у сітці 48 px.
    _drawStill(ctx, color) {
      const dpr = this._dpr;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let y = 24; y < this._size.y; y += 48) for (let x = 24; x < this._size.x; x += 48) {
        const v = this._sample(x, y);
        if (!v) continue;
        const len = Math.hypot(v[0], v[1]) || 1;
        const L2 = Math.min(18, 6 + len * 0.4);
        const dx = (v[0] / len) * L2, dy = (v[1] / len) * L2;
        ctx.moveTo(x - dx / 2, y - dy / 2); ctx.lineTo(x + dx / 2, y + dy / 2);
        ctx.moveTo(x + dx / 2, y + dy / 2); ctx.lineTo(x + dx / 2 - dx * 0.3 - dy * 0.2, y + dy / 2 - dy * 0.3 + dx * 0.2);
      }
      ctx.stroke();
    },
  });

  const windLayer = new WindLayer();
  registerMapLayer("wind", windLayer, { visible: true });
  window.fsWind = windLayer;
})();
