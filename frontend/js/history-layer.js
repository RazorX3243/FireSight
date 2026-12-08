// Шар «Історія» на карті: відомі великі пожежі минулого — маркер у центрі, контур (або коло тієї ж площі) згарища,
// картка з подробицями по кліку і легенда з фільтром за роками. Дані — з history-data.js (бекенд або демо-список).

const HISTORY_COLOR = FS.color("scar"); // колір згарища (DESIGN.md §2): темний, тож не плутається зі світлими точками вогню
const KYIV_AREA_KM2 = 839;       // для порівняння «скільки це Києвів»

const HISTORY_PERIODS = [
  { key: "all",    label: "Усі",       test: () => true },
  { key: "old",    label: "До 2000",   test: (year) => year < 2000 },
  { key: "2000s",  label: "2000–2019", test: (year) => year >= 2000 && year < 2020 },
  { key: "recent", label: "З 2020",    test: (year) => year >= 2020 },
];

map.createPane("historyPane");
map.getPane("historyPane").style.zIndex = 360;          // над шаром ризику (350), під симуляцією (380)
map.getPane("historyPane").style.pointerEvents = "none"; // кліки по згарищу проходять на карту

const AREA_STYLE = { pane: "historyPane", interactive: false, color: HISTORY_COLOR, weight: 1.5, dashArray: "4 4", fillColor: HISTORY_COLOR, fillOpacity: 0.12 };
const AREA_STYLE_ACTIVE = { weight: 3, dashArray: null, fillOpacity: 0.25 };

function historyYear(fire) { return Number(String(fire.start || "").slice(0, 4)) || null; }

// Радіус маркера, пікселі: більше згарище — більший кружок (логарифмічно, щоб 900 га і 600 000 га обидва було видно).
function historyMarkerRadius(areaHa) {
  const r = 4 + 2.2 * Math.log10(Math.max(1, areaHa / 100));
  return Math.min(14, Math.max(5, r));
}

function formatHistoryDate(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).split("-").map(Number);
  if (!m) return String(y);
  const genitive = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
  const nominative = ["січень", "лютий", "березень", "квітень", "травень", "червень", "липень", "серпень", "вересень", "жовтень", "листопад", "грудень"];
  return d ? `${d} ${genitive[m - 1]} ${y}` : `${nominative[m - 1]} ${y}`;
}

function formatNumber(n) { return Math.round(n).toLocaleString("uk-UA"); }

function kyivComparison(areaKm2) {
  const ratio = areaKm2 / KYIV_AREA_KM2;
  if (ratio >= 1.05) {
    const r = Math.round(ratio * 10) / 10;
    return `${r.toLocaleString("uk-UA")} ${Number.isInteger(r) ? pluralUk(r, ["площа", "площі", "площ"]) : "площі"} Києва`;
  }
  if (ratio >= 0.95) return "як уся площа Києва";
  const pct = ratio * 100;
  return `${pct < 1 ? "<1" : Math.round(pct)} % площі Києва`;
}

function historyPopupHtml(fire, stub) {
  const areaKm2 = fire.area_ha / 100;
  const dates = [formatHistoryDate(fire.start), fire.end ? formatHistoryDate(fire.end) : ""].filter(Boolean).join(" — ");
  const deaths = fire.deaths === null || fire.deaths === undefined ? "немає даних" : formatNumber(fire.deaths);
  return `
    <div class="history-popup">
      <div class="history-popup-year">${escapeHtml(dates)}</div>
      <div class="history-popup-name">${escapeHtml(fire.name)}</div>
      <div class="history-popup-country">${escapeHtml(fire.country || "")}</div>
      <div class="history-popup-grid">
        <div class="cell"><div class="label">Згоріло</div><div class="value">${formatNumber(fire.area_ha)} га</div>
          <div class="history-popup-sub">${formatNumber(areaKm2)} км² · ${kyivComparison(areaKm2)}</div></div>
        <div class="cell"><div class="label">Загинули</div><div class="value">${deaths}</div></div>
      </div>
      ${fire.cause ? `<div class="history-popup-row"><span class="label">Причина</span>${escapeHtml(fire.cause)}</div>` : ""}
      ${fire.summary ? `<p class="history-popup-summary">${escapeHtml(fire.summary)}</p>` : ""}
      <div class="history-popup-foot">
        <button type="button" class="history-zoom-btn">Наблизити</button>
        ${stub ? `<span class="history-popup-stub" >з відкритих джерел, округлено</span>` : ""}
      </div>
    </div>`;
}

// ---------- легенда з фільтром ----------

const HistoryLegendControl = L.Control.extend({
  options: { position: "topleft" },
  onAdd() {
    const box = L.DomUtil.create("div", "history-legend");
    const chips = HISTORY_PERIODS.map((p) =>
      `<button type="button" class="history-chip" data-period="${p.key}">${p.label}</button>`).join("");
    const sizes = [[1000, "1 тис. га"], [50000, "50 тис."], [500000, "500 тис."]].map(([ha, label]) => {
      const d = historyMarkerRadius(ha) * 2;
      return `<span class="history-size"><i style="width:${d}px;height:${d}px"></i>${label}</span>`;
    }).join("");
    box.innerHTML = `
      <div class="history-legend-title">Історичні пожежі <span class="history-legend-source"></span></div>
      <div class="history-chips" role="group" aria-label="Період">${chips}</div>
      <div class="history-sizes">${sizes}</div>
      <div class="history-legend-count muted">Завантаження…</div>`;
    box.querySelectorAll(".history-chip").forEach((chip) =>
      chip.addEventListener("click", () => this.onPeriod(chip.dataset.period)));
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    this.box = box;
    return box;
  },
  update(period, shown, total, source, stub) {
    if (!this.box) return;
    this.box.querySelectorAll(".history-chip").forEach((chip) =>
      chip.classList.toggle("is-selected", chip.dataset.period === period));
    const sourceEl = this.box.querySelector(".history-legend-source");
    sourceEl.textContent = source ? `· ${source}` : "";
    sourceEl.title = stub ? "Площу й кількість загиблих узято з відкритих джерел і округлено" : "";
    this.box.querySelector(".history-legend-count").textContent =
      total === null ? "Завантаження…" : `Показано ${shown} з ${total}. Клікніть на кружок, щоб дізнатися більше.`;
  },
});

// ---------- сам шар ----------

const HistoryLayer = L.LayerGroup.extend({
  initialize() {
    L.LayerGroup.prototype.initialize.call(this);
    this.period = "all";
    this.data = null;      // { source, fires, stub }
    this.loading = null;
    this.legend = new HistoryLegendControl();
    this.legend.onPeriod = (period) => { this.period = period; this.render(); };
  },

  onAdd(m) {
    L.LayerGroup.prototype.onAdd.call(this, m);
    this.legend.addTo(m);
    this.load();
  },

  onRemove(m) {
    L.LayerGroup.prototype.onRemove.call(this, m);
    m.closePopup();
    this.legend.remove();
  },

  async load() {
    if (this.data) { this.render(); return; }
    this.legend.update(this.period, 0, null, "", false);
    this.loading = this.loading || fetchHistoricalFires();
    try {
      this.data = await this.loading;
    } catch (err) {
      this.loading = null;
      if (this.legend.box) this.legend.box.querySelector(".history-legend-count").textContent = `Не вдалося завантажити: ${err.message}`;
      return;
    }
    if (this._map) this.render();
  },

  render() {
    this.clearLayers();
    if (!this.data) return;
    const period = HISTORY_PERIODS.find((p) => p.key === this.period) || HISTORY_PERIODS[0];
    const fires = this.data.fires
      .filter((f) => Number.isFinite(f.lat) && Number.isFinite(f.lon) && period.test(historyYear(f)))
      .sort((a, b) => b.area_ha - a.area_ha); // малі маркери — зверху, щоб їх можна було клікнути
    for (const fire of fires) this.addFire(fire);
    this.legend.update(this.period, fires.length, this.data.fires.length, this.data.source, this.data.stub);
  },

  addFire(fire) {
    const area = fire.perimeter
      ? L.geoJSON(fire.perimeter, { style: AREA_STYLE, pane: "historyPane", interactive: false })
      : L.circle([fire.lat, fire.lon], { ...AREA_STYLE, radius: Math.sqrt((fire.area_ha * 10000) / Math.PI) });
    this.addLayer(area);

    const marker = L.circleMarker([fire.lat, fire.lon], {
      radius: historyMarkerRadius(fire.area_ha),
      color: FS.color("on-ink"),
      weight: 1.5,
      fillColor: HISTORY_COLOR,
      fillOpacity: 0.9,
      bubblingMouseEvents: false, // клік по маркеру не має відкривати вікно «Що, якщо загориться тут?»
    });
    const year = historyYear(fire);
    marker.bindTooltip(`${escapeHtml(fire.name)}${year ? `, ${year}` : ""}`, { direction: "top", offset: [0, -6] });

    const box = document.createElement("div");
    box.innerHTML = historyPopupHtml(fire, this.data.stub);
    box.querySelector(".history-zoom-btn").addEventListener("click", () => {
      const bounds = area.getBounds();
      map.flyToBounds(bounds.pad(0.4), { maxZoom: 11, duration: 1.2 });
    });
    const popup = L.popup({ className: "history-popup-wrap", maxWidth: 280, minWidth: 240, autoPanPadding: [40, 40] }).setContent(box);
    // Легенда стоїть у лівому верхньому куті: відсуваємо карту так, щоб картка не ховалася під нею.
    // Обробник додано до bindPopup, тож він спрацьовує раніше, ніж картка відкриється.
    // На вузькому екрані місця немає: картку не відсуваємо, а легенду ховаємо, поки картка відкрита (див. style.css).
    marker.on("click", () => {
      const mapWidth = map.getSize().x;
      const legendWidth = this.legend.box && mapWidth >= 600 ? this.legend.box.offsetWidth : 0;
      popup.options.autoPanPaddingTopLeft = L.point(legendWidth + 30, 30);
      popup.options.minWidth = Math.min(240, mapWidth - 70);
      popup.options.maxWidth = Math.min(280, mapWidth - 50);
    });
    marker.bindPopup(popup);
    marker.on("popupopen", () => {
      area.setStyle(AREA_STYLE_ACTIVE);
      map.getContainer().classList.add("history-popup-open");
    });
    marker.on("popupclose", () => {
      area.setStyle(AREA_STYLE);
      map.getContainer().classList.remove("history-popup-open");
    });
    this.addLayer(marker);
  },
});

registerMapLayer("history", new HistoryLayer());
