// Одна пожежа = кілька точок. Супутник VIIRS бачить Землю «пікселями» 375 × 375 м і
// позначає кожен піксель, де горить. Велика пожежа займає багато сусідніх пікселів,
// тому на карті це купка точок. Тут ми об'єднуємо точки, що лежать ближче ніж
// FIRE_JOIN_KM одна до одної, в одну пожежу і малюємо її область (контур), коли карту наближено.
// Самі точки лишаються там, де їх побачив супутник.

const FIRE_JOIN_KM = 0.8;          // сусідні пікселі (375 м) + невеликий запас
const FIRE_AREAS_FROM_ZOOM = 6.5;  // з якого зуму показувати області пожеж
const VIIRS_PIXEL_KM2 = 0.375 * 0.375;
const FIRE_STRONG_SINGLE_MW = 20;  // одиночна точка, сильніша за це, — теж справжня пожежа

// Три групи точок:
//   0 — «Пожежі»: 2+ точки поруч або одна дуже сильна. Видно завжди.
//   1 — «Ймовірні невеликі»: одиночна точка з нормальною/високою достовірністю. Блідіше, типово видно.
//   2 — «Сумнівні»: одиночна з низькою достовірністю (може бути не вогонь). Типово сховані.
const FIRE_FILTER = {
  small: true, doubtful: false,
  classes: [true, true, true, true], // класи потужності FRP_CLASSES
  daynight: "all",                    // "all" | "day" | "night"
  maxAgeH: 0,                         // 0 — будь-які, інакше лише свіжіші за стільки годин
};

// Опукла оболонка точок (алгоритм «монотонного ланцюжка»): points = [[x, y], ...]
function convexHull(points) {
  if (points.length < 3) return points.slice();
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

const fireSetDataOriginal = FireLayer.prototype.setData;
const fireGetFireOriginal = FireLayer.prototype.getFire;

FireLayer.include({
  setData(data) {
    fireSetDataOriginal.call(this, data);
    this._buildClusters();
    this._redraw();
  },

  // Пожежа як об'єкт + дані про всю пожежу (групу точок), до якої вона належить.
  getFire(index) {
    const fire = fireGetFireOriginal.call(this, index);
    const c = this._clusters && this._clusters[this._clusterOf[index]];
    if (c) fire.cluster = c;
    if (this._cat) fire.category = this._cat[index];
    return fire;
  },

  // Групуємо точки: сітка ~1 км + «об'єднання множин» (union-find).
  _buildClusters() {
    const n = this._count;
    const lat = new Float64Array(n);
    const lon = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      lat[i] = this._rows[i][this._field.lat];
      lon[i] = this._rows[i][this._field.lon];
    }
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i) => {
      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
      return i;
    };

    const CELL = 0.01; // ° ≈ 1.1 км по широті
    const cells = new Map();
    const key = (a, b) => a * 100000 + b;
    for (let i = 0; i < n; i++) {
      const k = key(Math.floor(lat[i] / CELL), Math.floor(lon[i] / CELL));
      const list = cells.get(k);
      if (list) list.push(i); else cells.set(k, [i]);
    }
    const limit2 = FIRE_JOIN_KM * FIRE_JOIN_KM;
    for (let i = 0; i < n; i++) {
      const ci = Math.floor(lat[i] / CELL);
      const cj = Math.floor(lon[i] / CELL);
      const cos = Math.cos((lat[i] * Math.PI) / 180);
      const spanJ = Math.ceil(FIRE_JOIN_KM / (111.32 * Math.max(cos, 0.05) * CELL)); // ближче до полюсів градус довготи коротший
      for (let di = -1; di <= 1; di++) {
        for (let dj = -spanJ; dj <= spanJ; dj++) {
          const list = cells.get(key(ci + di, cj + dj));
          if (!list) continue;
          for (const j of list) {
            if (j <= i) continue;
            const dy = (lat[j] - lat[i]) * 111.32;
            const dx = (lon[j] - lon[i]) * 111.32 * cos;
            if (dx * dx + dy * dy <= limit2) {
              const a = find(i);
              const b = find(j);
              if (a !== b) parent[a] = b;
            }
          }
        }
      }
    }

    // Збираємо групи
    const idOf = new Map();
    const clusters = [];
    this._clusterOf = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const root = find(i);
      let id = idOf.get(root);
      if (id === undefined) {
        id = clusters.length;
        idOf.set(root, id);
        clusters.push({ members: [], maxFrp: 0, sumFrp: 0, cls: 0 });
      }
      const c = clusters[id];
      c.members.push(i);
      const frp = this._rows[i][this._field.frp];
      c.sumFrp += frp;
      if (frp >= c.maxFrp) { c.maxFrp = frp; c.cls = this._cls[i]; }
      this._clusterOf[i] = id;
    }
    for (const c of clusters) {
      c.count = c.members.length;
      c.areaKm2 = c.count * VIIRS_PIXEL_KM2;
      let la = 0;
      let lo = 0;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const i of c.members) {
        la += lat[i]; lo += lon[i];
        minX = Math.min(minX, this._x[i]); maxX = Math.max(maxX, this._x[i]);
        minY = Math.min(minY, this._y[i]); maxY = Math.max(maxY, this._y[i]);
      }
      c.lat = la / c.count;
      c.lon = lo / c.count;
      c.bbox = [minX, minY, maxX, maxY];
      // Довжина пожежі: найбільша відстань між крайніми точками рамки, км
      const dLat = (this._unprojectLat(minY) - this._unprojectLat(maxY)) * 111.32;
      const dLon = ((maxX - minX) / 256) * 360 * 111.32 * Math.cos((c.lat * Math.PI) / 180);
      c.lengthKm = Math.hypot(dLat, dLon);
      if (c.count >= 2) c.hull = convexHull(c.members.map((i) => [this._x[i], this._y[i]]));
    }
    this._clusters = clusters;
    this._multiClusters = clusters.filter((c) => c.count >= 2);

    const confIndex = this._field.confidence;
    this._cat = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const c = clusters[this._clusterOf[i]];
      if (c.count >= 2 || this._rows[i][this._field.frp] >= FIRE_STRONG_SINGLE_MW) this._cat[i] = 0;
      else this._cat[i] = this._rows[i][confIndex] >= 1 ? 1 : 2;
    }
  },

  _isShown(i) {
    if (!this._cat) return true;
    const cat = this._cat[i];
    if (!(cat === 0 || (cat === 1 ? FIRE_FILTER.small : FIRE_FILTER.doubtful))) return false;
    if (!FIRE_FILTER.classes[this._cls[i]]) return false;
    const row = this._rows[i];
    if (FIRE_FILTER.daynight !== "all" && "day" in this._field) {
      if (Boolean(row[this._field.day]) !== (FIRE_FILTER.daynight === "day")) return false;
    }
    if (FIRE_FILTER.maxAgeH && Date.now() / 1000 - row[this._field.time] > FIRE_FILTER.maxAgeH * 3600) return false;
    return true;
  },

  _isPale(i) {
    return !!this._cat && this._cat[i] !== 0;
  },

  _unprojectLat(y) {
    return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 256))) * 180) / Math.PI;
  },

  // Малює області пожеж (до точок, тож точки лежать зверху).
  _drawAreas(ctx, view, dpr) {
    if (!this._multiClusters || view.zoom < FIRE_AREAS_FROM_ZOOM) return;
    const fade = Math.min(1, (view.zoom - FIRE_AREAS_FROM_ZOOM) / 1.2);
    const s = view.scale;
    // Поле навколо точок: половина пікселя супутника (~190 м), але не менше 4 px на екрані
    const metersPerPx = 40075016.7 / (256 * s);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineJoin = "round";
    for (const c of this._multiClusters) {
      const [minX, minY, maxX, maxY] = c.bbox;
      if (maxX * s - view.ox < -50 || minX * s - view.ox > view.w + 50 ||
          maxY * s - view.oy < -50 || minY * s - view.oy > view.h + 50) continue;
      const stretch = Math.cosh((0.5 - minY / 256) * 2 * Math.PI);
      const pad = Math.max(4, (190 * stretch) / metersPerPx);
      const rgb = FRP_RGB[c.cls];
      ctx.beginPath();
      c.hull.forEach(([x, y], k) => {
        const px = x * s - view.ox;
        const py = y * s - view.oy;
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.closePath();
      // Область = оболонка + поле pad навколо (товста лінія з круглими кутами).
      // 1) суцільний контур трохи ширший за область
      ctx.lineWidth = pad * 2 + 3;
      ctx.strokeStyle = rgba(rgb.map((v) => v + (255 - v) * 0.3), 0.95 * fade);
      ctx.stroke();
      // 2) вирізаємо середину, лишається тонка лінія по краю
      ctx.globalCompositeOperation = "destination-out";
      ctx.lineWidth = pad * 2;
      ctx.strokeStyle = "#000";
      ctx.stroke();
      ctx.fillStyle = "#000";
      ctx.fill();
      // 3) напівпрозора заливка
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = rgba(rgb, 0.25 * fade);
      ctx.stroke();
      ctx.fillStyle = rgba(rgb, 0.25 * fade);
      ctx.fill();
    }
  },
});

// Картка пожежі: до даних точки додаємо підсумок по всій пожежі (групі точок).
const firePopupHtmlOriginal = firePopupHtml;
firePopupHtml = function (fire, sourceName) {
  // Зразок кольору — як точка на карті (з облямівкою), а не плоска кулька.
  const html = firePopupHtmlOriginal(fire, sourceName)
    .replace(/<span class="dot" style="background:[^"]*"><\/span>/, `<span class="fire-dot" data-class="${frpClass(fire.frp) + 1}"></span>`);
  const c = fire.cluster;
  if (!c || c.count < 2) {
    const note = fire.category === 2
      ? "Сумнівна: одна точка з низькою достовірністю. Може бути не вогонь (нагрітий дах, відблиск)."
      : fire.category === 1
        ? "Можливо, невелика або нова пожежа: супутник побачив вогонь лише в одній точці."
        : "Одна точка, але дуже гаряча. Ймовірно, справжня пожежа.";
    return html.replace("</table>", `<tr><td colspan="2" class="fire-popup-note">${note}</td></tr></table>`);
  }
  const area = c.areaKm2 < 10 ? c.areaKm2.toFixed(1) : Math.round(c.areaKm2);
  const rows = `
        <tr><td colspan="2" class="fire-popup-section">Уся пожежа</td></tr>
        <tr><td>Точок супутника</td><td><b>${c.count}</b></td></tr>
        <tr><td>Площа вогню</td><td>${String(area).replace(".", ",")} км²</td></tr>
        <tr><td>Довжина</td><td>${c.lengthKm < 1 ? c.lengthKm.toFixed(1).replace(".", ",") : Math.round(c.lengthKm)} км</td></tr>
        <tr><td>Найсильніша точка</td><td>${c.maxFrp.toFixed(1)} МВт</td></tr>
        <tr><td>Сумарна потужність</td><td>${Math.round(c.sumFrp)} МВт</td></tr>
        <tr><td>Центр</td><td>${c.lat.toFixed(3)}°, ${c.lon.toFixed(3)}°</td></tr>`;
  return html.replace("</table>", `${rows}</table>`);
};

// ---------- плаваюча кнопка «Фільтри» ----------
// Усе, що можна відсіяти на карті, — в одній панелі, що відкривається кнопкою.
const FireFilters = L.Control.extend({
  options: { position: "topright" },
  onAdd() {
    const box = L.DomUtil.create("div", "fire-filters");
    box.innerHTML = `
      <button type="button" class="dock-btn fire-filters-btn" aria-expanded="false" aria-haspopup="true">${FS.icon("filter")}<span>Фільтри</span><span class="fire-filters-count" hidden></span></button>
      <div class="dock-pop fire-filters-panel" role="dialog" aria-label="Фільтри пожеж" hidden>
        <div class="ff-group"><div class="ff-title">Період</div>
          <div class="seg ff-seg" data-ff="days"><button data-v="1">24 год</button><button data-v="2">2 дні</button><button data-v="3">3 дні</button><button data-v="4">4 дні</button></div></div>
        <div class="ff-group"><div class="ff-title">Свіжість</div>
          <div class="seg ff-seg" data-ff="age"><button data-v="0">Усі</button><button data-v="3">до 3 год</button><button data-v="6">до 6 год</button><button data-v="12">до 12 год</button></div></div>
        <div class="ff-group"><div class="ff-title">Час доби</div>
          <div class="seg ff-seg" data-ff="daynight"><button data-v="all">Усі</button><button data-v="day">День</button><button data-v="night">Ніч</button></div></div>
        <div class="ff-group"><div class="ff-title">Потужність</div>
          ${FRP_CLASSES.map((c, k) => `<label><input type="checkbox" data-class="${k}" checked><span class="fire-dot" data-class="${k + 1}"></span>${escapeHtml(c.label)}</label>`).join("")}</div>
        <div class="ff-group"><div class="ff-title">Які точки</div>
          <label title="2+ точки поруч або одна дуже сильна"><input type="checkbox" checked disabled> Пожежі</label>
          <label title="Одна точка супутника: можливо, невелика або нова пожежа"><input type="checkbox" data-filter="small"> Ймовірні невеликі</label>
          <label title="Одна точка з низькою достовірністю: може бути не вогонь"><input type="checkbox" data-filter="doubtful"> Сумнівні</label></div>
        <div class="ff-foot"><span class="ff-shown"></span><button type="button" class="ff-reset">Скинути</button></div>
      </div>`;
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    return box;
  },
});

document.addEventListener("DOMContentLoaded", () => {
  // Кнопка живе в пульті карти (js/layers.js) поруч із підкладкою.
  const box = new FireFilters().onAdd(map);
  mapDock.add(box);
  const btn = box.querySelector(".fire-filters-btn");
  const panel = box.querySelector(".fire-filters-panel");
  const count = box.querySelector(".fire-filters-count");
  const small = box.querySelector('[data-filter="small"]');
  const doubtful = box.querySelector('[data-filter="doubtful"]');
  const shown = box.querySelector(".ff-shown");
  // «Враховувати низьку достовірність» тепер тут («Сумнівні»), у бічній панелі ховаємо.
  firesEl.low.closest("label").hidden = true;

  function openPanel(open) {
    panel.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    if (open) { refresh(); FS.motion.scanIn(panel, { duration: FS.motion.ms("--d-base") }); }
  }
  btn.addEventListener("click", () => openPanel(panel.hidden));
  document.addEventListener("click", (e) => { if (!panel.hidden && !box.contains(e.target)) openPanel(false); });
  box.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) { openPanel(false); btn.focus(); } });

  const seg = (name) => box.querySelector(`[data-ff="${name}"]`);
  const mark = (name, v) => seg(name).querySelectorAll("button").forEach((b) => {
    b.classList.toggle("on", b.dataset.v === String(v));
    b.setAttribute("aria-pressed", String(b.dataset.v === String(v)));
  });

  function refresh() {
    mark("days", fireSettings.days);
    mark("age", FIRE_FILTER.maxAgeH);
    mark("daynight", FIRE_FILTER.daynight);
    small.checked = FIRE_FILTER.small;
    doubtful.checked = FIRE_FILTER.doubtful = firesEl.low.checked;
    box.querySelectorAll("[data-class]").forEach((c) => { c.checked = FIRE_FILTER.classes[c.dataset.class]; });
    // скільки фільтрів відрізняються від типових
    const n = (FIRE_FILTER.maxAgeH ? 1 : 0) + (FIRE_FILTER.daynight !== "all" ? 1 : 0) +
      (FIRE_FILTER.classes.includes(false) ? 1 : 0) + (!FIRE_FILTER.small ? 1 : 0) + (FIRE_FILTER.doubtful ? 1 : 0);
    count.textContent = n;
    count.hidden = !n;
    if (fireLayer._rows) {
      let k = 0;
      for (let i = 0; i < fireLayer._rows.length; i++) if (fireLayer._isShown(i)) k++;
      shown.textContent = `На карті ${k.toLocaleString("uk-UA")} з ${fireLayer._rows.length.toLocaleString("uk-UA")}`;
    }
  }
  function apply() { fireLayer._redraw(); fireLayer._pulseCollect?.(); updateFireStats(); refresh(); }

  seg("days").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    firesEl.period.querySelector(`button[data-days="${b.dataset.v}"]`).click(); // та сама логіка, що в панелі
    mark("days", b.dataset.v);
  });
  seg("age").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    FIRE_FILTER.maxAgeH = Number(b.dataset.v); apply();
  });
  seg("daynight").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    FIRE_FILTER.daynight = b.dataset.v; apply();
  });
  box.querySelectorAll("[data-class]").forEach((c) => c.addEventListener("change", () => {
    FIRE_FILTER.classes[c.dataset.class] = c.checked; apply();
  }));
  small.addEventListener("change", () => { FIRE_FILTER.small = small.checked; apply(); });
  // Сумнівні точки бекенд віддає лише на прохання (include_low) — перезавантажуємо дані.
  doubtful.addEventListener("change", () => {
    FIRE_FILTER.doubtful = doubtful.checked;
    if (firesEl.low.checked !== doubtful.checked) {
      firesEl.low.checked = doubtful.checked;
      firesEl.low.dispatchEvent(new Event("change"));
    }
    apply();
  });
  box.querySelector(".ff-reset").addEventListener("click", () => {
    Object.assign(FIRE_FILTER, { small: true, classes: [true, true, true, true], daynight: "all", maxAgeH: 0 });
    if (firesEl.low.checked) { firesEl.low.checked = false; firesEl.low.dispatchEvent(new Event("change")); }
    FIRE_FILTER.doubtful = false;
    apply();
  });
  fireLayer.on("load", refresh); // якщо шар повідомляє про нові дані
  setInterval(() => { if (!panel.hidden) refresh(); }, 3000); // дані могли перезавантажитись
  refresh();
});
