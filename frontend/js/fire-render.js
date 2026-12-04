// Як шар пожеж (FireLayer з ../fires.js) малюється на карті під час зуму.
//
// Дані, теплова карта (_drawHeat), статистика й вікно пожежі лишаються з fires.js без змін.
// Цей файл замінює лише малювання:
//   • теплова карта і точки — на двох окремих полотнах (canvas), тож вони можуть
//     плавно перетікати одна в одну: при наближенні плями тануть, а точки проявляються;
//   • під час зуму полотна масштабуються разом з картою, а не зникають до кінця анімації;
//   • точки — «гарячі» кружечки з м'яким світінням; колір, як і раніше, = потужність (FRP),
//     центр кружечка стоїть рівно в координатах пожежі NASA FIRMS.

// Зум, на якому відбувається перехід. Між цими значеннями видно і плями, і точки.
const FIRE_BLEND = {
  pointsFrom: 4.3, // точки починають проявлятися
  pointsFull: 5.8, // точки повністю видимі
  heatFrom: 4.9,   // теплова карта починає танути
  heatGone: 6.6,   // теплової карти вже немає
};

function smoothstep(from, to, x) {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

// Прозорість кожного шару для дробового зуму: { heat: 0..1, points: 0..1 }
function fireBlend(zoom) {
  return {
    heat: 1 - smoothstep(FIRE_BLEND.heatFrom, FIRE_BLEND.heatGone, zoom),
    points: smoothstep(FIRE_BLEND.pointsFrom, FIRE_BLEND.pointsFull, zoom),
  };
}

// Радіус точки росте з зумом плавно, без стрибків.
function firePointRadius(zoom) {
  return Math.min(7, Math.max(1.4, 1.4 + (zoom - 4) * 0.85));
}
// Сильніші пожежі трохи більші — так їх видно серед слабких.
const FIRE_CLASS_SIZE = [0.8, 0.95, 1.1, 1.3];

// ---------- вигляд точки ----------
// Кожна точка — готова маленька картинка (спрайт): м'яке світіння навколо,
// світліший «гарячий» центр, тонкий темний контур, щоб точку було видно і на супутнику.
const fireSprites = {};

function mixWithWhite(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const channel = (shift) => Math.round(((n >> shift) & 255) + (255 - ((n >> shift) & 255)) * amount);
  return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
}

function hexToRgba(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function getFireSprite(cls, radius, dpr) {
  const r = Math.round(radius * 4) / 4; // кешуємо з кроком 0.25 px
  const key = `${cls}:${r}:${dpr}`;
  if (fireSprites[key]) return fireSprites[key];

  const color = FRP_CLASSES[cls].color;
  const glow = r * 2.4;
  const size = Math.ceil(glow * dpr) * 2 + 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const c = size / 2;
  ctx.scale(dpr, dpr);
  const cc = c / dpr;

  // 1) світіння
  const halo = ctx.createRadialGradient(cc, cc, r * 0.6, cc, cc, glow);
  halo.addColorStop(0, hexToRgba(color, 0.55));
  halo.addColorStop(0.45, hexToRgba(color, 0.18));
  halo.addColorStop(1, hexToRgba(color, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cc, cc, glow, 0, Math.PI * 2);
  ctx.fill();

  // 2) тонкий темний контур
  ctx.beginPath();
  ctx.arc(cc, cc, r + 0.6, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(25, 8, 4, 0.7)";
  ctx.fill();

  // 3) ядро: світлий центр → колір класу
  const core = ctx.createRadialGradient(cc - r * 0.25, cc - r * 0.25, 0, cc, cc, r);
  core.addColorStop(0, mixWithWhite(color, 0.7));
  core.addColorStop(0.55, color);
  core.addColorStop(1, color);
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cc, cc, r, 0, Math.PI * 2);
  ctx.fill();

  return (fireSprites[key] = canvas);
}

// ---------- шар ----------
FireLayer.include({
  onAdd(map) {
    this._map = map;
    if (!map.getPane("fires")) {
      map.createPane("fires").style.zIndex = 450; // над підкладкою, під маркером вибраної точки
    }
    const pane = map.getPane("fires");
    const makeCanvas = () => {
      const canvas = L.DomUtil.create("canvas", "fires-canvas leaflet-zoom-animated", pane);
      canvas.style.pointerEvents = "none"; // кліки йдуть на карту, влучання рахуємо самі
      canvas.style.opacity = 0;
      return canvas;
    };
    // Дві копії теплової карти: нову малюємо в приховану й плавно міняємо місцями.
    this._heatCanvases = [makeCanvas(), makeCanvas()];
    this._heatViews = [null, null];
    this._heatFront = 0;
    this._pointsCanvas = makeCanvas();
    this._pointsView = null;
    this._canvas = this._pointsCanvas; // для сумісності з кодом, що чекає this._canvas
    this._redraw();
  },

  onRemove() {
    [...this._heatCanvases, this._pointsCanvas].forEach((canvas) => L.DomUtil.remove(canvas));
    this._heatCanvases = null;
    this._pointsCanvas = null;
    this._canvas = null;
    this._map = null;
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

  // "heat" — переважно видно теплову карту, "points" — переважно точки (для легенди).
  getMode() {
    if (!this._map) return "heat";
    return fireBlend(this._map.getZoom()).points >= 0.5 ? "points" : "heat";
  },

  // Повне перемальовування (після зуму, переміщення, нових даних).
  _redraw() {
    if (!this._map || !this._pointsCanvas) return;
    const size = this._map.getSize();
    if (!size.x || !size.y) return; // карта прихована
    const blend = fireBlend(this._map.getZoom());
    this._updateHeat(blend, true);
    this._updatePoints(blend);
    this._notifyMode();
  },

  // Кадр плавного зуму: точки малюємо заново (це швидко), теплову карту лише масштабуємо
  // і зрідка перемальовуємо (вона повільніша: 20–60 мс).
  _onZoomFrame(event) {
    if (!event || !(event.flyTo || event.pinch)) return; // кінець звичайного зуму: далі буде moveend
    const blend = fireBlend(this._map.getZoom());
    this._updateHeat(blend, false);
    this._updatePoints(blend);
    this._notifyMode();
    this._skipMove = true; // "move" цього ж кадру вже оброблено
  },

  _onMoveFrame() {
    if (this._skipMove) { this._skipMove = false; return; }
    // Перетягування карти: теплова карта їде разом з картою сама, точки дорисовуємо по краях.
    if (this._frame) return;
    this._frame = requestAnimationFrame(() => {
      this._frame = null;
      if (this._map) this._updatePoints(fireBlend(this._map.getZoom()));
    });
  },

  // Звичайна анімація зуму: Leaflet плавно масштабує полотна CSS-ом (як плитки підкладки),
  // а прозорість плавно змінюється до нового рівня. Точне перемальовування — на moveend.
  _onZoomAnim(event) {
    const blend = fireBlend(event.zoom);
    this._heatCanvases.forEach((canvas, i) => {
      if (this._heatViews[i]) this._transform(canvas, this._heatViews[i], event.center, event.zoom);
    });
    this._setOpacity(this._heatCanvases[this._heatFront], this._heatViews[this._heatFront] ? blend.heat : 0);
    if (this._pointsView) this._transform(this._pointsCanvas, this._pointsView, event.center, event.zoom);
    this._setOpacity(this._pointsCanvas, this._pointsView ? blend.points : 0);
  },

  // Зсув і масштаб полотна, намальованого для view, під новий центр і зум карти.
  _transform(canvas, view, center, zoom) {
    const map = this._map;
    const scale = map.getZoomScale(zoom, view.zoom);
    const offset = map.getSize().multiplyBy(0.5).multiplyBy(-scale)
      .add(map.project(view.center, zoom))
      .subtract(map._getNewPixelOrigin(center, zoom));
    L.DomUtil.setTransform(canvas, offset, scale);
  },

  _setOpacity(canvas, value) {
    const v = value < 0.01 ? 0 : Math.round(value * 100) / 100;
    if (canvas.style.opacity !== String(v)) canvas.style.opacity = v;
  },

  // Полотно на весь екран карти в поточному положенні.
  _prepareCanvas(canvas, dpr) {
    const map = this._map;
    const size = map.getSize();
    const width = Math.round(size.x * dpr);
    const height = Math.round(size.y * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
    }
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return ctx;
  },

  _currentView() {
    return { center: this._map.getCenter(), zoom: this._map.getZoom() };
  },

  // ---- теплова карта ----
  _updateHeat(blend, final) {
    const map = this._map;
    const front = this._heatFront;
    const frontView = this._heatViews[front];
    const zoom = map.getZoom();

    if (blend.heat <= 0 || !this._count) {
      this._heatCanvases.forEach((canvas) => this._setOpacity(canvas, 0));
      if (final) this._heatViews = [null, null];
      return;
    }

    // Чи треба малювати теплову карту заново, а не просто масштабувати стару?
    let rerender;
    if (final) {
      rerender = true;
    } else if (!frontView) {
      rerender = true; // її ще немає (наприклад, віддаляємось від точок)
    } else {
      // При віддаленні стара картинка стискається й лишає порожні краї — оновлюємо частіше.
      const dz = zoom - frontView.zoom;
      const limit = dz < 0 ? 0.45 : 1.2;
      rerender = Math.abs(dz) > limit && performance.now() - (this._heatTime || 0) > 140;
    }

    if (rerender) {
      // Малюємо в задню копію й плавно міняємо копії місцями.
      const back = 1 - front;
      const canvas = this._heatCanvases[back];
      const ctx = this._prepareCanvas(canvas, 1); // плями розмиті — подвійна щільність пікселів не потрібна
      const size = map.getSize();
      const { scale, offsetX, offsetY } = this._view();
      this._drawHeat(ctx, size, 1, scale, offsetX, offsetY);
      this._heatViews[back] = this._currentView();
      this._heatTime = performance.now();
      this._heatFront = back;
      this._setOpacity(canvas, blend.heat);
      this._setOpacity(this._heatCanvases[front], 0);
      if (frontView) this._transform(this._heatCanvases[front], frontView, map.getCenter(), zoom);
    } else {
      this._transform(this._heatCanvases[front], frontView, map.getCenter(), zoom);
      this._setOpacity(this._heatCanvases[front], blend.heat);
      const other = this._heatViews[1 - front];
      if (other) this._transform(this._heatCanvases[1 - front], other, map.getCenter(), zoom);
    }
  },

  // ---- точки ----
  _updatePoints(blend) {
    const canvas = this._pointsCanvas;
    if (blend.points <= 0 || !this._count) {
      if (this._pointsView) {
        this._prepareCanvas(canvas, 1);
        this._pointsView = null;
      }
      this._setOpacity(canvas, 0);
      return;
    }

    const map = this._map;
    const dpr = window.devicePixelRatio || 1;
    const ctx = this._prepareCanvas(canvas, dpr);
    const size = map.getSize();
    const zoom = map.getZoom();
    const { scale, offsetX, offsetY } = this._view();
    const baseRadius = firePointRadius(zoom);
    const sprites = FIRE_CLASS_SIZE.map((k, cls) => getFireSprite(cls, baseRadius * k, dpr));
    const margin = baseRadius * 3.5;

    // Рядки відсортовані від слабких до сильних, тож сильні пожежі лягають зверху.
    for (let i = 0; i < this._count; i++) {
      const px = this._x[i] * scale - offsetX;
      const py = this._y[i] * scale - offsetY;
      if (px < -margin || py < -margin || px > size.x + margin || py > size.y + margin) continue;
      const sprite = sprites[this._cls[i]];
      const half = sprite.width / 2;
      ctx.drawImage(sprite, Math.round(px * dpr - half), Math.round(py * dpr - half));
    }
    this._pointsView = this._currentView();
    this._setOpacity(canvas, blend.points);
  },

  _notifyMode() {
    const mode = this.getMode();
    if (mode !== this._lastMode) {
      this._lastMode = mode;
      this.fire("modechange", { mode });
    }
  },

  // Найближча пожежа до точки екрана (в межах maxDistance px) або -1.
  fireAt(containerPoint, maxDistance = 8) {
    if (!this._map || !this._count) return -1;
    const { scale, offsetX, offsetY } = this._view();
    const limit = Math.max(maxDistance, firePointRadius(this._map.getZoom()) * 1.3 + 3);
    let best = -1;
    let bestDist = limit * limit;
    for (let i = 0; i < this._count; i++) {
      const dx = this._x[i] * scale - offsetX - containerPoint.x;
      if (dx > limit || dx < -limit) continue;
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
