// Перемикач шарів над картою: «Пожежі», «Ризик» і «Історія».
//
// Кожен модуль шару реєструє себе одним викликом, наприклад:
//   registerMapLayer("risk", riskLayer, { visible: false });
// де riskLayer — будь-який шар Leaflet (L.layerGroup, L.geoJSON, canvas-шар тощо).
// Поки шар не зареєстровано, його кнопка неактивна з підказкою «ще не підключено».

const MAP_LAYER_SLOTS = [
  { key: "fires", label: "Пожежі", icon: "🔥", pendingTitle: "Шар пожеж NASA FIRMS ще не підключено" },
  { key: "risk",  label: "Ризик",  icon: "🌡️", pendingTitle: "Шар ризику ще не підключено" },
  { key: "history", label: "Історія", icon: "🕰️", pendingTitle: "Шар історичних пожеж ще не підключено" },
];

const mapLayers = {}; // key -> шар Leaflet
const layerButtons = {};

const LayerToggleControl = L.Control.extend({
  options: { position: "topright" },
  onAdd() {
    const box = L.DomUtil.create("div", "layer-toggle leaflet-bar");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Шари карти");
    for (const slot of MAP_LAYER_SLOTS) {
      const button = L.DomUtil.create("button", "layer-toggle-btn", box);
      button.type = "button";
      button.innerHTML = `<span aria-hidden="true">${slot.icon}</span> ${slot.label}`;
      button.addEventListener("click", () => toggleMapLayer(slot.key));
      layerButtons[slot.key] = button;
      refreshLayerButton(slot.key);
    }
    L.DomEvent.disableClickPropagation(box); // клік по кнопці не має ставити точку на карті
    return box;
  },
});

function refreshLayerButton(key) {
  const button = layerButtons[key];
  if (!button) return;
  const slot = MAP_LAYER_SLOTS.find((s) => s.key === key);
  const layer = mapLayers[key];
  button.disabled = !layer;
  button.title = layer ? `Показати / сховати шар «${slot.label}»` : slot.pendingTitle;
  button.setAttribute("aria-pressed", String(Boolean(layer && map.hasLayer(layer))));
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

new LayerToggleControl().addTo(map);

// Шар пожеж Богдана (fires.js / fires-panel.js) уже на карті; кнопка, галочка в панелі і меню шарів синхронні.
registerMapLayer("fires", fireLayer);
