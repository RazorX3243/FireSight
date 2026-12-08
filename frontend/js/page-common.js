// Спільне для сторінок: маленька карта, відстані, точки пожеж, клітинки симуляції,
// дані, потрібні кільком сторінкам (найбільші пожежі зараз, великі пожежі минулого).
// Файл основи: гілки його не змінюють, а пишуть координатору (DESIGN.md §8).

let firesTop = null;      // найбільші пожежі зараз (групи точок)
let historyList = null;   // великі пожежі минулого

// Показали чи сховали заводи: рейтинг рахуємо заново, лічильник у легенді теж.
fireLayer.on("staticsources", () => {
  firesTop = null;
  if (!firesInfo || !fireLegend._count) return;
  FS.motion.countTo(fireLegend._count, fireLayer._count, { duration: 400 });
  fireLegend._caption.textContent = `${firesWord(fireLayer._count)} за ${periodName(fireSettings.days)}`;
});

async function getHistoryList() {
  if (!historyList) historyList = await fetchHistoricalFires();
  return historyList;
}

async function getTopFires() {
  await whenFiresReady();
  if (!firesTop) {
    firesTop = fireLayer._multiClusters.slice().sort((a, b) => b.count - a.count).slice(0, 9);
    // Підписуємо найближчим містом (js/labels-uk.js), а якщо даних немає — часовим поясом.
    await Promise.all(firesTop.map(async (c) => {
      try { c.weather = await getJson(`/api/weather?lat=${c.lat.toFixed(4)}&lon=${c.lon.toFixed(4)}`); } catch { c.weather = null; }
      await nameCluster(c);
    }));
  }
  return firesTop;
}

// Назва пожежі: «країна, найближче місто» і як далеко від нього.
async function nameCluster(c) {
  const near = await nearestPlace(c.lat, c.lon);
  if (near) {
    c.region = [near.country, near.name].filter(Boolean).join(", ");
    c.where = near.where;
  } else c.region = regionFromTimezone(c.weather?.timezone) || `${c.lat.toFixed(2)}°, ${c.lon.toFixed(2)}°`;
}

function clusterTimes(c) {
  const t = c.members.map((i) => fireLayer._rows[i][fireLayer._field.time]);
  return { first: Math.min(...t), last: Math.max(...t) };
}


// Окрема маленька карта для сторінки: супутник типово, перемикач підкладок як на головній.
function makePageMap(el, options = {}) {
  const m = L.map(el, { zoomSnap: 0.25, minZoom: 2, maxZoom: 17, worldCopyJump: false, ...options }).setView([20, 0], 2);
  const esri = (path, maxNativeZoom = 17) => L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/{z}/{y}/{x}`, { noWrap: true, maxNativeZoom, attribution: "Tiles &copy; Esri" });
  const bases = {
    "Супутник": L.layerGroup([esri("World_Imagery"), new PlaceLabels()]),
    "Рельєф": L.layerGroup([esri("World_Shaded_Relief", 13), new PlaceLabels({ dark: true })]),
    "Звичайна": L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { noWrap: true, attribution: "&copy; OpenStreetMap" }),
  };
  bases["Супутник"].addTo(m);
  // Той самий вигляд, що й шари на головній карті: рядок чипів, активний — темний.
  const BaseSwitch = L.Control.extend({
    options: { position: "topright" },
    onAdd(map) {
      const box = L.DomUtil.create("div", "dock-layers page-base");
      box.setAttribute("role", "radiogroup");
      box.setAttribute("aria-label", "Підкладка");
      let current = "Супутник";
      const buttons = Object.keys(bases).map((name) => {
        const b = L.DomUtil.create("button", "dock-chip", box);
        b.type = "button";
        b.textContent = name;
        b.setAttribute("aria-pressed", String(name === current));
        b.addEventListener("click", () => {
          if (name === current) return;
          map.removeLayer(bases[current]);
          bases[name].addTo(map);
          current = name;
          buttons.forEach((x) => x.setAttribute("aria-pressed", String(x.textContent === name)));
        });
        return b;
      });
      L.DomEvent.disableClickPropagation(box);
      return box;
    },
  });
  new BaseSwitch().addTo(m);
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
    renderer, radius: 4.5, color: FS.color("fire-halo"), weight: 1, fillColor: cls.color, fillOpacity: 1,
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
    const color = FS.color(t < 0.33 ? "sim-burned" : t < 0.66 ? "sim-burning" : "fire-3");
    L.rectangle([[la - dLat, lo - dLon], [la + dLat, lo + dLon]], {
      renderer, stroke: false, fillColor: upToHour - h < 2 ? FS.color("sim-new") : color, fillOpacity: 0.75, interactive: false,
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
  const city = parts.slice(1).join(" ").replace(/_/g, " ");
  // Часовий пояс названо за містом-«столицею» пояса; українською — для поясів, де найчастіше горить.
  const UK = {
    Kyiv: "Київ", Kiev: "Київ", Simferopol: "Сімферополь", Warsaw: "Варшава", Bucharest: "Бухарест", Athens: "Афіни", Istanbul: "Стамбул",
    Madrid: "Мадрид", Lisbon: "Лісабон", Rome: "Рим", Paris: "Париж", Moscow: "Москва",
    Lubumbashi: "Лубумбаші", Kinshasa: "Кіншаса", Luanda: "Луанда", Lusaka: "Лусака", Harare: "Хараре", Maputo: "Мапуту",
    Johannesburg: "Йоганнесбург", Windhoek: "Віндгук", Gaborone: "Габороне", Lagos: "Лагос", Douala: "Дуала", Bangui: "Бангі",
    Ndjamena: "Нджамена", Khartoum: "Хартум", Juba: "Джуба", "Addis Ababa": "Аддис-Абеба", Nairobi: "Найробі", "Dar es Salaam": "Дар-ес-Салам",
    Bamako: "Бамако", Abidjan: "Абіджан", Accra: "Аккра", Conakry: "Конакрі", Dakar: "Дакар", Ouagadougou: "Уагадугу", Niamey: "Ніамей",
    Brazzaville: "Браззавіль", Libreville: "Лібревіль", Blantyre: "Блантайр", Kampala: "Кампала", Kigali: "Кігалі", Antananarivo: "Антананаріву",
    Perth: "Перт", Brisbane: "Брисбен", Sydney: "Сідней", Darwin: "Дарвін", Adelaide: "Аделаїда", Melbourne: "Мельбурн",
    "Los Angeles": "Лос-Анджелес", Denver: "Денвер", Chicago: "Чикаго", "New York": "Нью-Йорк", Vancouver: "Ванкувер", Edmonton: "Едмонтон",
    "Mexico City": "Мехіко", "Sao Paulo": "Сан-Паулу", Manaus: "Манаус", Cuiaba: "Куяба", "Porto Velho": "Порту-Велью", Belem: "Белен",
    "La Paz": "Ла-Пас", Asuncion: "Асунсьйон", Bogota: "Богота", Caracas: "Каракас", Lima: "Ліма", "Argentina Buenos Aires": "Буенос-Айрес",
    Bangkok: "Бангкок", "Ho Chi Minh": "Хошимін", Yangon: "Янгон", Kolkata: "Калькутта", Jakarta: "Джакарта", Makassar: "Макассар",
    Shanghai: "Шанхай", Irkutsk: "Іркутськ", Yakutsk: "Якутськ", Chita: "Чита", Krasnoyarsk: "Красноярськ", Novosibirsk: "Новосибірськ",
    Vientiane: "В'єнтьян", "Phnom Penh": "Пномпень", Manila: "Маніла", Dhaka: "Дакка", Karachi: "Карачі", Kabul: "Кабул",
  };
  return `${CONT[parts[0]] || parts[0]}, ${UK[city] || city}`;
}
