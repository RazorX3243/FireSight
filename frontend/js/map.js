// Карта світу: підкладки, масштаб, мінімальний зум. Створює глобальну змінну `map`.
// Типова підкладка — «Супутник» (ідея «Бачити тепло»: дивимось на Землю як супутник).
// Перемикач підкладок і шарів — js/layers.js.

const WORLD_BOUNDS = L.latLngBounds([[-85, -180], [85, 180]]);

const map = L.map("map", {
  preferCanvas: true,        // needed on day 2 for tens of thousands of fire points
  worldCopyJump: false,
  maxBounds: WORLD_BOUNDS,   // no endless horizontal scrolling / duplicated world
  maxBoundsViscosity: 1.0,
  minZoom: 2,
  maxZoom: 18,
  zoomControl: false,        // свої кнопки +/− у js/layers.js
  zoomSnap: 0,               // дробовий зум: плавні переходи замість стрибків цілими рівнями
  zoomDelta: 0.5,            // кнопки +/−, подвійний клік і клавіатура — пів рівня за раз
  scrollWheelZoom: false,    // коліщатко обробляє SmoothWheelZoom (js/smooth-zoom.js)
}).setView([20, 0], 2);

map.addHandler("smoothWheelZoom", SmoothWheelZoom);
map.smoothWheelZoom.enable();

const baseLayers = {
  "Супутник": L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    noWrap: true,
    attribution: "Tiles &copy; Esri",
  }),
  "Темна": L.layerGroup([
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
      noWrap: true,
      maxNativeZoom: 16,
      attribution: "Tiles &copy; Esri",
    }),
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
      noWrap: true,
      maxNativeZoom: 16,
    }),
  ]),
  "Звичайна": L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    noWrap: true,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }),
};
// Як читається підкладка: світла чи темна (для світіння пожеж і кольору вітру).
const BASE_TONE = { "Супутник": "dark", "Темна": "dark", "Звичайна": "light" };
const BASE_KEY = "fs-base";
let currentBase = null;
function setBaseLayer(name) {
  if (!baseLayers[name] || name === currentBase) return;
  if (currentBase) map.removeLayer(baseLayers[currentBase]);
  currentBase = name;
  baseLayers[name].addTo(map);
  baseLayers[name].bringToBack?.();
  document.body.dataset.base = BASE_TONE[name];
  try { sessionStorage.setItem(BASE_KEY, name); } catch {}
  map.fire("basechange", { name, tone: BASE_TONE[name] });
}
let savedBase = null;
try { savedBase = sessionStorage.getItem(BASE_KEY); } catch {}
setBaseLayer(baseLayers[savedBase] ? savedBase : "Супутник");

// Сумісність зі старим кодом, що чекає Leaflet-перемикач шарів (layersControl.addOverlay).
const layersControl = { addOverlay() { return this; }, addBaseLayer() { return this; } };

// The clicked-point marker sits above the fires layer.
map.createPane("selection").style.zIndex = 460;
L.control.scale({ imperial: false }).addTo(map);

// The smallest zoom at which the world still fills the whole map area (no empty gaps).
function fitMinZoom() {
  const size = map.getSize();
  const needed = Math.ceil(Math.log2(Math.max(size.x, size.y) / 256));
  const minZoom = Math.max(2, needed);
  map.setMinZoom(minZoom);
  if (map.getZoom() < minZoom) map.setZoom(minZoom);
}
fitMinZoom();
map.on("resize", fitMinZoom);
