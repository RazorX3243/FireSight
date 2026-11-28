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
L.control.layers(baseLayers, null, { position: "topright" }).addTo(map);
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

map.on("click", async (event) => {
  const { lat, lng } = event.latlng.wrap();

  if (pointMarker) pointMarker.setLatLng([lat, lng]);
  else pointMarker = L.circleMarker([lat, lng], {
    radius: 8, color: "#ff6a2b", weight: 3, fillColor: "#ff6a2b", fillOpacity: 0.35,
  }).addTo(map);

  pointPanel.innerHTML = `<h2>Погода в точці</h2><p class="muted">Завантаження…</p>`;
  try {
    const weather = await getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`);
    renderWeather(weather);
  } catch (err) {
    pointPanel.innerHTML = `<h2>Погода в точці</h2><p class="error">Не вдалося отримати погоду: ${escapeHtml(err.message)}</p>`;
  }
});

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
