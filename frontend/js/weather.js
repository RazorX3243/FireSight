// Клік по карті → маркер і погода в точці у бічній панелі.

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
