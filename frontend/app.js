// FireSight frontend — day 1: world map, place search, weather on click.

const API = ""; // same origin as the backend

// ---------- map ----------
const WORLD_BOUNDS = L.latLngBounds([[-85, -180], [85, 180]]);

const map = L.map("map", {
  preferCanvas: true,        // needed on day 2 for tens of thousands of fire points
  worldCopyJump: false,
  maxBounds: WORLD_BOUNDS,   // no endless horizontal scrolling / duplicated world
  maxBoundsViscosity: 1.0,
  minZoom: 2,
  maxZoom: 18,
  zoomControl: true,
}).setView([20, 0], 2);

const baseLayers = {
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
  "Супутник": L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    noWrap: true,
    attribution: "Tiles &copy; Esri",
  }),
  "Звичайна": L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    noWrap: true,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }),
};
baseLayers["Темна"].addTo(map);
const layersControl = L.control.layers(baseLayers, null, { position: "topright" }).addTo(map);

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

// ---------- helpers ----------
function fmt(value, unit, digits = 0) {
  if (value === null || value === undefined) return "—";
  return `${Number(value).toFixed(digits)}${unit}`;
}

function compass(deg) {
  const names = ["Пн", "ПнСх", "Сх", "ПдСх", "Пд", "ПдЗх", "Зх", "ПнЗх"];
  return names[Math.round(deg / 45) % 8];
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

async function getJson(path) {
  const response = await fetch(API + path);
  if (!response.ok) {
    let detail = response.statusText;
    try { detail = (await response.json()).detail || detail; } catch { /* not json */ }
    throw new Error(detail);
  }
  return response.json();
}

// ---------- server status ----------
const statusEl = document.getElementById("status");
getJson("/api/health")
  .then((data) => {
    statusEl.classList.add("ok");
    statusEl.title = data.firms_key_configured
      ? "Сервер працює, ключ NASA FIRMS налаштовано"
      : "Сервер працює, але ключ NASA FIRMS не задано";
    if (!data.firms_key_configured) statusEl.classList.replace("ok", "bad");
  })
  .catch(() => {
    statusEl.classList.add("bad");
    statusEl.title = "Сервер недоступний";
  });

// ---------- active fires (NASA FIRMS) ----------
const fireLayer = new FireLayer().addTo(map);
const fireLegend = new FireLegend().addTo(map);
layersControl.addOverlay(fireLayer, "🔥 Пожежі (NASA FIRMS)");
fireLegend.setMode(fireLayer.getMode());
fireLayer.on("modechange", (event) => fireLegend.setMode(event.mode));
let firesInfo = null; // last /api/fires response without the rows
const fireSettings = { days: 1, includeLow: false };
let firesRequestId = 0; // ignore answers to outdated requests (user clicked another period meanwhile)

const firesEl = {
  period: document.getElementById("fires-period"),
  total: document.getElementById("fires-total"),
  view: document.getElementById("fires-view"),
  classes: document.getElementById("fires-classes"),
  strongest: document.getElementById("fires-strongest"),
  visible: document.getElementById("fires-visible"),
  low: document.getElementById("fires-low"),
  meta: document.getElementById("fires-meta"),
};

function periodName(days) {
  return days === 1 ? "24 год" : `${days} дні`;
}

// Ukrainian plural: 1 пожежа, 2 пожежі, 5 пожеж, 21 пожежа, 144 444 пожежі
function firesWord(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "пожежа";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "пожежі";
  return "пожеж";
}

async function loadFires() {
  const requestId = ++firesRequestId;
  const { days, includeLow } = fireSettings;
  fireLegend.setStatus("Пожежі: завантаження…");
  firesEl.meta.textContent = "Завантаження…";
  firesEl.period.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    const data = await getJson(`/api/fires?days=${days}&include_low=${includeLow}`);
    if (requestId !== firesRequestId) return;
    fireLayer.setData(data);
    firesInfo = { ...data, fires: undefined };

    const updated = new Date(data.fetched_at * 1000).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
    const staleNote = data.stale ? " · NASA недоступна, показано збережені дані" : "";
    fireLegend.setStatus(
      `<b>${data.count.toLocaleString("uk-UA")}</b> ${firesWord(data.count)} за ${periodName(days)}<br>` +
      `<span class="muted">оновлено о ${updated}${staleNote}</span>`,
    );
    firesEl.total.textContent = data.count.toLocaleString("uk-UA");
    firesEl.meta.textContent = `Супутник ${data.source_name} · дані NASA оновлено о ${updated}${staleNote}`;
    updateFireStats();
  } catch (err) {
    if (requestId !== firesRequestId) return;
    fireLegend.setStatus(`Не вдалося завантажити пожежі: ${escapeHtml(err.message)}`, true);
    firesEl.meta.textContent = `Помилка: ${err.message}`;
  } finally {
    if (requestId === firesRequestId) {
      firesEl.period.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    }
  }
}

// Numbers for the visible part of the map: total, by power class, the strongest fire.
function updateFireStats() {
  const stats = fireLayer.statsInView();
  firesEl.view.textContent = stats.count.toLocaleString("uk-UA");

  const maxInClass = Math.max(1, ...stats.byClass);
  firesEl.classes.innerHTML = FRP_CLASSES.map((c, i) => `
    <div class="class-bar" title="${c.label}">
      <span class="dot" style="background:${c.color}"></span>
      <div class="track"><div class="fill" style="width:${(stats.byClass[i] / maxInClass) * 100}%;background:${c.color}"></div></div>
      <span class="num">${stats.byClass[i].toLocaleString("uk-UA")}</span>
    </div>`).join("");

  if (stats.strongest >= 0) {
    const fire = fireLayer.getFire(stats.strongest);
    firesEl.strongest.hidden = false;
    firesEl.strongest.innerHTML = `🔥 Найсильніша на екрані: <b>${fire.frp.toFixed(0)} МВт</b> — показати →`;
    firesEl.strongest.onclick = () => {
      map.flyTo([fire.lat, fire.lon], Math.max(map.getZoom(), 9), { duration: 1.2 });
      map.once("moveend", () => showPoint(fire.lat, fire.lon, fire));
    };
  } else {
    firesEl.strongest.hidden = true;
  }
}
map.on("moveend", updateFireStats);

// Period buttons
firesEl.period.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-days]");
  if (!button || button.classList.contains("active")) return;
  firesEl.period.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === button));
  fireSettings.days = Number(button.dataset.days);
  loadFires();
});

// Low-confidence filter
firesEl.low.addEventListener("change", () => {
  fireSettings.includeLow = firesEl.low.checked;
  loadFires();
});

// Show / hide the layer. The checkbox, the layers menu and the legend stay in sync.
firesEl.visible.addEventListener("change", () => {
  if (firesEl.visible.checked) map.addLayer(fireLayer);
  else map.removeLayer(fireLayer);
});
map.on("layeradd layerremove", (event) => {
  if (event.layer !== fireLayer) return;
  const shown = map.hasLayer(fireLayer);
  firesEl.visible.checked = shown;
  fireLegend.getContainer().hidden = !shown;
});

loadFires();

// Pointer cursor when hovering a fire (checked at most once per animation frame).
let hoverFrame = null;
map.on("mousemove", (event) => {
  if (hoverFrame || !map.hasLayer(fireLayer)) return;
  hoverFrame = requestAnimationFrame(() => {
    hoverFrame = null;
    map.getContainer().style.cursor = fireLayer.fireAt(event.containerPoint) >= 0 ? "pointer" : "";
  });
});

// ---------- click → weather ----------
const pointPanel = document.getElementById("point-panel");
let pointMarker = null;

function renderWeather(w) {
  // Meteorological wind direction = where the wind comes FROM; the arrow shows where it blows TO.
  const arrowRotation = (w.wind_direction ?? 0) + 180;
  pointPanel.innerHTML = `
    <h2>Погода в точці</h2>
    <div class="coords">${w.lat.toFixed(3)}°, ${w.lon.toFixed(3)}° · ${escapeHtml(w.timezone || "")} · ${escapeHtml((w.time || "").replace("T", " "))}</div>
    <div class="temp-big">${fmt(w.temperature, "°C", 1)}</div>
    <div class="temp-feels">відчувається як ${fmt(w.feels_like, "°C", 1)}</div>
    <div class="grid">
      <div class="cell"><div class="label">Вологість</div><div class="value">${fmt(w.humidity, "%")}</div></div>
      <div class="cell"><div class="label">Опади</div><div class="value">${fmt(w.precipitation, " мм", 1)}</div></div>
      <div class="cell"><div class="label">Вітер</div><div class="value">
        <span class="wind-arrow" style="transform: rotate(${arrowRotation}deg)">↑</span>
        ${fmt(w.wind_speed, " км/год")}
      </div></div>
      <div class="cell"><div class="label">Звідки дме</div><div class="value">${w.wind_direction == null ? "—" : compass(w.wind_direction)}</div></div>
      <div class="cell"><div class="label">Пориви</div><div class="value">${fmt(w.wind_gusts, " км/год")}</div></div>
    </div>`;
}

map.on("click", (event) => {
  const { lat, lng } = event.latlng.wrap();
  // Clicked on a fire? Show its details and the weather exactly at the fire
  // (wind matters most there: it decides where the fire spreads).
  const fireIndex = map.hasLayer(fireLayer) ? fireLayer.fireAt(event.containerPoint) : -1;
  if (fireIndex >= 0) {
    const fire = fireLayer.getFire(fireIndex);
    showPoint(fire.lat, fire.lon, fire);
  } else {
    showPoint(lat, lng);
  }
});

// Marks a point, shows its weather in the sidebar and, for a fire, a popup with its details.
async function showPoint(lat, lng, fire = null) {
  if (fire) {
    L.popup({ offset: [0, -6], className: "dark-popup" })
      .setLatLng([lat, lng])
      .setContent(firePopupHtml(fire, firesInfo?.source_name ?? "NASA FIRMS"))
      .openOn(map);
  }

  if (pointMarker) pointMarker.setLatLng([lat, lng]);
  else pointMarker = L.circleMarker([lat, lng], {
    pane: "selection",
    radius: 8, color: "#ffffff", weight: 2, fillColor: "#ff6a2b", fillOpacity: 0.35,
  }).addTo(map);

  pointPanel.innerHTML = `<h2>Погода в точці</h2><p class="muted">Завантаження…</p>`;
  try {
    const weather = await getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`);
    renderWeather(weather);
  } catch (err) {
    pointPanel.innerHTML = `<h2>Погода в точці</h2><p class="error">Не вдалося отримати погоду: ${escapeHtml(err.message)}</p>`;
  }
}

// ---------- search ----------
const searchForm = document.getElementById("search-form");
const searchInput = document.getElementById("search-input");
const searchResults = document.getElementById("search-results");

function hideResults() { searchResults.hidden = true; searchResults.innerHTML = ""; }

function flyToPlace(place) {
  hideResults();
  searchInput.value = place.name.split(",")[0];
  if (place.bbox && place.bbox.length === 4) {
    const [south, north, west, east] = place.bbox;
    map.flyToBounds([[south, west], [north, east]], { maxZoom: 10, duration: 1.2 });
  } else {
    map.flyTo([place.lat, place.lon], 9, { duration: 1.2 });
  }
}

searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = searchInput.value.trim();
  if (query.length < 2) return;

  searchResults.hidden = false;
  searchResults.innerHTML = `<li class="empty">Пошук…</li>`;
  try {
    const places = await getJson(`/api/search?q=${encodeURIComponent(query)}`);
    if (places.length === 0) {
      searchResults.innerHTML = `<li class="empty">Нічого не знайдено</li>`;
      return;
    }
    if (places.length === 1) { flyToPlace(places[0]); return; }
    searchResults.innerHTML = "";
    places.forEach((place) => {
      const li = document.createElement("li");
      li.textContent = place.name;
      li.addEventListener("click", () => flyToPlace(place));
      searchResults.appendChild(li);
    });
  } catch (err) {
    searchResults.innerHTML = `<li class="empty">Помилка пошуку: ${escapeHtml(err.message)}</li>`;
  }
});

document.addEventListener("click", (event) => {
  if (!searchForm.contains(event.target)) hideResults();
});
searchInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideResults();
});
