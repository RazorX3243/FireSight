// Сторінка «Пожежі»: найбільші пожежі за добу — рейтинг рядками. Гілка C (DESIGN.md §8).
// Кожен рядок показує склад пожежі: довжина смуги — кількість точок відносно першої,
// сегменти — класи потужності («чорне тіло»). Клік по рядку відкриває сторінку пожежі.

function firesPlural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function firesClassCounts(c) {
  const n = [0, 0, 0, 0];
  for (const i of c.members) n[frpClass(fireLayer._rows[i][fireLayer._field.frp])]++;
  return n;
}

function firesSkeletonHtml() {
  return `<span class="sr-only">Завантаження списку пожеж…</span>` + `<li class="sk-rank" aria-hidden="true"><span class="skeleton"></span><span class="skeleton"></span><span class="skeleton"></span></li>`.repeat(4);
}

// Однакові регіони (їх підписано за часовим поясом) розрізняємо координатами.
function firesCoords(c) {
  const f = (v) => Math.abs(v).toFixed(1).replace(".", ",");
  return `${f(c.lat)}° ${c.lat < 0 ? "пд." : "пн."} ш., ${f(c.lon)}° ${c.lon < 0 ? "зх." : "сх."} д.`;
}

function firesRowHtml(c, n, maxCount, dup = false) {
  const counts = firesClassCounts(c);
  const { last } = clusterTimes(c);
  const idx = fireLayer._clusters.indexOf(c);
  const word = firesPlural(c.count, "точка", "точки", "точок");
  return `<li${n === 0 ? ' class="rank-first"' : ""}><a class="rank-row" href="#fire/c/${idx}" aria-label="${n + 1}. ${escapeHtml(c.region)}: ${c.count} ${word} вогню">
    <span class="rank-n">${n + 1}</span>
    <span class="rank-place">${escapeHtml(c.region)}${c.where ? `<small class="rank-where">${c.where}</small>` : dup ? `<small class="rank-where">${firesCoords(c)}</small>` : ""}</span>
    <span class="rank-count"><b>${c.count.toLocaleString("uk-UA")}</b><small>${word} вогню</small></span>
    <span class="heat" style="--w:${(c.count / maxCount).toFixed(3)};--delay:${Math.min(420, n * 50 + n * n * 4)}ms" title="${counts.map((k, i) => `${FRP_CLASSES[i].label}: ${k}`).join("; ")}">${counts.map((k, i) => (k ? `<i data-class="${i + 1}" style="--n:${k}"></i>` : "")).join("")}</span>
    <span class="rank-meta"><span>${km1(c.areaKm2)} км²</span><span>${timeAgo(last)}</span></span>
    ${n === 0 ? `<span class="rank-map" aria-hidden="true"><span id="fires-first-map"></span></span>` : ""}
  </a></li>`;
}

// Найбільша пожежа — знімком із супутника: точки вогню там, де їх бачив VIIRS.
let firesFirstMap = null;
function firesDrawFirst(c) {
  if (firesFirstMap) { firesFirstMap.remove(); firesFirstMap = null; }
  const el = document.getElementById("fires-first-map");
  if (!el) return;
  const m = firesFirstMap = L.map(el, {
    zoomControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false,
    touchZoom: false, zoomSnap: 0.25, fadeAnimation: false,
  });
  m.attributionControl.setPrefix(false);
  const fires = c.members.map((i) => fireLayer.getFire(i));
  m.fitBounds(L.latLngBounds(fires.map((f) => [f.lat, f.lon])).pad(0.12), { maxZoom: 13, animate: false });
  L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxNativeZoom: 17, attribution: "Esri" }).addTo(m);
  const renderer = L.canvas();
  fires.forEach((f) => firePointMarker(f, renderer).setStyle({ interactive: false }).addTo(m));
  L.control.scale({ imperial: false }).addTo(m);
}

async function renderFiresList() {
  const el = pageSection("fires");
  el.innerHTML = `<div class="page-wrap">
    <div class="fires-head">
      <h1>Найбільші пожежі за добу</h1>
      <ul class="fires-legend" aria-label="Потужність точок">${FRP_CLASSES.map((c, i) => `<li><span class="fire-dot" data-class="${i + 1}"></span>${c.label}</li>`).join("")}</ul>
    </div>
    <ol class="rank" id="fires-rank" aria-busy="true">${firesSkeletonHtml()}</ol>
    <p class="muted small" id="fires-src" style="margin-top:var(--s-3)"></p>
  </div>`;
  const list = el.querySelector("#fires-rank");

  const ready = await Promise.race([whenFiresReady().then(() => true), new Promise((r) => setTimeout(() => r(false), 20000))]);
  if (!document.body.contains(list)) return; // за цей час сторінку перемалювали
  list.removeAttribute("aria-busy");
  if (!ready) {
    list.innerHTML = `<li class="kraj-error" role="alert">Дані про пожежі не завантажились. Сервер NASA FIRMS може бути зайнятий.<button type="button" class="btn-quiet" id="fires-retry">Спробувати ще раз</button></li>`;
    list.querySelector("#fires-retry").addEventListener("click", renderFiresList);
    return;
  }
  const top = await getTopFires();
  if (!document.body.contains(list)) return;
  if (!top.length) {
    list.innerHTML = `<li class="empty-state"><b>Великих пожеж зараз немає</b>Супутник не бачив за добу жодної групи з кількох сусідніх точок вогню.<a class="more-link" href="#">Подивитися окремі точки на карті</a></li>`;
    return;
  }
  const maxCount = top[0].count;
  const seen = {};
  top.forEach((c) => { seen[c.region] = (seen[c.region] || 0) + 1; });
  list.innerHTML = top.map((c, n) => firesRowHtml(c, n, maxCount, seen[c.region] > 1)).join("");
  el.querySelector("#fires-src").textContent = `Джерело: ${firesInfo?.source_name ?? "NASA FIRMS"}. Площу пораховано за точками супутника, названо за найближчим містом.`;
  firesDrawFirst(top[0]);

  FS.motion.revealGroup(list.children, { step: 45, max: 420, duration: FS.motion.ms("--d-panel") });
  requestAnimationFrame(() => list.classList.add("is-in"));
}

registerPage("fires", renderFiresList);
