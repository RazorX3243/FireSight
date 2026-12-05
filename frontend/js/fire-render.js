// Як шар пожеж (FireLayer з ../fires.js) малюється на карті.
//
// Дані, статистика й вікно пожежі лишаються з fires.js (Богдана).
// Цей файл замінює лише малювання, щоб воно не гальмувало:
//   • огляд («сяйво») і точки («приціли») — на окремих полотнах (canvas); при наближенні
//     огляд тане, а точки проявляються;
//   • під час зуму і перетягування полотна лише зсуваються й масштабуються (це майже
//     безкоштовно), а перемальовуються у фоні частинами по кілька мілісекунд за кадр,
//     тож кадри не пропускаються;
//   • полотна трохи більші за екран, щоб при перетягуванні не було порожніх країв.
// Центр кожної точки стоїть рівно в координатах пожежі NASA FIRMS, колір = потужність (FRP).

// ---------- вигляд ----------
// Здалеку — «Сяйво»: кожна пожежа ледь світиться, а там, де їх тисячі, все розгоряється.
// Зблизька — «Приціли»: тонкий хрестик рівно в координаті пожежі, колір = потужність.

// Зум, на якому огляд переходить у точки. Між цими значеннями видно і те, і те.
const FIRE_BLEND = { pointsFrom: 4.0, pointsFull: 6.2, overviewFrom: 4.6, overviewGone: 7.2 };

const FIRE_PAD = 0.15;          // полотно більше за екран на 15 % з кожного боку
const FIRE_FRAME_BUDGET = 4;    // мс на кадр для фонового малювання точок
const OVERVIEW_RES = 0.5;       // огляд розмитий/грубий — малюємо його в половинній роздільності

function smoothstep(from, to, x) {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

// Прозорість огляду і точок для дробового зуму.
function fireBlend(zoom) {
  return {
    overview: 1 - smoothstep(FIRE_BLEND.overviewFrom, FIRE_BLEND.overviewGone, zoom),
    points: smoothstep(FIRE_BLEND.pointsFrom, FIRE_BLEND.pointsFull, zoom),
  };
}

// Розмір точки плавно росте з зумом.
function firePointRadius(zoom) {
  return Math.min(6, Math.max(1.4, 1.4 + (zoom - 4) * 0.75));
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const FRP_RGB = FRP_CLASSES.map((c) => hexToRgb(c.color));
const rgba = ([r, g, b], a) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;

// ---------- спрайти (готові маленькі картинки точок) ----------
const fireSpriteCache = {};
function cachedSprite(key, size, draw) {
  if (fireSpriteCache[key]) return fireSpriteCache[key];
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.max(2, Math.ceil(size));
  draw(canvas.getContext("2d"), canvas.width / 2);
  return (fireSpriteCache[key] = canvas);
}

// Світна пляма для «сяйва»: додається світлом, як вогні нічного міста з космосу.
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

// ---------- як малюється кожна точка в кожному стилі ----------
// begin() готує все потрібне один раз, draw(...) малює частину пожеж [from, to).
const FIRE_POINT_STYLES = {
  // «Приціли»: тонкий хрестик рівно в координаті, як на картах пожежників. Колір = потужність.
  cross: {
    begin(layer, view) {
      const arm = Math.max(2.5, firePointRadius(view.zoom) * 1.6);
      return { arm, margin: arm + 2, pale: [] };
    },
    draw(layer, ctx, view, st, from, to, dpr) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      let cls = -1;
      const flush = () => {
        ctx.strokeStyle = "rgba(10, 4, 2, 0.8)"; // темна підкладка, щоб хрестик читався на супутнику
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
        if (layer._isPale(i)) { st.pale.push(i); continue; } // одиночні — окремо, блідіше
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

      // Ймовірні невеликі й сумнівні (одиночні точки): тонший, блідий хрестик без підкладки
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

// ---------- шар ----------
FireLayer.include({
  onAdd(map) {
    this._map = map;
    if (!map.getPane("fires")) {
      map.createPane("fires").style.zIndex = 450; // над підкладкою, під маркером вибраної точки
    }
    const pane = map.getPane("fires");
    const makeBuffer = (extraClass) => {
      const canvas = L.DomUtil.create("canvas", `fires-canvas leaflet-zoom-animated ${extraClass}`, pane);
      canvas.style.pointerEvents = "none"; // кліки йдуть на карту, влучання рахуємо самі
      canvas.style.opacity = 0;
      return { canvas, view: null };
    };
    // По дві копії: показуємо одну, нову малюємо в іншу й міняємо місцями.
    this._overview = [makeBuffer("fires-overview"), makeBuffer("fires-overview")];
    this._overviewFront = 0;
    this._points = [makeBuffer("fires-points"), makeBuffer("fires-points")];
    this._pointsFront = 0;
    this._job = null;
    this._canvas = this._points[0].canvas; // для сумісності з кодом, що чекає this._canvas
    this._redraw();
  },

  onRemove() {
    this._cancelJob();
    [...this._overview, ...this._points].forEach((b) => L.DomUtil.remove(b.canvas));
    this._overview = this._points = this._canvas = this._map = null;
  },

  getEvents() {
    return {
      zoomanim: this._onZoomAnim, // звичайна анімація: кнопки +/−, подвійний клік, пошук
      zoom: this._onZoomFrame,    // кожен кадр плавного зуму коліщатком, flyTo, щипка
      move: this._onMoveFrame,
      moveend: this._redraw,
      viewreset: this._redraw,
      resize: this._redraw,
    };
  },

  // "heat" — здалеку (легенда показує шкалу «мало/багато»), "points" — окремі пожежі.
  getMode() {
    if (!this._map) return "heat";
    return this._map.getZoom() < 5.5 ? "heat" : "points";
  },

  // ---- події ----

  // Після зуму/переміщення/нових даних: усе перемальовуємо одразу й точно.
  _redraw() {
    if (!this._map || !this._points) return;
    const size = this._map.getSize();
    if (!size.x || !size.y) return; // карта прихована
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

  // Кадр плавного зуму: лише зсуваємо/масштабуємо полотна; перемальовуємо у фоні, коли
  // картинка вже надто розтягнута чи стиснута.
  _onZoomFrame(event) {
    if (!event || !(event.flyTo || event.pinch)) return; // кінець звичайного зуму: далі буде moveend
    this._skipMove = true; // "move" цього ж кадру вже оброблено
    const zoom = this._map.getZoom();
    const blend = fireBlend(zoom);

    const ov = this._overview[this._overviewFront];
    if (blend.overview > 0 && this._count) {
      const dz = ov.view ? zoom - ov.view.zoom : -Infinity;
      // Віддаляємось — стиснута картинка лишає порожні краї, тож оновлюємо частіше.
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
    // Перетягування: полотна їдуть разом з картою; поки тягнемо, точки дорисовуються у фоні.
    if (!this._job && this._count && fireBlend(this._map.getZoom()).points > 0 &&
        performance.now() - (this._pointsTime || 0) > 150) {
      this._startPointsJob();
    }
  },

  // Звичайна анімація: Leaflet плавно масштабує полотна CSS-ом, як плитки підкладки.
  _onZoomAnim(event) {
    this._cancelJob();
    const origin = this._map._getNewPixelOrigin(event.center, event.zoom);
    this._placeAll(event.zoom, origin);
  },

  // ---- розміщення полотен ----

  // Ділянка карти (з запасом), для якої зараз малюємо.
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
      ox: center.x - size.x / 2 - padX, // світові пікселі лівого верхнього кута полотна
      oy: center.y - size.y / 2 - padY,
      w: size.x + padX * 2,
      h: size.y + padY * 2,
    };
  },

  // Ставить полотно, намальоване для buffer.view, на своє місце для зуму zoom.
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
    // Невидиме полотно ховаємо зовсім, щоб браузер не витрачав час на його показ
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

  // ---- огляд (здалеку) ----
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

  // Огляд «Сяйво»: кожна пожежа — тьмяна світна цятка, яка додається світлом.
  // Поодинокі ледь жевріють, а там, де їх тисячі, розгоряється яскраве сяйво.
  _drawGlowOverview(ctx, view) {
    const sprite = glowSprite(2, 7, OVERVIEW_RES);
    const half = sprite.width / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = Math.min(0.5, 0.14 + Math.max(0, view.zoom - 2) * 0.09);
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

  // ---- точки: фонове малювання частинами ----
  _startPointsJob() {
    const back = 1 - this._pointsFront;
    const buffer = this._points[back];
    const view = this._makeView();
    const dpr = window.devicePixelRatio || 1;
    const style = FIRE_POINT_STYLES.cross;
    buffer.view = null; // поки малюємо, ця копія схована
    this._setOpacity(buffer.canvas, 0);
    const ctx = this._resizeCanvas(buffer.canvas, view, dpr);
    if (this._drawAreas) this._drawAreas(ctx, view, dpr); // області пожеж (js/fire-clusters.js) — під точками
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
    // Готово: нова картинка замінює стару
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

  // Фільтр (js/fire-clusters.js): чи показувати точку і чи малювати її блідою.
  _isShown() { return true; },
  _isPale() { return false; },

  // Найближча пожежа до точки екрана (в межах maxDistance px) або -1.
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
      if (dist <= bestDist) { // "<=" — при рівності береться сильніша (вона пізніше в списку)
        bestDist = dist;
        best = i;
      }
    }
    return best;
  },
});
