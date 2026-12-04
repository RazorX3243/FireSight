// Плавний зум коліщатком миші та тачпадом.
//
// Стандартний зум Leaflet стрибає цілими рівнями й ігнорує прокрутку, поки йде анімація,
// тому відчувається ривками. Тут кожен «клік» коліщатка додає лише частину рівня
// до цільового зуму, а карта щокадру плавно під'їжджає до нього. Точка під курсором
// лишається на місці, як у Google Maps.

const SmoothWheelZoom = L.Handler.extend({
  options: {
    pxPerZoomLevel: 240, // скільки пікселів прокрутки = 1 рівень зуму (один клік коліщатка ≈ 100 px ≈ 0.4 рівня)
    pinchPxPerZoomLevel: 60, // щипок на тачпаді (wheel + ctrlKey) дає маленькі дельти, тож він чутливіший
    easing: 0.22,        // яку частку відстані до цілі проходимо за кадр (менше — плавніше, але повільніше)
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
    const diff = this._target - this._zoom;
    const done = Math.abs(diff) < 0.003;
    this._zoom = done ? this._target : this._zoom + diff * this.options.easing;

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
