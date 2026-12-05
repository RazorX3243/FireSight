// Плавний зум коліщатком миші та тачпадом.
//
// Стандартний зум Leaflet стрибає цілими рівнями й ігнорує прокрутку, поки йде анімація,
// тому відчувається ривками. Тут кожен «клік» коліщатка додає лише частину рівня
// до цільового зуму, а карта щокадру плавно під'їжджає до нього. Точка під курсором
// лишається на місці, як у Google Maps.

const SmoothWheelZoom = L.Handler.extend({
  options: {
    pxPerZoomLevel: 170, // скільки пікселів прокрутки = 1 рівень зуму (один клік коліщатка ≈ 100 px ≈ 0.6 рівня)
    pinchPxPerZoomLevel: 60, // щипок на тачпаді (wheel + ctrlKey) дає маленькі дельти, тож він чутливіший
    stiffness: 10,       // «пружина»: більше — швидше доїжджає до цілі, менше — м'якше й довше ковзає (≈ 0.4 с)
  },

  addHooks() {
    L.DomEvent.on(this._map.getContainer(), "wheel", this._onWheel, this);
    this._map.on("dragstart zoomanim", this._cancel, this);
  },

  removeHooks() {
    L.DomEvent.off(this._map.getContainer(), "wheel", this._onWheel, this);
    this._map.off("dragstart zoomanim", this._cancel, this);
    this._cancel();
  },

  _onWheel(event) {
    L.DomEvent.stop(event); // сторінка не прокручується
    const map = this._map;
    if (map._animatingZoom) return; // іде звичайна анімація (кнопки +/−, пошук)

    const delta = L.DomEvent.getWheelDelta(event);
    if (!delta) return;
    const px = event.ctrlKey ? this.options.pinchPxPerZoomLevel : this.options.pxPerZoomLevel;

    if (!this._frame) {
      // Початок жесту
      map._stop();
      this._zoom = map.getZoom();
      this._target = this._zoom;
      this._velocity = 0;
      this._lastTime = 0;
      map._moveStart(true, false);
      this._frame = requestAnimationFrame(() => this._step());
    }
    this._target = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), this._target + delta / px));

    // Точка карти під курсором, яку тримаємо на місці
    this._anchorPoint = map.mouseEventToContainerPoint(event);
    this._anchorLatLng = map.containerPointToLatLng(this._anchorPoint);
  },

  _step() {
    const map = this._map;
    // Зум рухається як на пружині з гасінням: плавно розганяється і плавно гальмує,
    // а нові клацання коліщатка лише підсувають ціль — швидкість не стрибає, тож рух без ривків.
    // Крок залежить від часу між кадрами, тому однаково на 60, 100 і 144 Гц.
    const now = performance.now();
    const dt = Math.min(0.05, (now - (this._lastTime || now - 16.7)) / 1000);
    this._lastTime = now;
    const w = this.options.stiffness;
    for (let t = 0; t < dt; t += 0.004) { // дрібні під-кроки — стабільно навіть при просіданні кадрів
      const h = Math.min(0.004, dt - t);
      const accel = w * w * (this._target - this._zoom) - 2 * w * this._velocity;
      this._velocity += accel * h;
      this._zoom += this._velocity * h;
    }
    const done = Math.abs(this._target - this._zoom) < 0.002 && Math.abs(this._velocity) < 0.02;
    if (done) this._zoom = this._target;

    // Центр, при якому _anchorLatLng опиниться рівно під курсором
    const zoom = this._zoom;
    const fromCenter = this._anchorPoint.subtract(map.getSize().divideBy(2));
    let center = map.unproject(map.project(this._anchorLatLng, zoom).subtract(fromCenter), zoom);
    center = map._limitCenter(center, zoom, map.options.maxBounds);

    if (done) {
      this._frame = null;
      map._move(center, zoom)._moveEnd(true);
    } else {
      // {flyTo: true} — підкладка не перезавантажує плитки щокадру, лише масштабує
      map._move(center, zoom, { flyTo: true });
      this._frame = requestAnimationFrame(() => this._step());
    }
  },

  _cancel() {
    if (!this._frame) return;
    cancelAnimationFrame(this._frame);
    this._frame = null;
    this._map._moveEnd(true);
  },
});
