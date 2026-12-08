// Пожежі NASA FIRMS: шар на карті (FireLayer з ../fires.js), легенда і панель «Активні пожежі».
// Легенду з fires.js (файл Богдана) тут перемальовуємо в мові «Бачити тепло», дані й логіка ті самі.

// ---------- легенда ----------
// Число пожеж — головне (велике, докручується); під ним шкала: здалеку «мало — багато»,
// зблизька чотири класи потужності точками, як на карті. Окремий рядок — вітер, коли він увімкнений.
FireLegend.include({
  onAdd() {
    const div = L.DomUtil.create("div", "fire-legend");
    div.innerHTML = `
      <div class="fl-head" aria-live="polite">
        <span class="fl-count display-num" data-value="0">—</span>
        <span class="fl-caption">Пожежі: завантаження…</span>
      </div>
      <div class="loading-line fl-loading"></div>
      <div class="fl-error error" hidden></div>
      <div class="fl-body">
        <div class="fire-legend-heat">
          <div class="heat-bar"></div>
          <div class="heat-labels"><span>поодинокі</span><span>дуже густо</span></div>
        </div>
        <div class="fire-legend-points">
          ${FRP_CLASSES.map((c, i) => `<div class="fire-legend-row"><span class="fire-dot" data-class="${i + 1}"></span>${escapeHtml(c.label)}</div>`).join("")}
        </div>
        <div class="fl-wind" hidden>${FS.icon("wind", "icon-sm")}<span></span></div>
      </div>
      <div class="fire-legend-source">NASA FIRMS<span class="fl-updated"></span></div>`;
    L.DomEvent.disableClickPropagation(div);
    this._div = div;
    this._count = div.querySelector(".fl-count");
    this._caption = div.querySelector(".fl-caption");
    this._loading = div.querySelector(".fl-loading");
    this._error = div.querySelector(".fl-error");
    this._updated = div.querySelector(".fl-updated");
    this._heatPart = div.querySelector(".fire-legend-heat");
    this._pointsPart = div.querySelector(".fire-legend-points");
    this._wind = div.querySelector(".fl-wind");
    return div;
  },

  setMode(mode) {
    if (!this._heatPart) return;
    const changed = this._mode && this._mode !== mode;
    this._mode = mode;
    this._heatPart.hidden = mode !== "heat";
    this._pointsPart.hidden = mode === "heat";
    if (changed) FS.motion.scanIn(mode === "heat" ? this._heatPart : this._pointsPart, { duration: FS.motion.ms("--d-base") });
  },

  setLoading() {
    if (!this._div) return;
    this._loading.hidden = false;
    this._error.hidden = true;
    if (this._count.textContent === "—") this._caption.textContent = "Пожежі: завантаження…";
  },

  setData({ count, days, updated, stale }) {
    if (!this._div) return;
    this._loading.hidden = true;
    this._error.hidden = true;
    FS.motion.countTo(this._count, count, { duration: 700 });
    this._caption.textContent = `${firesWord(count)} за ${periodName(days)}`;
    this._updated.textContent = ` · ${stale ? "NASA недоступна, дані з" : "оновлено о"} ${updated}`;
  },

  setStatus(text, isError = false) {
    if (!this._div) return;
    if (!isError) { this._caption.textContent = text; return; }
    this._loading.hidden = true;
    this._error.hidden = false;
    this._error.textContent = text;
  },

  setWind(text) {
    if (!this._wind) return;
    this._wind.hidden = !text;
    this._wind.querySelector("span").textContent = text || "";
  },
});

const fireLayer = new FireLayer().addTo(map);
const fireLegend = new FireLegend().addTo(map);
layersControl.addOverlay(fireLayer, "Пожежі (NASA FIRMS)");
fireLegend.setMode(fireLayer.getMode());
fireLayer.on("modechange", (event) => fireLegend.setMode(event.mode));
let firesInfo = null; // last /api/fires response without the rows
const fireSettings = { days: 1, includeLow: false };
let firesRequestId = 0; // ignore answers to outdated requests (user clicked another period meanwhile)

const firesEl = {
  panel: document.getElementById("fires-panel"),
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

// Рахуємо точки супутника, а не пожежі: одна пожежа може мати багато точок.
function firesWord(n) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "точка вогню";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "точки вогню";
  return "точок вогню";
}

// Рядки класів потужності будуємо один раз; далі змінюємо лише масштаб смужки і число.
firesEl.classes.innerHTML = FRP_CLASSES.map((c, i) => `
  <div class="class-bar" title="${escapeHtml(c.label)}">
    <span class="fire-dot" data-class="${i + 1}"></span>
    <span class="class-name">${escapeHtml(c.label.split(" · ")[0])}</span>
    <div class="track"><div class="fill" data-class="${i + 1}"></div></div>
    <span class="num" data-value="0">0</span>
  </div>`).join("");
firesEl.total.dataset.value = 0;
firesEl.view.dataset.value = 0;
firesEl.panel.classList.add("is-loading");

async function loadFires() {
  const requestId = ++firesRequestId;
  const { days, includeLow } = fireSettings;
  fireLegend.setLoading();
  firesEl.panel.classList.add("is-loading");
  firesEl.meta.textContent = "Завантаження даних NASA…";
  firesEl.period.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    const data = await getJson(`/api/fires?days=${days}&include_low=${includeLow}`);
    if (requestId !== firesRequestId) return;
    fireLayer.setData(data);
    firesInfo = { ...data, fires: undefined };

    const updated = new Date(data.fetched_at * 1000).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
    const staleNote = data.stale ? " · NASA недоступна, показано збережені дані" : "";
    fireLegend.setData({ count: data.count, days, updated, stale: data.stale });
    FS.motion.countTo(firesEl.total, data.count, { duration: 700 });
    firesEl.meta.textContent = `Супутник ${data.source_name} · дані NASA оновлено о ${updated}${staleNote}`;
    firesEl.panel.classList.remove("is-loading", "is-error");
    updateFireStats();
    fireLayer.fire("load");
  } catch (err) {
    if (requestId !== firesRequestId) return;
    fireLegend.setStatus(`Не вдалося завантажити пожежі: ${err.message}`, true);
    firesEl.panel.classList.remove("is-loading");
    firesEl.panel.classList.add("is-error");
    firesEl.meta.innerHTML = `<span class="error">Не вдалося завантажити пожежі: ${escapeHtml(err.message)}</span> <button type="button" class="link-btn" id="fires-retry">Спробувати ще</button>`;
    document.getElementById("fires-retry").onclick = loadFires;
  } finally {
    if (requestId === firesRequestId) {
      firesEl.period.querySelectorAll("button").forEach((b) => { b.disabled = false; });
    }
  }
}

// Numbers for the visible part of the map: total, by power class, the strongest fire.
function updateFireStats() {
  const stats = fireLayer.statsInView();
  FS.motion.countTo(firesEl.view, stats.count);

  const maxInClass = Math.max(1, ...stats.byClass);
  firesEl.classes.querySelectorAll(".class-bar").forEach((row, i) => {
    row.querySelector(".fill").style.transform = `scaleX(${stats.byClass[i] / maxInClass})`;
    FS.motion.countTo(row.querySelector(".num"), stats.byClass[i]);
    row.classList.toggle("is-empty", !stats.byClass[i]);
  });

  fireLayer._strongestInView = stats.strongest;
  fireLayer.fire("strongest", { index: stats.strongest });
  if (stats.strongest >= 0) {
    const fire = fireLayer.getFire(stats.strongest);
    firesEl.strongest.hidden = false;
    firesEl.strongest.innerHTML = `
      <span class="fire-dot" data-class="${frpClass(fire.frp) + 1}"></span>
      <span class="strongest-text"><span class="muted">Найсильніша на екрані</span><b>${fire.frp.toFixed(0)} МВт</b></span>
      ${FS.icon("arrow-right")}`;
    firesEl.strongest.onclick = () => flyToStrongest(fire);
  } else {
    firesEl.strongest.hidden = true;
  }
}
map.on("moveend", updateFireStats);

function flyToStrongest(fire) {
  const reduced = FS.motion.reduced;
  map.flyTo([fire.lat, fire.lon], Math.max(map.getZoom(), 9), { duration: reduced ? 0 : 1.2, animate: !reduced });
  map.once("moveend", () => showPoint(fire.lat, fire.lon, fire));
}

// Period buttons
firesEl.period.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-days]");
  if (!button || button.classList.contains("active")) return;
  firesEl.period.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", b === button);
    b.setAttribute("aria-pressed", String(b === button));
  });
  fireSettings.days = Number(button.dataset.days);
  loadFires();
});
firesEl.period.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.classList.contains("active"))));

// Low-confidence filter
firesEl.low.addEventListener("change", () => {
  fireSettings.includeLow = firesEl.low.checked;
  loadFires();
});

// Show / hide the layer. The checkbox, the dock and the legend stay in sync.
firesEl.visible.addEventListener("change", () => {
  if (firesEl.visible.checked) map.addLayer(fireLayer);
  else map.removeLayer(fireLayer);
});
map.on("layeradd layerremove", (event) => {
  if (event.layer !== fireLayer) return;
  const shown = map.hasLayer(fireLayer);
  firesEl.visible.checked = shown;
  fireLegend.getContainer().classList.toggle("is-off", !shown);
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
