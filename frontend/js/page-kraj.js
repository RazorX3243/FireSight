// Сторінка «Мій край»: одне місце — ризик на тиждень, погода, найближчі пожежі, що робити.
// Адреса сторінки містить координати (#kraj/50.45,30.52,Київ), тому нею можна поділитися.

const KRAJ_RADIUS_KM = 150;
const KRAJ_DEFAULT = { lat: 50.45, lon: 30.52, name: "Київ" };

let krajMap = null;
let krajLayer = null;
let krajPlace = null;

function krajAdvice(score) {
  if (score >= 80) return ["Будь-яка іскра може стати великою пожежею.", "Не заходьте в ліс без потреби, не паліть нічого надворі.", "Тримайте документи й тривожну валізу біля виходу.", "Стежте за повідомленнями ДСНС і будьте готові виїхати."];
  if (score >= 60) return ["Вогонь у лісі й біля нього заборонений.", "Не паліть траву і сміття, навіть невеликими купками.", "Знайте два шляхи виїзду з населеного пункту."];
  if (score >= 40) return ["Не розпалюйте багаття в лісі та на сухій траві.", "Гасіть недопалки, не залишайте скло в лісі.", "Приберіть сухе листя й хмиз біля будинку."];
  if (score >= 20) return ["Багаття тільки в обладнаних місцях.", "Заливайте вогнище водою до кінця."];
  return ["Ризик низький. Звичайних правил безпеки досить."];
}

function krajSkeleton(el) {
  el.innerHTML = `
    <div class="split">
      <div class="split-text">
        <div class="kicker">Мій край</div>
        <h1 id="kraj-name">—</h1>
        <form class="kraj-search" id="kraj-form" autocomplete="off">
          <input id="kraj-q" type="search" placeholder="Ваше місто або село" aria-label="Місце">
          <button type="submit">Показати</button>
          <ul id="kraj-results" class="search-results" hidden></ul>
        </form>
        <div id="kraj-body"><p class="muted">Завантаження…</p></div>
      </div>
      <div class="split-map"><div id="kraj-map" class="page-map"></div></div>
    </div>`;

  const form = el.querySelector("#kraj-form");
  const results = el.querySelector("#kraj-results");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = el.querySelector("#kraj-q").value.trim();
    if (q.length < 2) return;
    results.hidden = false;
    results.innerHTML = `<li class="empty">Пошук…</li>`;
    try {
      const places = await getJson(`/api/search?q=${encodeURIComponent(q)}`);
      if (!places.length) { results.innerHTML = `<li class="empty">Нічого не знайдено</li>`; return; }
      results.innerHTML = "";
      places.forEach((p) => {
        const li = document.createElement("li");
        li.textContent = p.name;
        li.addEventListener("click", () => {
          results.hidden = true;
          goToPage(`kraj/${(+p.lat).toFixed(4)},${(+p.lon).toFixed(4)},${p.name.split(",")[0]}`);
        });
        results.appendChild(li);
      });
    } catch (err) {
      results.innerHTML = `<li class="empty">Помилка пошуку: ${escapeHtml(err.message)}</li>`;
    }
  });

  krajMap = makePageMap(el.querySelector("#kraj-map"));
  krajLayer = L.layerGroup().addTo(krajMap);
}

async function renderKraj(params) {
  const el = pageSection("kraj");
  if (!krajMap) krajSkeleton(el);
  setTimeout(() => krajMap.invalidateSize(), 50);

  const [lat, lon, ...nameParts] = (params[0] || "").split(",");
  krajPlace = Number.isFinite(+lat) && lat !== "" && Number.isFinite(+lon)
    ? { lat: +lat, lon: +lon, name: nameParts.join(",") || `${(+lat).toFixed(2)}°, ${(+lon).toFixed(2)}°` }
    : KRAJ_DEFAULT;
  const place = krajPlace;
  el.querySelector("#kraj-name").textContent = place.name;
  const body = el.querySelector("#kraj-body");
  body.innerHTML = `<p class="muted">Рахую ризик і шукаю пожежі поруч…</p>`;

  const [risk, weather] = await Promise.all([
    fetchRisk(place.lat, place.lon).catch(() => null),
    getJson(`/api/weather?lat=${place.lat.toFixed(4)}&lon=${place.lon.toFixed(4)}`).catch(() => null),
    whenFiresReady(),
  ]);
  if (krajPlace !== place) return; // поки чекали, обрали інше місце

  // Пожежі в радіусі: лише «справжні» та «ймовірні» (сумнівні — ні).
  const near = [];
  for (let i = 0; i < fireLayer._count; i++) {
    if (fireLayer._cat[i] === 2) continue;
    const row = fireLayer._rows[i];
    const fLat = row[fireLayer._field.lat], fLon = row[fireLayer._field.lon];
    if (Math.abs(fLat - place.lat) > 2 || Math.abs(fLon - place.lon) > 4) continue;
    const d = distanceKm(place.lat, place.lon, fLat, fLon);
    if (d <= KRAJ_RADIUS_KM) near.push({ i, d });
  }
  near.sort((a, b) => a.d - b.d);

  const score = risk && !risk.sea ? risk.score : null;
  const level = score == null ? null : riskLevel(score);
  const week = risk?.forecast || [];
  const worst = week.reduce((a, d) => (!a || d.score > a.score ? d : a), null);
  const windTo = weather?.wind_direction == null ? null : (weather.wind_direction + 180) % 360;

  body.innerHTML = `
    ${score == null ? `<p class="muted">Над водою ризик не рахується. Оберіть місце на суходолі.</p>` : `
    <div class="big-score">
      <b style="color:${level.color}">${score}</b>
      <div><div class="big-level">${level.label} ризик</div><div class="muted">індекс 0–100, сьогодні${risk.stub ? " · демо-дані" : ""}</div></div>
    </div>
    <div class="week">${week.map((d, i) => {
      const lv = riskLevel(d.score);
      const date = new Date(d.date);
      return `<div class="week-day ${d === worst ? "is-worst" : ""}"><small>${i === 0 ? "Сьогодні" : WEEKDAYS[date.getDay()] + " " + date.getDate()}</small><i style="height:${Math.max(8, d.score)}%;background:${lv.color}"></i><b>${d.score}</b></div>`;
    }).join("")}</div>
    ${worst ? `<p class="lead">Найнебезпечніший день — <b>${worst === week[0] ? "сьогодні" : WEEKDAYS[new Date(worst.date).getDay()].toLowerCase() + ", " + new Date(worst.date).getDate()}</b> (${worst.score}).</p>` : ""}`}

    ${weather ? `<div class="facts">
      <div><span>Повітря</span><b>${fmt(weather.temperature, "°", 0)}</b></div>
      <div><span>Вологість</span><b>${fmt(weather.humidity, "%")}</b></div>
      <div><span>Вітер</span><b><span class="wind-arrow" style="transform:rotate(${windTo ?? 0}deg)">↑</span> ${fmt(weather.wind_speed, "")}</b><span>км/год, ${weather.wind_direction == null ? "" : "з " + compass(weather.wind_direction)}</span></div>
    </div>` : ""}

    <h2>Пожежі в радіусі ${KRAJ_RADIUS_KM} км</h2>
    ${near.length ? `<p class="lead">Супутник бачив <b>${near.length}</b> ${near.length === 1 ? "точку" : near.length < 5 ? "точки" : "точок"} вогню. Найближча — за <b>${near[0].d.toFixed(1)} км</b>.</p>
      <ul class="near-list">${near.slice(0, 6).map(({ i, d }) => {
        const f = fireLayer.getFire(i);
        const cls = FRP_CLASSES[frpClass(f.frp)];
        return `<li data-i="${i}"><span class="dot" style="background:${cls.color}"></span><b>${d.toFixed(1)} км</b><span>${compass(bearingDeg(place.lat, place.lon, f.lat, f.lon))}</span><span class="muted">${f.frp.toFixed(0)} МВт · ${timeAgo(f.time)}</span></li>`;
      }).join("")}</ul>`
      : `<p class="lead">За останню добу супутник не бачив вогню ближче ніж за ${KRAJ_RADIUS_KM} км.</p>`}

    ${score == null ? "" : `<h2>Що робити зараз</h2><ol class="steps">${krajAdvice(Math.max(score, worst?.score ?? 0)).map((t) => `<li>${t}</li>`).join("")}</ol>`}

    <div class="row-btns">
      <button type="button" class="btn-main" id="kraj-share">Поділитися</button>
      <a class="btn-ghost" href="#" id="kraj-onmap">Відкрити на великій карті</a>
    </div>
    <p class="muted small" id="kraj-share-note"></p>`;

  // Карта: місце, кола 50/100/150 км, точні точки пожеж.
  krajLayer.clearLayers();
  const renderer = L.canvas({ padding: 0.3 });
  for (const r of [50, 100, 150]) {
    L.circle([place.lat, place.lon], { radius: r * 1000, color: "#fff", weight: 1, dashArray: "4 6", fill: false, interactive: false }).addTo(krajLayer);
  }
  L.marker([place.lat, place.lon], { icon: L.divIcon({ className: "place-pin", iconSize: [0, 0] }), interactive: false }).addTo(krajLayer);
  const markers = {};
  for (const { i } of near) markers[i] = firePointMarker(fireLayer.getFire(i), renderer).addTo(krajLayer);
  krajMap.fitBounds(L.latLng(place.lat, place.lon).toBounds(KRAJ_RADIUS_KM * 2000), { padding: [10, 10] });

  body.querySelectorAll(".near-list li").forEach((li) => li.addEventListener("click", () => {
    const m = markers[li.dataset.i];
    krajMap.flyTo(m.getLatLng(), 12, { duration: 1 });
    krajMap.once("moveend", () => m.openPopup());
  }));
  body.querySelector("#kraj-onmap").addEventListener("click", (e) => {
    e.preventDefault();
    goToPage("");
    setTimeout(() => { map.setView([place.lat, place.lon], 9); showPoint(place.lat, place.lon); }, 80);
  });
  body.querySelector("#kraj-share").addEventListener("click", async () => {
    const url = location.href;
    const text = score == null ? `FireSight: ${place.name}` : `Ризик пожежі в ${place.name}: ${score} (${level.label.toLowerCase()}). Пожеж за ${KRAJ_RADIUS_KM} км: ${near.length}.`;
    const note = body.querySelector("#kraj-share-note");
    try {
      if (navigator.share) await navigator.share({ title: "FireSight", text, url });
      else { await navigator.clipboard.writeText(`${text} ${url}`); note.textContent = "Посилання скопійовано."; }
    } catch { note.textContent = url; }
  });
}

registerPage("kraj", renderKraj);
