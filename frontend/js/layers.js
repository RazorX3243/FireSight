// Панель керування картою («пульт»): шари, підкладка, фільтри, зум.
//
// Шари — «Пожежі», «Ризик», «Історія», «Вітер». Кожен модуль шару реєструє себе одним викликом:
//   registerMapLayer("risk", riskLayer, { visible: false });
// де riskLayer — будь-який шар Leaflet. Поки шар не зареєстровано, його кнопка неактивна.
// Підкладка — «Супутник» (типова), «Темна», «Звичайна» (setBaseLayer з js/map.js).
// Інші контролі (кнопка «Фільтри») додаються в пульт через mapDock.add(element).

const MAP_LAYER_SLOTS = [
  { key: "fires", label: "Пожежі", icon: "flame", pendingTitle: "Шар пожеж NASA FIRMS ще не підключено" },
  { key: "risk", label: "Ризик", icon: "thermo", pendingTitle: "Шар ризику ще не підключено" },
  { key: "history", label: "Історія", icon: "calendar", pendingTitle: "Шар історичних пожеж ще не підключено" },
  { key: "wind", label: "Вітер", icon: "wind", pendingTitle: "Шар вітру ще не підключено" },
];

const mapLayers = {}; // key -> шар Leaflet
const layerButtons = {};

const MapDock = L.Control.extend({
  options: { position: "topright" },
  onAdd() {
    const box = L.DomUtil.create("div", "map-dock");
    box.innerHTML = `
      <div class="dock-layers" role="group" aria-label="Шари карти"></div>
      <div class="dock-row">
        <div class="dock-base">
          <button type="button" class="dock-btn dock-base-btn" aria-expanded="false" aria-haspopup="true">
            ${FS.icon("layers")}<span class="dock-base-name"></span>
          </button>
          <div class="dock-pop dock-base-pop" role="radiogroup" aria-label="Підкладка" hidden>
            ${Object.keys(baseLayers).map((name) => `
              <button type="button" role="radio" class="base-opt" data-base="${name}">
                <span class="base-thumb" data-thumb="${BASE_TONE[name] === "light" ? "light" : name === "Темна" ? "dark" : "sat"}" aria-hidden="true"></span>
                <span>${name}</span>
              </button>`).join("")}
          </div>
        </div>
      </div>`;
    const group = box.querySelector(".dock-layers");
    for (const slot of MAP_LAYER_SLOTS) {
      const button = L.DomUtil.create("button", "dock-chip", group);
      button.type = "button";
      button.dataset.layer = slot.key;
      button.innerHTML = `${FS.icon(slot.icon)}<span>${slot.label}</span>`;
      button.addEventListener("click", () => toggleMapLayer(slot.key));
      layerButtons[slot.key] = button;
      refreshLayerButton(slot.key);
    }

    const baseBtn = box.querySelector(".dock-base-btn");
    const basePop = box.querySelector(".dock-base-pop");
    const openBase = (open) => {
      basePop.hidden = !open;
      baseBtn.setAttribute("aria-expanded", String(open));
      if (open) FS.motion.scanIn(basePop, { duration: FS.motion.ms("--d-fast") });
    };
    baseBtn.addEventListener("click", () => openBase(basePop.hidden));
    basePop.addEventListener("click", (e) => {
      const opt = e.target.closest("[data-base]");
      if (!opt) return;
      setBaseLayer(opt.dataset.base);
      openBase(false);
      if (e.detail === 0) baseBtn.focus(); // з клавіатури фокус повертається на кнопку
    });
    document.addEventListener("click", (e) => { if (!box.contains(e.target)) openBase(false); });
    box.addEventListener("keydown", (e) => { if (e.key === "Escape" && !basePop.hidden) { openBase(false); baseBtn.focus(); } });

    const syncBase = () => {
      box.querySelector(".dock-base-name").textContent = currentBase;
      basePop.querySelectorAll("[data-base]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.base === currentBase)));
    };
    syncBase();
    map.on("basechange", syncBase);

    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    this._row = box.querySelector(".dock-row");
    return box;
  },
  // Додати кнопку/панель іншого модуля в рядок пульта (поруч із підкладкою).
  add(el) { this._row.appendChild(el); return this; },
});

function refreshLayerButton(key) {
  const button = layerButtons[key];
  if (!button) return;
  const slot = MAP_LAYER_SLOTS.find((s) => s.key === key);
  const layer = mapLayers[key];
  button.disabled = !layer;
  button.title = layer ? `Показати чи сховати шар «${slot.label}»` : slot.pendingTitle;
  button.setAttribute("aria-pressed", String(Boolean(layer && map.hasLayer(layer))));
  button.hidden = !layer && key === "wind";
}

function registerMapLayer(key, layer, { visible = false } = {}) {
  mapLayers[key] = layer;
  layer.on("add remove", () => refreshLayerButton(key));
  if (visible) layer.addTo(map);
  refreshLayerButton(key);
}

function toggleMapLayer(key) {
  const layer = mapLayers[key];
  if (!layer) return;
  if (map.hasLayer(layer)) map.removeLayer(layer);
  else layer.addTo(map);
}

// Зум: свої кнопки з іконками (лінія 1.5 px), як усе інше.
L.control.zoom({
  position: "topleft",
  zoomInText: FS.icon("plus"), zoomInTitle: "Наблизити",
  zoomOutText: FS.icon("minus"), zoomOutTitle: "Віддалити",
}).addTo(map);

const mapDock = new MapDock().addTo(map);

// Шар пожеж Богдана (fires.js / fires-panel.js) уже на карті; кнопка, галочка в панелі і пульт синхронні.
registerMapLayer("fires", fireLayer);

// Координати під курсором — як підпис до знімка супутника (лише миша, не телефон).
const CoordsReadout = L.Control.extend({
  options: { position: "bottomright" },
  onAdd() {
    const el = L.DomUtil.create("div", "coords-readout");
    el.setAttribute("aria-hidden", "true");
    let raf = 0;
    let last = null;
    map.on("mousemove", (e) => {
      last = e.latlng;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const { lat, lng } = last.wrap();
        el.textContent = `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? "пн. ш." : "пд. ш."}  ${Math.abs(lng).toFixed(3)}° ${lng >= 0 ? "сх. д." : "зх. д."}`;
      });
    });
    map.on("mouseout", () => { el.textContent = ""; });
    return el;
  },
});
if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) new CoordsReadout().addTo(map);

// Нові модулі гілки карти підключаються звідси (index.html — спільний файл основи):
// вітер (js/wind.js) і шторка на телефоні (js/sheet.js). Порядок не важливий: обидва чекають готову карту.
for (const src of ["js/wind.js", "js/sheet.js"]) {
  if (document.querySelector(`script[src="${src}"]`)) continue;
  const s = document.createElement("script");
  s.src = src;
  s.async = false;
  document.body.appendChild(s);
}
