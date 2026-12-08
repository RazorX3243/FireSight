// Постійні джерела тепла: заводи, газові факели, металургія.
// Супутник бачить будь-яке гаряче місце, не лише лісову пожежу. Завод світиться майже щодня
// цілий рік, тому за річним архівом NASA FIRMS ми заздалегідь знайшли такі місця
// (скрипт tools/build_static_mask.py) і поклали їх у frontend/data/static-sources.json.
// Точки в цих місцях (± ~1 км) типово сховані; у «Фільтрах» їх можна показати — тоді вони
// бліді й у картці підписані «ймовірно промислове джерело».
// Бекенд не змінюється: фільтруємо відповідь /api/fires тут, перед тим як віддати її шару.

const STATIC_SOURCES = {
  show: false,         // показувати промислові точки на карті
  cells: null,         // Set ключів клітинок 0,01°, поки маска не завантажилась — null
  rows: new WeakSet(), // рядки FIRMS, що потрапили в маску
  raw: null,           // остання повна відповідь /api/fires (щоб перемкнути без нового запиту)
  hidden: 0,           // скільки точок сховано зараз
  found: 0,            // скільки точок у масці в останніх даних
};

const STATIC_STEP = 100; // клітинок на градус, як STEP у tools/build_static_mask.py

function staticCellKey(latI, lonI) {
  return (latI + 90 * STATIC_STEP) * (360 * STATIC_STEP + 1) + (lonI + 180 * STATIC_STEP);
}

// Точка промислова, якщо її клітинка або сусідня (3 × 3, тобто ~1–1,5 км) є в масці:
// координати піксела 375 м трохи «гуляють» між проходами супутника.
function isStaticSource(lat, lon) {
  const cells = STATIC_SOURCES.cells;
  if (!cells) return false;
  const la = Math.round(lat * STATIC_STEP);
  const lo = Math.round(lon * STATIC_STEP);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (cells.has(staticCellKey(la + dy, lo + dx))) return true;
    }
  }
  return false;
}

const staticSetDataOriginal = FireLayer.prototype.setData;
const staticIsPaleOriginal = FireLayer.prototype._isPale;
const staticGetFireOriginal = FireLayer.prototype.getFire;

FireLayer.include({
  setData(data) {
    STATIC_SOURCES.raw = { ...data, fires: data.fires };
    const f = Object.fromEntries(data.fields.map((name, i) => [name, i]));
    const kept = [];
    let found = 0;
    for (const row of data.fires) {
      if (isStaticSource(row[f.lat], row[f.lon])) {
        STATIC_SOURCES.rows.add(row);
        found++;
        if (!STATIC_SOURCES.show) continue;
      }
      kept.push(row);
    }
    STATIC_SOURCES.found = found;
    STATIC_SOURCES.hidden = STATIC_SOURCES.show ? 0 : found;
    // Лічильник у легенді (fires-panel.js читає data.count після setData) — без схованих.
    data.count = kept.length;
    staticSetDataOriginal.call(this, { ...data, fires: kept, count: kept.length });
    this.fire("staticsources");
  },

  _isPale(i) {
    return staticIsPaleOriginal.call(this, i) || STATIC_SOURCES.rows.has(this._rows[i]);
  },

  getFire(index) {
    const fire = staticGetFireOriginal.call(this, index);
    if (STATIC_SOURCES.rows.has(this._rows[index])) fire.industrial = true;
    return fire;
  },
});

// Картка точки: попереджаємо, що це, найімовірніше, не пожежа.
const staticPopupHtmlOriginal = firePopupHtml;
firePopupHtml = function (fire, sourceName) {
  const html = staticPopupHtmlOriginal(fire, sourceName);
  if (!fire.industrial) return html;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const note = document.createElement("p");
  note.className = "fire-popup-static muted";
  note.style.cssText = "margin:4px 0 8px;max-width:260px";
  note.textContent = "Ймовірно постійне джерело тепла: завод, газовий факел чи вулкан. " +
    "Супутник бачить тут тепло цілий рік, тож це, найпевніше, не лісова пожежа.";
  const table = tpl.content.querySelector("table");
  if (table) table.before(note); else tpl.content.append(note);
  return tpl.innerHTML;
};

// Перемалювати шар з тими самими даними (після завантаження маски чи перемикача).
function staticReapply() {
  if (typeof fireLayer === "undefined" || !STATIC_SOURCES.raw) return;
  fireLayer.setData(STATIC_SOURCES.raw);
  if (typeof updateFireStats === "function") updateFireStats();
  fireLayer.fire("load");
}

// Маска: відсортовані ключі клітинок, записані як різниці між сусідами.
const staticMaskReady = fetch("data/static-sources.json")
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then((mask) => {
    const cells = new Set();
    let key = 0;
    for (const d of mask.cells_delta) { key += d; cells.add(key); }
    STATIC_SOURCES.cells = cells;
    staticReapply(); // про всяк випадок, якщо пожежі все ж прийшли раніше
  })
  .catch((err) => console.warn("Маска промислових джерел не завантажилась:", err.message));

// Пожежі віддаємо шару лише після маски (вона маленька й приходить швидше), щоб усі
// лічильники одразу були без промислових точок. Без маски сайт працює як раніше.
const staticGetJsonOriginal = getJson;
getJson = async function (path, options) {
  if (String(path).startsWith("/api/fires?")) {
    const [data] = await Promise.all([staticGetJsonOriginal(path, options), staticMaskReady]);
    return data;
  }
  return staticGetJsonOriginal(path, options);
};

// Перемикач у панелі «Фільтри» → «Які точки» (панель створює fire-clusters.js).
document.addEventListener("DOMContentLoaded", () => {
  const doubtful = document.querySelector('.fire-filters-panel [data-filter="doubtful"]');
  if (!doubtful) return;
  const label = document.createElement("label");
  label.title = "Заводи, газові факели, вулкани: місця, де супутник бачить тепло цілий рік";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.dataset.filter = "industrial";
  const count = document.createElement("span");
  count.className = "ff-static-count";
  label.append(input, " Промислові джерела ", count);
  doubtful.closest("label").after(label);

  const refresh = () => {
    input.checked = STATIC_SOURCES.show;
    count.textContent = STATIC_SOURCES.found ? `(${STATIC_SOURCES.found.toLocaleString("uk-UA")})` : "";
  };
  input.addEventListener("change", () => {
    STATIC_SOURCES.show = input.checked;
    staticReapply();
    refresh();
  });
  document.querySelector(".fire-filters-panel .ff-reset")?.addEventListener("click", () => {
    if (!STATIC_SOURCES.show) return;
    STATIC_SOURCES.show = false;
    staticReapply();
    refresh();
  });
  if (typeof fireLayer !== "undefined") fireLayer.on("staticsources", refresh);
  refresh();
});
