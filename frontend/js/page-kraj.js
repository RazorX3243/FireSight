// Сторінка «Мій край»: одне місце — ризик на тиждень, погода, найближчі пожежі, що робити.
// Адреса сторінки містить координати (#kraj/50.45,30.52,Київ), тому нею можна поділитися.
// Гілка C (DESIGN.md §8). Рух: цифра докручується, маркер шкали їде, стовпчики тижня ростуть,
// стрілка вітру довертається, точки пожеж розбігаються смугою відстаней.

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

// 1 точка, 2 точки, 5 точок, 21 точка.
function krajPlural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

const krajLevelNum = (score) => RISK_LEVELS.indexOf(riskLevel(score)) + 1;

function krajDayName(d, i, long = false) {
  if (i === 0) return long ? "сьогодні" : "Сьогодні";
  const date = new Date(d.date);
  return long ? `${WEEKDAYS[date.getDay()].toLowerCase()}, ${date.getDate()}` : `${WEEKDAYS[date.getDay()]} ${date.getDate()}`;
}

function krajSkeleton(el) {
  el.innerHTML = `
    <div class="split">
      <div class="split-text">
        <div class="kraj-head">
          <h1 id="kraj-name">Мій край</h1>
          <form class="kraj-search" id="kraj-form" autocomplete="off" role="search">
            <input id="kraj-q" class="field" type="search" placeholder="Ваше місто або село" aria-label="Місце">
            <button class="btn" type="submit">Показати</button>
            <ul id="kraj-results" class="search-results" hidden></ul>
          </form>
        </div>
        <div id="kraj-body" aria-live="polite"></div>
      </div>
      <div class="split-map"><div id="kraj-map" class="page-map"></div></div>
    </div>`;

  const form = el.querySelector("#kraj-form");
  const results = el.querySelector("#kraj-results");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = el.querySelector("#kraj-q").value.trim();
    if (q.length < 2) return;
    const btn = form.querySelector("button");
    btn.classList.add("is-loading");
    results.hidden = false;
    results.innerHTML = `<li class="empty">Шукаю…</li>`;
    try {
      const places = await getJson(`/api/search?q=${encodeURIComponent(q)}`);
      if (!places.length) { results.innerHTML = `<li class="empty">Нічого не знайдено. Спробуйте іншу назву.</li>`; return; }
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
      results.innerHTML = `<li class="empty">Пошук не відповідає: ${escapeHtml(err.message)}</li>`;
    } finally {
      btn.classList.remove("is-loading");
    }
  });
  document.addEventListener("click", (e) => { if (!form.contains(e.target)) results.hidden = true; });

  krajMap = makePageMap(el.querySelector("#kraj-map"));
  krajLayer = L.layerGroup().addTo(krajMap);
}

function krajLoadingHtml() {
  return `<span class="sr-only">Рахую ризик і шукаю пожежі поруч…</span>
    <div class="skeleton sk-score"></div>
    <div class="skeleton sk-scale"></div>
    <div class="sk-week">${"<span class='skeleton'></span>".repeat(7)}</div>
    <div class="loading-line"></div>`;
}

// Блок ризику: велика цифра (без кольору!), зразок рівня + цифра 1–5, шкала з маркером, тиждень.
function krajRiskHtml(risk, week, worst) {
  if (!risk) {
    return `<div class="kraj-error" role="alert">Не вдалося порахувати ризик для цього місця.<button type="button" class="btn-quiet" id="kraj-retry">Спробувати ще раз</button></div>`;
  }
  if (risk.sea) {
    return `<div class="empty-state"><b>Тут вода</b>Над морем ризик лісової пожежі не рахується. Оберіть місце на суходолі.</div>`;
  }
  const lv = krajLevelNum(risk.score);
  return `
    <section class="score" aria-label="Ризик пожежі">
      <div class="score-top">
        <b class="score-num" id="kraj-score" data-value="0">0</b>
        <div class="score-side">
          <div class="score-level"><span class="risk-swatch" id="kraj-swatch" data-level="${lv}"></span><span class="score-level-text"><span id="kraj-level">${lv} · ${riskLevel(risk.score).label}</span></span></div>
          <div class="score-when"><span id="kraj-when">сьогодні</span>, індекс 0–100 ${risk.stub ? `<span class="note-demo" title="Сервер ризику не відповів">приблизна оцінка</span>` : ""}</div>
        </div>
      </div>
      <div class="scale" aria-hidden="true">
        <div class="scale-bands">${RISK_LEVELS.map((_, i) => `<span class="risk-swatch" data-level="${i + 1}"></span>`).join("")}</div>
        <div class="scale-marker" id="kraj-marker"></div>
        <div class="scale-ticks"><span>0</span><span>20</span><span>40</span><span>60</span><span>80</span><span>100</span></div>
      </div>
    </section>
    ${week.length ? `
    <section class="kraj-block" aria-label="Ризик на 7 днів">
      <h2>Тиждень</h2>
      <ol class="week" id="kraj-week">${week.map((d, i) => `<li><button type="button" class="week-day" data-i="${i}" aria-pressed="${i === 0}" aria-label="${krajDayName(d, i)}: ${d.score}, ${riskLevel(d.score).label.toLowerCase()}">
          <span class="week-bar"><span class="risk-swatch" data-level="${krajLevelNum(d.score)}" style="--h:${Math.max(0.06, d.score / 100).toFixed(3)}"></span></span>
          <b>${d.score}</b><small>${krajDayName(d, i)}</small></button></li>`).join("")}</ol>
      ${worst ? (worst.score < 20 ? `<p class="lead week-note">Увесь тиждень ризик низький: найвищий бал ${worst.score} зі 100.</p>` : `<p class="lead week-note">Найнебезпечніший день: <b>${krajDayName(worst, week.indexOf(worst), true)}</b>, ${worst.score} з 100.</p>`) : ""}
    </section>` : ""}`;
}

function krajWeatherHtml(weather) {
  if (!weather) return `<section class="kraj-block"><h2>Погода зараз</h2><p class="muted">Погода зараз недоступна.</p></section>`;
  const windTo = weather.wind_direction == null ? null : (weather.wind_direction + 180) % 360;
  return `<section class="kraj-block kraj-weather" aria-label="Погода зараз">
    <h2>Погода зараз</h2>
    <div class="facts">
      <div><span>Повітря</span><b>${fmt(weather.temperature, "°", 0)}</b></div>
      <div><span>Вологість</span><b>${fmt(weather.humidity, "%")}</b></div>
      <div><span>Вітер, км/год</span><b>${windTo == null ? "" : `<span class="dial" aria-hidden="true"><span class="dial-needle" data-deg="${windTo}"></span></span>`}${fmt(weather.wind_speed, "")}</b><span>${weather.wind_direction == null ? "" : `дме ${compassFrom(weather.wind_direction)}`}</span></div>
    </div></section>`;
}

function krajNearHtml(near, place) {
  if (!near.length) {
    return `<section class="kraj-block"><h2>Пожежі в радіусі ${KRAJ_RADIUS_KM} км</h2>
      <div class="empty-state"><b>Поруч вогню не видно</b>За останню добу супутник не бачив вогню ближче ніж за ${KRAJ_RADIUS_KM} км.<a class="more-link" href="#">Подивитися на карті світу</a></div></section>`;
  }
  const top = near.slice(0, 6);
  return `<section class="kraj-block" aria-label="Пожежі поруч">
    <h2>Пожежі в радіусі ${KRAJ_RADIUS_KM} км</h2>
    <p class="lead">Супутник бачив <b>${near.length}</b> ${krajPlural(near.length, "точку", "точки", "точок")} вогню. Найближча за <b>${km1(near[0].d)} км</b> на ${compass(bearingDeg(place.lat, place.lon, near[0].f.lat, near[0].f.lon))}.</p>
    <div class="near-strip" id="kraj-strip" aria-hidden="true">
      <div class="near-strip-axis"></div>
      ${near.slice(0, 400).map(({ d, f }, i) => `<span class="near-strip-pt" style="--v:${(d / KRAJ_RADIUS_KM * 100).toFixed(2)};--delay:${Math.min(500, i * 4)}ms;--y:${((i * 37) % 11) - 5}px"><span class="fire-dot" data-class="${frpClass(f.frp) + 1}"></span></span>`).join("")}
      <span class="near-strip-home"></span>
      <div class="near-strip-ticks"><span>${escapeHtml(place.name)}</span><span>50 км</span><span>100 км</span><span>${KRAJ_RADIUS_KM} км</span></div>
    </div>
    <ul class="near-list" id="kraj-near">${top.map(({ i, d, f }) => `<li><button type="button" data-i="${i}">
      <span class="fire-dot" data-class="${frpClass(f.frp) + 1}"></span><span class="near-d">${km1(d)} км</span><span>на ${compass(bearingDeg(place.lat, place.lon, f.lat, f.lon))}</span><span class="near-meta">${f.frp.toFixed(0)} МВт · ${timeAgo(f.time)}</span>
    </button></li>`).join("")}</ul>
    ${near.length > top.length ? `<p class="muted" style="margin-top:var(--s-2)">Ще ${near.length - top.length} на карті поруч.</p>` : ""}
  </section>`;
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
  body.setAttribute("aria-busy", "true");
  body.innerHTML = krajLoadingHtml();
  krajMap.fitBounds(L.latLng(place.lat, place.lon).toBounds(KRAJ_RADIUS_KM * 2000), { padding: [10, 10] });

  const [risk, weather] = await Promise.all([
    fetchRisk(place.lat, place.lon).catch(() => null),
    getJson(`/api/weather?lat=${place.lat.toFixed(4)}&lon=${place.lon.toFixed(4)}`).catch(() => null),
    Promise.race([whenFiresReady(), new Promise((r) => setTimeout(r, 15000))]),
  ]);
  if (krajPlace !== place) return; // поки чекали, обрали інше місце

  // Пожежі в радіусі: лише «справжні» та «ймовірні» (сумнівні — ні).
  const near = [];
  if (fireLayer._clusters) {
    for (let i = 0; i < fireLayer._count; i++) {
      if (fireLayer._cat[i] === 2) continue;
      const row = fireLayer._rows[i];
      const fLat = row[fireLayer._field.lat], fLon = row[fireLayer._field.lon];
      if (Math.abs(fLat - place.lat) > 2 || Math.abs(fLon - place.lon) > 4) continue;
      const d = distanceKm(place.lat, place.lon, fLat, fLon);
      if (d <= KRAJ_RADIUS_KM) near.push({ i, d });
    }
    near.sort((a, b) => a.d - b.d);
    near.forEach((n) => { n.f = fireLayer.getFire(n.i); });
  }

  const score = risk && !risk.sea ? risk.score : null;
  const week = (risk && !risk.sea && risk.forecast) || [];
  const worst = week.reduce((a, d) => (!a || d.score > a.score ? d : a), null);

  body.removeAttribute("aria-busy");
  body.innerHTML = `
    ${krajRiskHtml(risk, week, worst)}
    ${krajWeatherHtml(weather)}
    ${fireLayer._clusters ? krajNearHtml(near, place) : `<section class="kraj-block"><h2>Пожежі поруч</h2><div class="kraj-error" role="alert">Дані про пожежі ще не завантажились.<button type="button" class="btn-quiet" id="kraj-retry">Спробувати ще раз</button></div></section>`}
    ${score == null ? "" : `<section class="kraj-block"><h2>Що робити зараз</h2>
      ${((steps) => steps.length > 1 ? `<ol class="kraj-steps">${steps.map((t) => `<li>${t}</li>`).join("")}</ol>` : `<p class="lead">${steps[0]}</p>`)(krajAdvice(Math.max(score, worst?.score ?? 0)))}
      <a class="more-link" href="#advice">Усі поради й екстрені номери ${FS.icon("external", "icon-sm")}</a></section>`}
    <div class="row-btns">
      <button type="button" class="btn" id="kraj-share">${FS.icon("share", "icon-sm")}Поділитися</button>
      <a class="btn-quiet" href="#" id="kraj-onmap">${FS.icon("pin", "icon-sm")}Відкрити на великій карті</a>
    </div>
    <p class="muted small" id="kraj-share-note" aria-live="polite"></p>`;

  krajAnimateIn(body, risk, week);
  krajDrawMap(place, near, body);

  body.querySelector("#kraj-retry")?.addEventListener("click", () => renderKraj(params));
  body.querySelector("#kraj-onmap").addEventListener("click", (e) => {
    e.preventDefault();
    goToPage("");
    setTimeout(() => { map.setView([place.lat, place.lon], 9); showPoint(place.lat, place.lon); }, 80);
  });
  body.querySelector("#kraj-share").addEventListener("click", async () => {
    const url = location.href;
    const text = score == null ? `FireSight: ${place.name}` : `Ризик пожежі в ${place.name}: ${score} з 100 (${riskLevel(score).label.toLowerCase()}). Пожеж за ${KRAJ_RADIUS_KM} км: ${near.length}.`;
    const note = body.querySelector("#kraj-share-note");
    try {
      if (navigator.share) await navigator.share({ title: "FireSight", text, url });
      else { await navigator.clipboard.writeText(`${text} ${url}`); note.textContent = "Посилання скопійовано."; }
    } catch { note.textContent = url; }
  });
}

// Поява: усе проступає сканом одним рухом, цифри й маркери доїжджають до значень.
function krajAnimateIn(body, risk, week) {
  FS.motion.revealGroup(body.querySelectorAll(":scope > section, :scope > .row-btns"), { step: 60, max: 420, duration: FS.motion.ms("--d-panel") });

  const scoreEl = body.querySelector("#kraj-score");
  if (scoreEl) {
    const setDay = (i, first = false) => {
      const d = i == null ? { score: risk.score } : week[i];
      const lv = krajLevelNum(d.score);
      FS.motion.countTo(scoreEl, d.score, { duration: first ? 700 : 400 });
      body.querySelector("#kraj-marker").style.setProperty("--v", d.score);
      body.querySelector("#kraj-swatch").dataset.level = lv;
      const lvEl = body.querySelector("#kraj-level");
      const txt = `${lv} · ${riskLevel(d.score).label}`;
      if (lvEl.textContent !== txt) {
        lvEl.textContent = txt;
        // рівень «перегортається»: нове слово виїжджає знизу
        if (!FS.motion.reduced) lvEl.animate([{ transform: "translateY(100%)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: FS.motion.ms("--d-base"), easing: FS.motion.ease("--ease-out") });
      }
      body.querySelector("#kraj-when").textContent = i == null ? "сьогодні" : krajDayName(d, i, true);
    };
    // маркер стартує з нуля, щоб було видно, як він їде
    requestAnimationFrame(() => requestAnimationFrame(() => setDay(week.length ? 0 : null, true)));

    body.querySelectorAll(".week-day").forEach((b, n, all) => {
      const delays = FS.motion.stagger(all, { step: 45, max: 420 });
      b.style.setProperty("--delay", `${delays[n] + 120}ms`);
      b.classList.add("is-growing");
      b.addEventListener("click", () => {
        all.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        setDay(+b.dataset.i);
      });
    });
    // стрілки ← → по днях тижня
    body.querySelector("#kraj-week")?.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const days = [...body.querySelectorAll(".week-day")];
      const cur = days.findIndex((x) => x.getAttribute("aria-pressed") === "true");
      const next = days[Math.max(0, Math.min(days.length - 1, cur + (e.key === "ArrowRight" ? 1 : -1)))];
      next.focus(); next.click(); e.preventDefault();
    });
  }

  const needle = body.querySelector(".dial-needle");
  if (needle) requestAnimationFrame(() => requestAnimationFrame(() => needle.style.setProperty("--deg", `${needle.dataset.deg}deg`)));

  const strip = body.querySelector("#kraj-strip");
  if (strip) requestAnimationFrame(() => strip.classList.add("is-in"));
}

// Карта: місце, кола 50/100/150 км, точні точки пожеж; рядок списку веде до точки.
function krajDrawMap(place, near, body) {
  krajLayer.clearLayers();
  const renderer = L.canvas({ padding: 0.3 });
  const ring = FS.color("on-ink");
  for (const r of [50, 100, 150]) {
    L.circle([place.lat, place.lon], { radius: r * 1000, color: ring, opacity: 0.85, weight: 1, dashArray: "4 6", fill: false, interactive: false }).addTo(krajLayer);
  }
  L.marker([place.lat, place.lon], { icon: L.divIcon({ className: "place-pin", iconSize: [0, 0] }), interactive: false }).addTo(krajLayer);
  const markers = {};
  for (const { i, f } of near) markers[i] = firePointMarker(f, renderer).addTo(krajLayer);
  krajMap.fitBounds(L.latLng(place.lat, place.lon).toBounds(KRAJ_RADIUS_KM * 2000), { padding: [10, 10] });

  body.querySelectorAll("#kraj-near button").forEach((b) => b.addEventListener("click", () => {
    const m = markers[b.dataset.i];
    if (!m) return;
    krajMap.flyTo(m.getLatLng(), 12, { duration: FS.motion.reduced ? 0 : 1 });
    krajMap.once("moveend", () => m.openPopup());
    if (window.matchMedia("(max-width: 800px)").matches) window.scrollTo({ top: 0, behavior: FS.motion.reduced ? "auto" : "smooth" });
  }));
}

registerPage("kraj", renderKraj);
