// Українські назви міст і кордони поверх підкладок. Готові підписи Esri бувають лише англійською.
// Дані — Natural Earth (public domain): data/places-uk.json і data/borders.json, кордони у міжнародно визнаних межах України.
// Рядок міста: [назва, широта, довгота, мінімальний зум, індекс країни].

let placesPromise = null;
function loadPlaces() {
  placesPromise ??= fetch("data/places-uk.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .catch(() => { placesPromise = null; return { countries: [], places: [] }; });
  return placesPromise;
}
let bordersPromise = null;
function loadBorders() {
  bordersPromise ??= fetch("data/borders.json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .catch(() => { bordersPromise = null; return []; });
  return bordersPromise;
}

// Найближче місто до точки: { name, country, km, where }. Це орієнтир, а не адреса.
async function nearestPlace(lat, lon) {
  const { countries, places } = await loadPlaces();
  let best = null, bestKm = Infinity;
  for (const p of places) {
    if (Math.abs(p[1] - lat) > 15) continue;
    const km = distanceKm(lat, lon, p[1], p[2]);
    if (km < bestKm) { bestKm = km; best = p; }
  }
  if (!best) return null;
  const dir = compass(bearingDeg(best[1], best[2], lat, lon));
  const where = bestKm < 10 ? "поруч із містом" : `${formatNumber(Math.round(bestKm))} км на ${dir} від міста`;
  return { name: best[0], country: countries[best[4]] || "", km: bestKm, where };
}

// Шар підписів: лише міста на екрані, більші першими, без накладань.
const PlaceLabels = L.LayerGroup.extend({
  initialize(options) { L.LayerGroup.prototype.initialize.call(this, [], options); },
  onAdd(m) {
    L.LayerGroup.prototype.onAdd.call(this, m);
    if (!m.getPane("labels")) {
      const pane = m.createPane("labels");
      pane.style.zIndex = 350; // над плитками, під пожежами
      pane.style.pointerEvents = "none";
    }
    m.on("moveend", this._draw, this);
    loadPlaces().then((d) => { this._places = d.places; if (this._map === m) this._draw(); });
    loadBorders().then((lines) => {
      if (this._map !== m || this._borders || !lines.length) return;
      this._borders = L.polyline(lines, {
        pane: "labels", renderer: L.canvas({ pane: "labels", padding: 0.3 }), interactive: false,
        color: FS.color(this.options.dark ? "text" : "on-ink"), weight: 1, opacity: 0.55,
      });
      this.addLayer(this._borders);
    });
  },
  onRemove(m) {
    m.off("moveend", this._draw, this);
    L.LayerGroup.prototype.onRemove.call(this, m);
  },
  _draw() {
    const m = this._map;
    if (!m || !this._places) return;
    if (this._names) this.removeLayer(this._names);
    this._names = L.layerGroup();
    const zoom = m.getZoom(), bounds = m.getBounds(), taken = [], pins = [];
    m.eachLayer((l) => { if (l.options?.icon?.options.className === "place-pin") pins.push(m.latLngToContainerPoint(l.getLatLng())); });
    for (const [name, lat, lon, minZoom] of this._places) {
      if (minZoom > zoom + 0.5) break; // список відсортовано за зумом
      if (!bounds.contains([lat, lon])) continue;
      const pt = m.latLngToContainerPoint([lat, lon]);
      // Мітка місця не має закривати першу літеру назви.
      const pinned = pins.some((p) => p.distanceTo(pt) < 14);
      const box = [pt.x - 6, pt.y - 10, pt.x + 14 + name.length * 7.5, pt.y + 10];
      if (taken.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      taken.push(box);
      L.marker([lat, lon], {
        pane: "labels", interactive: false, keyboard: false,
        icon: L.divIcon({ className: `place-label${this.options.dark ? " is-dark" : ""}${pinned ? " is-pinned" : ""}`, html: `<span>${escapeHtml(name)}</span>`, iconSize: [0, 0] }),
      }).addTo(this._names);
      if (taken.length >= 60) break;
    }
    this.addLayer(this._names);
  },
});
