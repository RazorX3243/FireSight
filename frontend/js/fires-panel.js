// Пожежі NASA FIRMS: шар на карті (FireLayer з ../fires.js), легенда і панель «Активні пожежі».
// Перенесено з app.js без змін поведінки.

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
