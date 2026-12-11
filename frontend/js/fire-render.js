const FIRE_BLEND = { pointsFrom: 4.0, pointsFull: 6.2, overviewFrom: 4.6, overviewGone: 7.2 };

const FIRE_PAD = 0.3;
const FIRE_FRAME_BUDGET = 4;
const OVERVIEW_RES = 1;

function smoothstep(from, to, x) {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

function fireBlend(zoom) {
  return {
    overview: 1 - smoothstep(FIRE_BLEND.overviewFrom, FIRE_BLEND.overviewGone, zoom),
    points: smoothstep(FIRE_BLEND.pointsFrom, FIRE_BLEND.pointsFull, zoom),
  };
}

function firePointRadius(zoom) {
  return Math.min(6, Math.max(1.4, 1.4 + (zoom - 4) * 0.75));
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const FRP_RGB = FRP_CLASSES.map((c) => hexToRgb(c.color));
const FIRE_HALO_CSS = FS.rgba("fire-halo", 0.85);
const isLightBase = () => document.body.dataset.base === "light";
const rgba = ([r, g, b], a) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;

const fireSpriteCache = {};
function cachedSprite(key, size, draw) {
  if (fireSpriteCache[key]) return fireSpriteCache[key];
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.max(2, Math.ceil(size));
  draw(canvas.getContext("2d"), canvas.width / 2);
  return (fireSpriteCache[key] = canvas);
}

function glowSprite(cls, r, dpr) {
  const rr = Math.round(r * 4) / 4;
  return cachedSprite(`glow:${cls}:${rr}:${dpr}`, rr * 2 * dpr, (ctx, c) => {
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    const rgb = FRP_RGB[cls];
    g.addColorStop(0, rgba(rgb.map((v) => v + (255 - v) * 0.5), 1));
    g.addColorStop(0.18, rgba(rgb, 0.9));
    g.addColorStop(0.5, rgba(rgb, 0.25));
    g.addColorStop(1, rgba(rgb, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, c * 2, c * 2);
  });
}

const DENSITY_CELL = 10;
const DENSITY_STEPS = [14, 90, 320];
function emberSprite(level, r, dpr) {
  return cachedSprite(`ember:${level}:${r}:${dpr}`, r * 2 * dpr, (ctx, c) => {
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    const rgb = FRP_RGB[level];
    g.addColorStop(0, rgba(rgb, 1));
    g.addColorStop(0.45, rgba(rgb, 0.8));
    g.addColorStop(1, rgba(rgb, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, c * 2, c * 2);
  });
}

function haloGlowSprite(r, dpr) {
  return cachedSprite(`halo:${r}:${dpr}`, r * 2 * dpr, (ctx, c) => {
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0, rgba(FRP_RGB[3], 1));
    g.addColorStop(0.25, rgba(FRP_RGB[2], 1));
    g.addColorStop(0.4, FS.rgba("fire-halo", 0.45));
    g.addColorStop(1, FS.rgba("fire-halo", 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, c * 2, c * 2);
  });
}

const FIRE_POINT_STYLES = {
  cross: {
    begin(layer, view) {
      const arm = Math.max(2.5, firePointRadius(view.zoom) * 1.6);
      return { arm, margin: arm + 2, pale: [] };
    },
    draw(layer, ctx, view, st, from, to, dpr) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      let cls = -1;
      const flush = () => {
        ctx.strokeStyle = FIRE_HALO_CSS;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = FRP_CLASSES[cls].color;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      };
      ctx.beginPath();
      for (let i = from; i < to; i++) {
        const px = layer._x[i] * view.scale - view.ox;
        const py = layer._y[i] * view.scale - view.oy;
        if (px < -st.margin || py < -st.margin || px > view.w + st.margin || py > view.h + st.margin) continue;
        if (!layer._isShown(i)) continue;
        if (layer._isPale(i)) { st.pale.push(i); continue; }
        if (layer._cls[i] !== cls) {
          if (cls !== -1) flush();
          cls = layer._cls[i];
          ctx.beginPath();
        }
        const a = st.arm * [0.8, 0.95, 1.1, 1.35][cls];
        const x = Math.round(px) + 0.5;
        const y = Math.round(py) + 0.5;
        ctx.moveTo(x - a, y); ctx.lineTo(x + a, y);
        ctx.moveTo(x, y - a); ctx.lineTo(x, y + a);
      }
      if (cls !== -1) flush();

      if (st.pale.length) {
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1;
        for (const i of st.pale) {
          const x = Math.round(layer._x[i] * view.scale - view.ox) + 0.5;
          const y = Math.round(layer._y[i] * view.scale - view.oy) + 0.5;
          const a = st.arm * 0.75;
          ctx.strokeStyle = FRP_CLASSES[layer._cls[i]].color;
          ctx.beginPath();
          ctx.moveTo(x - a, y); ctx.lineTo(x + a, y);
          ctx.moveTo(x, y - a); ctx.lineTo(x, y + a);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        st.pale.length = 0;
      }
    },
  },
};

FireLayer.include({
  onAdd(map) {
    this._map = map;
    if (!map.getPane("fires")) {
      map.createPane("fires").style.zIndex = 450;
    }
    const pane = map.getPane("fires");
    const makeBuffer = (extraClass) => {
      const canvas = L.DomUtil.create("canvas", `fires-canvas leaflet-zoom-animated ${extraClass}`, pane);
      canvas.style.pointerEvents = "none";
      canvas.style.opacity = 0;
      return { canvas, view: null };
    };
    this._overview = [makeBuffer("fires-overview"), makeBuffer("fires-overview")];
    this._overviewFront = 0;
    this._points = [makeBuffer("fires-points"), makeBuffer("fires-points")];
    this._pointsFront = 0;
    this._job = null;
    this._canvas = this._points[0].canvas;
    this._redraw();
  },

  onRemove() {
    this._cancelJob();
    [...this._overview, ...this._points].forEach((b) => L.DomUtil.remove(b.canvas));
    this._overview = this._points = this._canvas = this._map = null;
  },

  getEvents() {
    return {
      zoomanim: this._onZoomAnim,
      zoom: this._onZoomFrame,
      move: this._onMoveFrame,
      moveend: this._onMoveEnd,
      viewreset: this._redraw,
      resize: this._redraw,
    };
  },

  getMode() {
    if (!this._map) return "heat";
    return this._map.getZoom() < 5.5 ? "heat" : "points";
  },

  _redraw() {
    if (!this._map || !this._points) return;
    const size = this._map.getSize();
    if (!size.x || !size.y) return;
    const blend = fireBlend(this._map.getZoom());
    this._renderOverview(blend);
    this._cancelJob();
    if (blend.points > 0 && this._count) {
      this._startPointsJob();
      this._runJob(Infinity);
    } else {
      this._points.forEach((b) => { b.view = null; });
    }
    this._placeAll();
    this._notifyMode();
  },

  _drift(view) {
    if (!view || Math.abs(view.zoom - this._map.getZoom()) > 1e-6) return Infinity;
    const now = this._makeView();
    if (now.w !== view.w || now.h !== view.h) return Infinity;
    const pad = FIRE_PAD / (1 + 2 * FIRE_PAD);
    return Math.max(Math.abs(now.ox - view.ox) / (view.w * pad), Math.abs(now.oy - view.oy) / (view.h * pad));
  },

  _onMoveEnd() {
    if (!this._map || !this._points || !this._count) { this._redraw(); return; }
    const blend = fireBlend(this._map.getZoom());
    const ov = blend.overview > 0 ? this._drift(this._overview[this._overviewFront].view) : 0;
    const pt = blend.points > 0 ? this._drift(this._points[this._pointsFront].view) : 0;
    if (ov >= 1 || pt >= 1) { this._redraw(); return; }
    if (ov > 0.5) this._renderOverview(blend);
    if (pt > 0.3 && !this._job) this._startPointsJob();
    this._placeAll();
    this._notifyMode();
  },

  _onZoomFrame(event) {
    if (!event || !(event.flyTo || event.pinch)) return;
    this._skipMove = true;
    const zoom = this._map.getZoom();
    const blend = fireBlend(zoom);

    const ov = this._overview[this._overviewFront];
    if (blend.overview > 0 && this._count) {
      const dz = ov.view ? zoom - ov.view.zoom : -Infinity;
      const limit = dz < 0 ? 0.4 : 1;
      if (Math.abs(dz) > limit && performance.now() - (this._overviewTime || 0) > 120) {
        this._renderOverview(blend);
      }
    }

    if (blend.points > 0 && this._count) {
      const front = this._points[this._pointsFront];
      const dz = front.view ? Math.abs(zoom - front.view.zoom) : Infinity;
      if (dz > 0.2 && !this._job) this._startPointsJob();
    }
    this._placeAll();
    this._notifyMode();
  },

  _onMoveFrame() {
    if (this._skipMove) { this._skipMove = false; return; }
    if (!this._count) return;
    const blend = fireBlend(this._map.getZoom());
    if (blend.overview > 0 && this._drift(this._overview[this._overviewFront].view) > 0.6 &&
        performance.now() - (this._overviewTime || 0) > 120) {
      this._renderOverview(blend);
      this._placeAll();
    }
    if (!this._job && blend.points > 0 && this._drift(this._points[this._pointsFront].view) > 0.3) this._startPointsJob();
  },

  _onZoomAnim(event) {
    this._cancelJob();
    const origin = this._map._getNewPixelOrigin(event.center, event.zoom);
    this._placeAll(event.zoom, origin);
  },

  _makeView() {
    const map = this._map;
    const size = map.getSize();
    const zoom = map.getZoom();
    const center = map.project(map.getCenter(), zoom);
    const padX = Math.round(size.x * FIRE_PAD);
    const padY = Math.round(size.y * FIRE_PAD);
    return {
      zoom,
      scale: 2 ** zoom,
      ox: center.x - size.x / 2 - padX,
      oy: center.y - size.y / 2 - padY,
      w: size.x + padX * 2,
      h: size.y + padY * 2,
    };
  },

  _place(buffer, zoom, origin) {
    const s = 2 ** (zoom - buffer.view.zoom);
    L.DomUtil.setTransform(buffer.canvas, L.point(buffer.view.ox * s - origin.x, buffer.view.oy * s - origin.y), s);
  },

  _placeAll(zoom = this._map.getZoom(), origin = this._map.getPixelOrigin()) {
    const blend = fireBlend(zoom);
    this._overview.forEach((b, i) => {
      if (b.view) this._place(b, zoom, origin);
      this._setOpacity(b.canvas, b.view && i === this._overviewFront ? blend.overview : 0);
    });
    this._points.forEach((b, i) => {
      if (b.view) this._place(b, zoom, origin);
      this._setOpacity(b.canvas, b.view && i === this._pointsFront ? blend.points : 0);
    });
  },

  _setOpacity(canvas, value) {
    const v = String(value < 0.01 ? 0 : Math.round(value * 100) / 100);
    if (canvas.style.opacity !== v) canvas.style.opacity = v;
    const visibility = v === "0" ? "hidden" : "";
    if (canvas.style.visibility !== visibility) canvas.style.visibility = visibility;
  },

  _resizeCanvas(canvas, view, res) {
    const width = Math.round(view.w * res);
    const height = Math.round(view.h * res);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.style.width = `${view.w}px`;
    canvas.style.height = `${view.h}px`;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);
    return ctx;
  },

  _renderOverview(blend) {
    if (blend.overview <= 0 || !this._count) {
      this._overview.forEach((b) => { b.view = null; });
      return;
    }
    const back = 1 - this._overviewFront;
    const buffer = this._overview[back];
    const view = this._makeView();
    const ctx = this._resizeCanvas(buffer.canvas, view, OVERVIEW_RES);
    this._drawGlowOverview(ctx, view);
    buffer.view = view;
    this._overviewFront = back;
    this._overviewTime = performance.now();
  },

  _drawGlowOverview(ctx, view) {
    const light = isLightBase();
    if (!light) { this._drawDensityOverview(ctx, view); return; }
    const sprite = haloGlowSprite(7, OVERVIEW_RES);
    const half = sprite.width / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 0.55;
    const m = 10;
    for (let i = 0; i < this._count; i++) {
      const px = this._x[i] * view.scale - view.ox;
      const py = this._y[i] * view.scale - view.oy;
      if (px < -m || py < -m || px > view.w + m || py > view.h + m) continue;
      if (!this._isShown(i)) continue;
      ctx.drawImage(sprite, Math.round(px * OVERVIEW_RES - half), Math.round(py * OVERVIEW_RES - half));
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  },

  _drawDensityOverview(ctx, view) {
    const m = 10, cells = new Map(), shown = [];
    for (let i = 0; i < this._count; i++) {
      const wx = this._x[i] * view.scale, wy = this._y[i] * view.scale;
      const px = wx - view.ox, py = wy - view.oy;
      if (px < -m || py < -m || px > view.w + m || py > view.h + m || !this._isShown(i)) continue;
      const key = Math.floor(wx / DENSITY_CELL) * 100000 + Math.floor(wy / DENSITY_CELL);
      cells.set(key, (cells.get(key) || 0) + 1);
      shown.push(px, py, key);
    }
    const levels = [[], [], [], []];
    const steps = DENSITY_STEPS.map((s) => s * 0.6 ** (view.zoom - 3));
    for (let k = 0; k < shown.length; k += 3) {
      const n = cells.get(shown[k + 2]);
      levels[steps.filter((s) => n >= s).length].push(shown[k], shown[k + 1]);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    levels.forEach((pts, level) => {
      const sprite = emberSprite(level, level === 0 ? 3.5 : 3, OVERVIEW_RES);
      const half = sprite.width / 2;
      ctx.globalAlpha = level === 0 ? 0.85 : 0.7;
      for (let k = 0; k < pts.length; k += 2) ctx.drawImage(sprite, Math.round(pts[k] * OVERVIEW_RES - half), Math.round(pts[k + 1] * OVERVIEW_RES - half));
    });
    ctx.globalAlpha = 1;
  },

  _startPointsJob() {
    const back = 1 - this._pointsFront;
    const buffer = this._points[back];
    const view = this._makeView();
    const dpr = window.devicePixelRatio || 1;
    const style = FIRE_POINT_STYLES.cross;
    buffer.view = null;
    this._setOpacity(buffer.canvas, 0);
    const ctx = this._resizeCanvas(buffer.canvas, view, dpr);
    if (this._drawAreas) this._drawAreas(ctx, view, dpr);
    this._job = {
      back,
      view,
      dpr,
      style,
      state: style.begin(this, view, dpr),
      ctx,
      next: 0,
      frame: requestAnimationFrame(() => this._runJob(FIRE_FRAME_BUDGET)),
    };
  },

  _runJob(budget) {
    const job = this._job;
    if (!job || !this._map) return;
    cancelAnimationFrame(job.frame);
    const start = performance.now();
    const BATCH = 400;
    while (job.next < this._count) {
      const to = Math.min(this._count, job.next + BATCH);
      job.style.draw(this, job.ctx, job.view, job.state, job.next, to, job.dpr);
      job.next = to;
      if (performance.now() - start > budget) break;
    }
    if (job.next < this._count) {
      job.frame = requestAnimationFrame(() => this._runJob(FIRE_FRAME_BUDGET));
      return;
    }
    this._points[job.back].view = job.view;
    this._pointsFront = job.back;
    this._pointsTime = performance.now();
    this._job = null;
    this._placeAll();
  },

  _cancelJob() {
    if (!this._job) return;
    cancelAnimationFrame(this._job.frame);
    this._job = null;
  },

  _notifyMode() {
    const mode = this.getMode();
    if (mode !== this._lastMode) {
      this._lastMode = mode;
      this.fire("modechange", { mode });
    }
  },

  _isShown() { return true; },
  _isPale() { return false; },

  fireAt(containerPoint, maxDistance = 8) {
    if (!this._map || !this._count) return -1;
    const { scale, offsetX, offsetY } = this._view();
    const limit = Math.max(maxDistance, firePointRadius(this._map.getZoom()) * 1.5 + 3);
    let best = -1;
    let bestDist = limit * limit;
    for (let i = 0; i < this._count; i++) {
      const dx = this._x[i] * scale - offsetX - containerPoint.x;
      if (dx > limit || dx < -limit) continue;
      if (!this._isShown(i)) continue;
      const dy = this._y[i] * scale - offsetY - containerPoint.y;
      const dist = dx * dx + dy * dy;
      if (dist <= bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  },
});

const PULSE_MAX = 400;
const PULSE_FPS = 30;
const PULSE_FROM_CLASS = 1;

const pulseOnAdd = FireLayer.prototype.onAdd;
const pulseOnRemove = FireLayer.prototype.onRemove;
const pulseGetEvents = FireLayer.prototype.getEvents;
const pulseSetData = FireLayer.prototype.setData;

FireLayer.include({
  onAdd(map) {
    pulseOnAdd.call(this, map);
    this._pulse = L.DomUtil.create("canvas", "fires-pulse", map.getPane("fires"));
    this._pulse.style.pointerEvents = "none";
    this._pulseList = [];
    this._pulseVisible = () => { this._pulseKick(); };
    document.addEventListener("visibilitychange", this._pulseVisible);
    window.addEventListener("hashchange", this._pulseVisible);
    map.on("basechange", this._redraw, this);
    this._pulseCollect();
  },

  onRemove(map) {
    cancelAnimationFrame(this._pulseRaf);
    this._pulseRaf = 0;
    document.removeEventListener("visibilitychange", this._pulseVisible);
    window.removeEventListener("hashchange", this._pulseVisible);
    map.off("basechange", this._redraw, this);
    L.DomUtil.remove(this._pulse);
    this._pulse = null;
    pulseOnRemove.call(this, map);
  },

  setData(data) {
    pulseSetData.call(this, data);
    this._pulseBorn = performance.now();
    this._pulseCollect();
  },

  getEvents() {
    const events = pulseGetEvents.call(this);
    const moveend = events.moveend;
    return {
      ...events,
      zoomstart: this._pulseHide,
      moveend(e) { moveend.call(this, e); this._pulseCollect(); },
    };
  },

  _pulseHide() {
    if (!this._pulse) return;
    this._pulse.style.visibility = "hidden";
    cancelAnimationFrame(this._pulseRaf);
    this._pulseRaf = 0;
  },

  _pulseCollect() {
    const map = this._map;
    if (!map || !this._pulse) return;
    const size = map.getSize();
    if (!size.x || !size.y) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this._pulse.width = size.x * dpr;
    this._pulse.height = size.y * dpr;
    this._pulse.style.width = `${size.x}px`;
    this._pulse.style.height = `${size.y}px`;
    L.DomUtil.setPosition(this._pulse, map.containerPointToLayerPoint([0, 0]));
    this._pulseDpr = dpr;

    const list = [];
    let strongest = -1;
    if (this._count) {
      const { scale, offsetX, offsetY } = this._view();
      const frpIndex = this._field.frp;
      for (let i = this._count - 1; i >= 0 && list.length < PULSE_MAX; i--) {
        const px = this._x[i] * scale - offsetX;
        const py = this._y[i] * scale - offsetY;
        if (px < -20 || py < -20 || px > size.x + 20 || py > size.y + 20) continue;
        if (!this._isShown(i)) continue;
        if (strongest < 0) strongest = list.length;
        if (this._cls[i] < PULSE_FROM_CLASS && strongest !== list.length) break;
        const frp = this._rows[i][frpIndex];
        list.push({
          x: px, y: py, cls: this._cls[i],
          amp: Math.min(1, Math.log10(Math.max(frp, 5)) / 2.7),
          period: 3200 - Math.min(1400, Math.log10(Math.max(frp, 5)) * 520),
          phase: (i * 0.6180339) % 1,
        });
      }
    }
    this._pulseList = list;
    this._pulseStrongest = strongest;
    this._pulse.style.visibility = "";
    this._pulseKick();
  },

  _pulseKick() {
    if (!this._pulse) return;
    cancelAnimationFrame(this._pulseRaf);
    this._pulseRaf = 0;
    const running = !document.hidden && document.body.dataset.page !== "other" && !FS.motion.reduced &&
      (!document.body.dataset.page || document.body.dataset.page === "map");
    this._pulseDraw(performance.now());
    if (!running || !this._pulseList.length) return;
    let last = 0;
    const loop = (now) => {
      this._pulseRaf = requestAnimationFrame(loop);
      if (now - last < 1000 / PULSE_FPS - 2) return;
      last = now;
      this._pulseDraw(now);
    };
    this._pulseRaf = requestAnimationFrame(loop);
  },

  _pulseDraw(now) {
    const canvas = this._pulse;
    if (!canvas || !this._map) return;
    const ctx = canvas.getContext("2d");
    const dpr = this._pulseDpr || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this._pulseList.length) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const zoom = this._map.getZoom();
    const pointsAlpha = fireBlend(zoom).points;
    const still = FS.motion.reduced;
    const born = Math.min(1, (now - (this._pulseBorn || 0)) / 500);
    const light = isLightBase();
    const r0 = firePointRadius(zoom);

    if (pointsAlpha > 0) {
      ctx.globalCompositeOperation = light ? "source-over" : "lighter";
      for (const p of this._pulseList) {
        if (p.cls < PULSE_FROM_CLASS) continue;
        const t = still ? 0.5 : 0.5 - 0.5 * Math.cos(2 * Math.PI * ((now / p.period + p.phase) % 1));
        const r = r0 * (2.2 + p.cls * 0.9) * (1 + 0.35 * p.amp * t);
        const sprite = light ? haloGlowSprite(Math.round(r), dpr) : glowSprite(p.cls, Math.round(r), dpr);
        ctx.globalAlpha = pointsAlpha * born * (light ? 0.2 + 0.25 * p.amp * t : 0.28 + 0.42 * p.amp * t);
        ctx.drawImage(sprite, p.x - r, p.y - r, r * 2, r * 2);
      }
    }

    const s = this._pulseList[this._pulseStrongest];
    if (s) {
      ctx.globalCompositeOperation = "source-over";
      const k = still ? 0.35 : (now % 2400) / 2400;
      const ease = 1 - Math.pow(1 - k, 3);
      const R = 6 + ease * 26;
      const a = born * (still ? 0.9 : 1 - k);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = FS.rgba("fire-halo", 0.55 * a);
      ctx.beginPath(); ctx.arc(s.x, s.y, R, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = rgba(FRP_RGB[3], a);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  },
});
