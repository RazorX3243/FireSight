// Клік по карті або по пожежі → приціл у точці, погода в бічній панелі і, для пожежі, вікно з деталями.
// Рух (DESIGN.md §6, момент 3): у точці спалахує кільце, приціл «стискається» на ній,
// а панель погоди розгортається з боку точки (FS.motion.growFrom). На телефоні шторка піднімається.

const pointPanel = document.getElementById("point-panel");
let pointMarker = null;
let pointFlash = null;
let weatherRequestId = 0;

// Інші модулі (панель ризику, симуляція) дізнаються про вибрану точку через onPointSelected:
//   onPointSelected(({ lat, lon, fire, popup }) => { ... });
// fire — дані пожежі, якщо клікнули по ній (інакше null); popup — її вікно на карті.
const pointListeners = [];
function onPointSelected(listener) { pointListeners.push(listener); }

// Кутики прицілу (як рамка кадру супутника) і точка в центрі.
const PICK_ICON = L.divIcon({
  className: "pick-mark",
  iconSize: [44, 44],
  iconAnchor: [22, 22],
  html: `<svg viewBox="0 0 44 44" aria-hidden="true">
    <path class="pick-corners" d="M4 14V4h10M30 4h10v10M40 30v10H30M14 40H4V30"/>
    <circle class="pick-dot" cx="22" cy="22" r="3.5"/></svg>`,
});
const FLASH_ICON = L.divIcon({ className: "pick-flash", iconSize: [12, 12], iconAnchor: [6, 6], html: "" });

// Компас вітру: стрілка показує, КУДИ дме (метеорологічний напрямок — звідки).
function windDial(direction) {
  const to = direction == null ? null : (direction + 180) % 360;
  return `<div class="wind-dial" aria-hidden="true">
    <svg viewBox="0 0 64 64">
      <circle class="wd-ring" cx="32" cy="32" r="27"/>
      ${[0, 90, 180, 270].map((a) => `<path class="wd-tick" d="M32 3v6" transform="rotate(${a} 32 32)"/>`).join("")}
      <text class="wd-n" x="32" y="-3" text-anchor="middle">Пн</text>
      ${to == null ? "" : `<g class="wd-arrow" style="--to:${to}deg"><path d="M32 46V20m-6 7 6-7 6 7"/></g>`}
    </svg></div>`;
}

function renderWeather(w) {
  const time = (w.time || "").replace("T", " ");
  pointPanel.innerHTML = `
    <h2>Погода в точці</h2>
    <div class="coords">${w.lat.toFixed(3)}°, ${w.lon.toFixed(3)}°${w.timezone ? ` · ${escapeHtml(w.timezone)}` : ""}${time ? ` · ${escapeHtml(time)}` : ""}</div>
    <div class="wx">
      <div class="wx-temp">
        <div class="temp-big" data-value="0">${fmt(w.temperature, "°C", 1)}</div>
        <div class="temp-feels">відчувається як ${fmt(w.feels_like, "°C", 1)}</div>
      </div>
      <div class="wx-wind">
        ${windDial(w.wind_direction)}
        <div>
          <div class="wx-wind-speed"><b>${fmt(w.wind_speed, "")}</b> км/год</div>
          <div class="muted">${w.wind_direction == null ? "напрямок невідомий" : `дме ${compassFrom(w.wind_direction)}`}</div>
        </div>
      </div>
    </div>
    <div class="grid">
      <div class="cell"><div class="label">Вологість</div><div class="value">${fmt(w.humidity, "%")}</div></div>
      <div class="cell"><div class="label">Опади</div><div class="value">${fmt(w.precipitation, " мм", 1)}</div></div>
      <div class="cell"><div class="label">Пориви</div><div class="value">${fmt(w.wind_gusts, " км/год")}</div></div>
    </div>
    <p class="source-note">Open-Meteo · поточна погода</p>`;
  // Температура докручується до значення (лише якщо число відоме).
  const t = pointPanel.querySelector(".temp-big");
  if (w.temperature != null) FS.motion.countTo(t, w.temperature, { duration: 500, format: (v) => `${v.toFixed(1)}°C` });
}

// «дме з південного заходу»
function compassFrom(deg) {
  const names = ["півночі", "північного сходу", "сходу", "південного сходу", "півдня", "південного заходу", "заходу", "північного заходу"];
  return `з ${names[Math.round(((deg % 360) + 360) % 360 / 45) % 8]}`;
}

function weatherSkeleton() {
  pointPanel.innerHTML = `
    <h2>Погода в точці</h2>
    <div class="coords skeleton" style="width: 62%">&nbsp;</div>
    <div class="wx">
      <div class="wx-temp"><div class="skeleton" style="width: 128px; height: 48px"></div><div class="skeleton" style="width: 110px; margin-top: 8px">&nbsp;</div></div>
      <div class="wx-wind"><div class="skeleton" style="width: 56px; height: 56px; border-radius: 50%"></div></div>
    </div>
    <div class="grid">${"<div class=\"cell\"><div class=\"skeleton\" style=\"width: 80%\">&nbsp;</div></div>".repeat(3)}</div>`;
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

// Кільце, що спалахує в точці кліку й розходиться (≈ 600 мс, не заважає наступному кліку).
function flashAt(latlng) {
  if (FS.motion.reduced) return;
  if (pointFlash) map.removeLayer(pointFlash);
  pointFlash = L.marker(latlng, { icon: FLASH_ICON, pane: "selection", interactive: false, keyboard: false }).addTo(map);
  const el = pointFlash.getElement();
  const flash = pointFlash;
  el.firstChild?.remove();
  const ring = document.createElement("span");
  el.appendChild(ring);
  ring.animate(
    [{ transform: "scale(1)", opacity: 0.9 }, { transform: "scale(7)", opacity: 0 }],
    { duration: 640, easing: FS.motion.ease("--ease-out") },
  ).finished.catch(() => {}).finally(() => { if (pointFlash === flash) { map.removeLayer(flash); pointFlash = null; } });
}

// Біля верху карти вікно сховалося б під кнопками шарів, а карту далі не зсунути: відкриваємо його під точкою.
function popupPlacement(latlng, height) {
  const y = map.latLngToContainerPoint(latlng).y;
  const canPan = Math.max(0, -map.latLngToContainerPoint([WORLD_BOUNDS.getNorth(), latlng.lng]).y);
  const below = y + canPan < height + 130;
  return { className: below ? " is-below" : "", autoPan: !below };
}

// Marks a point, shows its weather in the sidebar and, for a fire, a popup with its details.
async function showPoint(lat, lng, fire = null) {
  const latlng = L.latLng(lat, lng);
  document.body.classList.add("has-point");
  let popup = null;
  if (fire) {
    const place = popupPlacement(latlng, 300);
    popup = L.popup({ offset: [0, -10], autoPan: place.autoPan, className: `dark-popup fire-popup-wrap${place.className}`, autoPanPaddingTopLeft: [48, 150], autoPanPaddingBottomRight: [48, 48] })
      .setLatLng(latlng)
      .setContent(firePopupHtml(fire, firesInfo?.source_name ?? "NASA FIRMS"))
      .openOn(map);
  }
  for (const listener of pointListeners) listener({ lat, lon: lng, fire, popup });

  if (pointMarker) pointMarker.setLatLng(latlng);
  else pointMarker = L.marker(latlng, { icon: PICK_ICON, pane: "selection", interactive: false, keyboard: false }).addTo(map);
  const markEl = pointMarker.getElement();
  if (markEl && !FS.motion.reduced) {
    markEl.querySelector("svg")?.animate(
      [{ transform: "scale(1.7)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }],
      { duration: FS.motion.ms("--d-panel"), easing: FS.motion.ease("--ease-out") },
    );
  }
  flashAt(latlng);

  // Панель розгортається з боку точки; на телефоні — шторка піднімається до половини.
  const cp = map.latLngToContainerPoint(latlng);
  const box = map.getContainer().getBoundingClientRect();
  if (window.fsSheet?.active) window.fsSheet.reveal(pointPanel, latlng);
  else FS.motion.growFrom(pointPanel, box.left + cp.x, box.top + cp.y);

  const requestId = ++weatherRequestId;
  weatherSkeleton();
  try {
    const weather = await getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`);
    if (requestId !== weatherRequestId) return;
    renderWeather(weather);
    window.fsWind?.addSample(weather); // точне значення вітру в точці — і для шару вітру
  } catch (err) {
    if (requestId !== weatherRequestId) return;
    pointPanel.innerHTML = `<h2>Погода в точці</h2>
      <p class="error">Не вдалося отримати погоду: ${escapeHtml(err.message)}</p>
      <button type="button" class="btn-quiet" id="weather-retry">Спробувати ще</button>`;
    document.getElementById("weather-retry").onclick = () => showPoint(lat, lng, fire);
  }
}
