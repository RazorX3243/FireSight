// Сторінки сайту: Карта (головна) · Мій край · Пожежі · Історія.
// Без фреймворків: адреса після # каже, яку сторінку показати, напр. #kraj/50.45,30.52 або #fire/h/camp-fire-2018.
// Головна карта лишається жити під сторінками, тож повернення на «Карту» миттєве.

const PAGE_LINKS = [
  { key: "map", label: "Карта" },
  { key: "kraj", label: "Мій край" },
  { key: "fires", label: "Пожежі" },
  { key: "history", label: "Історія" },
];
const pageHandlers = {}; // key → function(params), реєструють модулі сторінок

const pagesRoot = document.createElement("div");
pagesRoot.id = "pages";
pagesRoot.hidden = true;
document.body.appendChild(pagesRoot);

const pagesNav = document.createElement("nav");
pagesNav.className = "nav-pages";
pagesNav.setAttribute("aria-label", "Сторінки");
pagesNav.innerHTML = PAGE_LINKS.map((p) => `<a href="#${p.key === "map" ? "" : p.key}" data-page="${p.key}">${p.label}</a>`).join("");
document.querySelector(".brand").after(pagesNav);

function registerPage(key, handler) { pageHandlers[key] = handler; }

// Порожній контейнер сторінки (створюється один раз).
function pageSection(key) {
  let el = document.getElementById(`page-${key}`);
  if (!el) {
    el = document.createElement("section");
    el.id = `page-${key}`;
    el.className = "page";
    pagesRoot.appendChild(el);
  }
  return el;
}

function goToPage(hash) { location.hash = hash; }

function routePage() {
  const [key = "", ...params] = decodeURIComponent(location.hash.slice(1)).split("/");
  const page = pageHandlers[key] ? key : "map";
  const navKey = page === "fire" ? (params[0] === "h" ? "history" : "fires") : page;
  pagesNav.querySelectorAll("a").forEach((a) => a.classList.toggle("active", a.dataset.page === navKey));
  document.body.dataset.page = page;
  pagesRoot.hidden = page === "map";
  pagesRoot.querySelectorAll(".page").forEach((s) => { s.hidden = s.id !== `page-${page}`; });
  if (page === "map") { setTimeout(() => map.invalidateSize(), 50); return; }
  pagesRoot.scrollTop = 0;
  pageHandlers[page](params);
}
window.addEventListener("hashchange", routePage);

// ---------- спільне для сторінок ----------

// Окрема маленька карта для сторінки: супутник типово, перемикач підкладок як на головній.
function makePageMap(el, options = {}) {
  const m = L.map(el, { zoomSnap: 0.25, minZoom: 2, maxZoom: 17, worldCopyJump: false, ...options }).setView([20, 0], 2);
  const esri = (path) => L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/{z}/{y}/{x}`, { noWrap: true, maxNativeZoom: 17, attribution: "Tiles &copy; Esri" });
  const bases = {
    "Супутник": L.layerGroup([esri("World_Imagery"), esri("Reference/World_Boundaries_and_Places")]),
    "Рельєф": esri("World_Topo_Map"),
    "Звичайна": L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { noWrap: true, attribution: "&copy; OpenStreetMap" }),
  };
  bases["Супутник"].addTo(m);
  L.control.layers(bases, null, { position: "topright", collapsed: false }).addTo(m);
  L.control.scale({ imperial: false }).addTo(m);
  return m;
}

// Відстань між точками, км.
function distanceKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}
// Напрямок від точки 1 до точки 2, градуси від півночі.
function bearingDeg(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}

// Точна точка пожежі на маленькій карті: колір — потужність, як на головній.
function firePointMarker(fire, renderer) {
  const cls = FRP_CLASSES[frpClass(fire.frp)];
  return L.circleMarker([fire.lat, fire.lon], {
    renderer, radius: 4.5, color: "rgba(0,0,0,.6)", weight: 0.8, fillColor: cls.color, fillOpacity: 1,
  }).bindPopup(firePopupHtml(fire, firesInfo?.source_name ?? "NASA FIRMS"), { className: "dark-popup", maxWidth: 300 });
}

// Чекаємо, поки завантажаться пожежі (вони потрібні сторінкам «Мій край» і «Пожежі»).
function whenFiresReady() {
  return new Promise((resolve) => {
    const check = () => (fireLayer._clusters ? resolve() : setTimeout(check, 300));
    check();
  });
}

// Клітинки симуляції на карті: колір — година, коли туди дійде вогонь.
function simCellsLayer(sim, upToHour, renderer) {
  const g = L.layerGroup();
  const half = (sim.cell_size_m || 200) / 2;
  const dLat = half / 111320;
  for (const [la, lo, h] of sim.cells) {
    if (h > upToHour) continue;
    const dLon = half / (111320 * Math.max(0.05, Math.cos((la * Math.PI) / 180)));
    const t = h / Math.max(1, sim.hours);
    const color = t < 0.33 ? "#7a1408" : t < 0.66 ? "#e0401a" : "#ffb02e";
    L.rectangle([[la - dLat, lo - dLon], [la + dLat, lo + dLon]], {
      renderer, stroke: false, fillColor: upToHour - h < 2 ? "#ffd84a" : color, fillOpacity: 0.75, interactive: false,
    }).addTo(g);
  }
  return g;
}

function simAreaHa(sim, upToHour) {
  const cellHa = ((sim.cell_size_m || 200) ** 2) / 10000;
  return sim.cells.filter((c) => c[2] <= upToHour).length * cellHa;
}

function regionFromTimezone(tz) {
  if (!tz) return "";
  const parts = tz.split("/");
  const CONT = { Africa: "Африка", America: "Америка", Asia: "Азія", Europe: "Європа", Australia: "Австралія", Pacific: "Океанія", Atlantic: "Атлантика", Indian: "Індійський океан" };
  return `${CONT[parts[0]] || parts[0]} · ${parts.slice(1).join(" ").replace(/_/g, " ")}`;
}
