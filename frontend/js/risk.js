// Панель «Ризик пожежі»: після кліку по карті або по пожежі показує індекс 0–100, рівень 1–5, чинники і тиждень.
//
// Мова панелі (DESIGN.md §2.3, §6 п. 6–7):
// - велике число без кольору; рівень — зразок зі штриховкою + цифра + назва;
// - шкала з п'яти відрізків, маркер їде з --ease-in-out, цифра рівня «перегортається»;
// - 7 днів — стовпчики-зразки, що ростуть від основи з нерівним stagger; вибраний день піднімається;
// - вибір дня (тут, на графіку, або повзунком на карті) міняє велике число, шкалу і лісок угорі.
// Каркас панелі будується один раз, далі лише оновлюються значення — тому все може плавно переходити.

const riskPanel = document.getElementById("risk-panel");
let riskRequestId = 0;  // щоб відповідь на старий клік не перезаписала новішу
let riskData = null;    // останні дані (нормалізовані)
let riskPoint = null;   // { lat, lon } — для «Спробувати ще»
let riskView = null;    // посилання на вузли каркаса
let riskForest = null;  // 3D-лісок (js/risk-3d.js)

// Модулі 3D (risk-3d.js, sim-3d.js) підключаються лише тоді, коли вперше потрібні.
const scriptsLoading = new Map();
function loadScriptOnce(src) {
  if (!scriptsLoading.has(src)) {
    scriptsLoading.set(src, new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`Не завантажився ${src}`));
      document.head.appendChild(s);
    }));
  }
  return scriptsLoading.get(src);
}

const WEEKDAYS = ["Нд", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const RISK_EDGES = [0, 20, 40, 60, 80, 100];

function riskHead(extra = "") {
  return `<div class="bp-head"><h2>Ризик пожежі</h2>${extra}</div>`;
}

function renderRiskEmpty() {
  riskView = null;
  riskPanel.classList.remove("is-busy");
  riskPanel.innerHTML = `${riskHead()}
    <div class="bp-body"><div class="empty-state">
      <b>Оберіть точку на карті</b>
      Покажемо індекс ризику пожежі від 0 до 100, чому він такий і як зміниться за тиждень.
    </div></div>`;
}

function renderRiskSkeleton() {
  riskView = null;
  riskPanel.innerHTML = `${riskHead()}
    <div class="bp-body" aria-busy="true"><div class="rp-skel" aria-label="Рахуємо ризик">
      <div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>
    </div></div>`;
}

function renderRiskMessage(title, text, retry = false) {
  riskView = null;
  riskPanel.classList.remove("is-busy");
  riskPanel.innerHTML = `${riskHead()}
    <div class="bp-body"><div class="empty-state">
      <b>${escapeHtml(title)}</b>${escapeHtml(text)}
      ${retry ? `<button type="button" class="btn-quiet bp-retry" data-action="retry">Спробувати ще</button>` : ""}
    </div></div>`;
  FS.motion.scanIn(riskPanel.querySelector(".bp-body"));
}

// ---------- каркас ----------

function buildRiskView() {
  const segments = RISK_LEVELS.map((l, i) => `<span class="risk-swatch" data-level="${i + 1}"></span>`).join("");
  const ticks = RISK_EDGES.map((v) => `<span style="left:${v}%">${v}</span>`).join("");
  const factors = RISK_FACTORS.map((f) => `
    <li class="rp-factor" data-key="${f.key}">
      <span>${f.label}</span><span class="rp-factor-value">—</span>
      <span class="rp-factor-bar"><span></span></span>
    </li>`).join("");
  const guides = RISK_EDGES.slice(1, -1).map((v) => `<i style="top:${100 - v}%"></i>`).join("");
  const days = Array.from({ length: FORECAST_DAYS }, (_, i) => `
    <button type="button" class="rp-day" data-day="${i}" aria-pressed="false">
      <span class="rp-day-val">—</span>
      <span class="rp-day-col"><span class="risk-swatch" data-level="1"></span></span>
      <span class="rp-day-name"></span><span class="rp-day-date"></span>
    </button>`).join("");

  riskPanel.innerHTML = `${riskHead(`<span class="note-demo" hidden title="Сервер не відповів на /api/risk. Температура, вологість і вітер справжні, решта вигадана.">демо-дані</span>`)}
    <div class="bp-body">
      <div class="bp-stage rp-forest" aria-hidden="true"></div>
      <div class="rp-hero">
        <div class="rp-score"><span class="rp-score-num">0</span><span class="rp-score-of">/100</span></div>
        <div class="rp-level">
          <div class="rp-level-row"><span class="risk-swatch" data-level="1"></span>рівень <span class="rp-digit"><span>1</span></span> з 5</div>
          <div class="rp-level-label">—</div>
        </div>
      </div>
      <div class="rp-when" aria-live="polite"></div>
      <div class="rp-scale" role="img">${segments}<div class="rp-marker-track"><span class="rp-marker"></span></div></div>
      <div class="rp-ticks">${ticks}</div>
      <p class="muted small rp-fwi" hidden></p>
      <div class="bp-sub">Чому так <small>зараз у точці</small></div>
      <ul class="rp-factors">${factors}</ul>
      <div class="bp-sub">7 днів <small>клік — показати день на карті</small></div>
      <div class="rp-week" role="group" aria-label="Прогноз ризику на 7 днів"><div class="rp-week-guides">${guides}</div>${days}</div>
      <p class="muted small rp-week-hint" hidden></p>
    </div>`;

  const q = (s) => riskPanel.querySelector(s);
  riskView = {
    demo: q(".note-demo"),
    forestBox: q(".rp-forest"),
    score: q(".rp-score-num"),
    swatch: q(".rp-level-row .risk-swatch"),
    digit: q(".rp-digit"),
    label: q(".rp-level-label"),
    when: q(".rp-when"),
    scale: q(".rp-scale"),
    segments: [...riskPanel.querySelectorAll(".rp-scale .risk-swatch")],
    marker: q(".rp-marker-track"),
    fwi: q(".rp-fwi"),
    factors: [...riskPanel.querySelectorAll(".rp-factor")],
    days: [...riskPanel.querySelectorAll(".rp-day")],
    weekHint: q(".rp-week-hint"),
    level: 0,
  };

  // 3D-лісок вантажиться лише тут, живе весь час, а між кліками переїжджає в нову панель.
  const box = riskView.forestBox;
  loadScriptOnce("js/risk-3d.js").then(() => {
    if (!box.isConnected) return;
    riskForest ??= FS.riskForest();
    riskForest.mount(box);
    if (riskData) riskForest.setScore(riskShownDay().score);
  }, () => box.remove());
  FS.motion.scanIn(riskPanel.querySelector(".bp-body"), { duration: FS.motion.ms("--d-panel") });
}

// ---------- оновлення значень ----------

// Цифра рівня «перегортається»: стара йде вгору (або вниз), нова приходить з протилежного боку.
function flipDigit(box, value, direction) {
  const old = box.querySelector("span:last-child");
  if (old && old.textContent === String(value)) return;
  const next = document.createElement("span");
  next.textContent = value;
  box.appendChild(next);
  if (!old || FS.motion.reduced || !direction) { box.replaceChildren(next); return; }
  const d = direction > 0 ? 100 : -100;
  const opts = { duration: FS.motion.ms("--d-panel"), easing: FS.motion.ease("--ease-in-out"), fill: "both" };
  old.animate([{ transform: "translateY(0)", opacity: 1 }, { transform: `translateY(${-d}%)`, opacity: 0 }], opts)
    .finished.then(() => old.remove(), () => {});
  next.animate([{ transform: `translateY(${d}%)`, opacity: 0 }, { transform: "translateY(0)", opacity: 1 }], opts);
}

function dayLabel(index, date) {
  const d = new Date(`${date}T00:00:00`);
  if (index === 0) return { short: "Сьог.", long: "сьогодні" };
  const long = d.toLocaleDateString("uk-UA", { weekday: "long", day: "numeric", month: "long" });
  return { short: WEEKDAYS[d.getDay()], long };
}

// Що показує «герой» панелі: вибраний день прогнозу або «зараз».
function riskShownDay() {
  const day = getForecastDay();
  const f = riskData.forecast[day];
  if (day > 0 && f) return { score: f.score, level: riskLevelByKey(f.level, f.score), label: f.label, day, date: f.date };
  return { score: riskData.score, level: riskLevelByKey(riskData.level, riskData.score), label: riskData.label, day: 0, date: riskData.forecast[0]?.date };
}

function updateRiskHero() {
  if (!riskView || !riskData) return;
  const v = riskView;
  const shown = riskShownDay();
  const n = riskLevelNumber(shown.level);
  FS.motion.countTo(v.score, shown.score);
  v.swatch.dataset.level = n;
  flipDigit(v.digit, n, v.level ? Math.sign(n - v.level) : 0);
  v.level = n;
  v.label.textContent = shown.label || shown.level.label;
  v.when.innerHTML = shown.day === 0
    ? `<b>Зараз</b> · ${riskData.lat.toFixed(2)}°, ${riskData.lon.toFixed(2)}°`
    : `<b>Прогноз на ${escapeHtml(dayLabel(shown.day, shown.date).long)}</b>`;
  v.scale.setAttribute("aria-label", `Індекс ${shown.score} зі 100, рівень ${n} з 5: ${shown.level.label}`);
  v.segments.forEach((s, i) => s.classList.toggle("is-on", i + 1 === n));
  v.marker.style.transform = `translateX(${shown.score}%)`;
  riskForest?.setScore(shown.score);
}

function updateRiskView(risk) {
  const v = riskView;
  v.demo.hidden = !risk.stub;

  if (risk.fwi) {
    v.fwi.hidden = false;
    v.fwi.textContent = `Канадський індекс FWI: ${risk.fwi.fwi}. Враховує лише погоду, не рослинність.`;
    v.fwi.title = `FFMC ${risk.fwi.ffmc} · DMC ${risk.fwi.dmc} · DC ${risk.fwi.dc} · ISI ${risk.fwi.isi} · BUI ${risk.fwi.bui}`;
  } else v.fwi.hidden = true;

  // Чинники: смужки дорісають по черзі.
  const delays = FS.motion.stagger(v.factors, { step: 30, max: 160 });
  v.factors.forEach((row, i) => {
    const f = RISK_FACTORS[i];
    const value = risk.factors?.[f.key];
    const impact = value == null ? 0 : f.impact(value);
    row.querySelector(".rp-factor-value").textContent =
      f.key === "days_without_rain" && risk.factors?.days_without_rain_capped ? `${value}+` : fmt(value, f.unit, f.digits);
    row.title = `Наскільки цей чинник підвищує ризик: ${Math.round(impact * 100)}%`;
    const bar = row.querySelector(".rp-factor-bar > span");
    bar.style.transitionDelay = `${delays[i]}ms`;
    bar.style.transform = `scaleX(${impact.toFixed(3)})`;
  });

  // Тиждень: стовпчики ростуть від основи з нерівним stagger (з нуля або від попередньої точки).
  const forecast = risk.forecast || [];
  const dayDelays = FS.motion.stagger(v.days, { step: 34, max: 240 });
  v.days.forEach((btn, i) => {
    const f = forecast[i];
    btn.hidden = !f;
    if (!f) return;
    const level = riskLevelByKey(f.level, f.score);
    const n = riskLevelNumber(level);
    const { short, long } = dayLabel(i, f.date);
    btn.querySelector(".rp-day-val").textContent = f.score;
    btn.querySelector(".rp-day-name").textContent = short;
    btn.querySelector(".rp-day-date").textContent = new Date(`${f.date}T00:00:00`).getDate();
    btn.setAttribute("aria-label", `${long}: ${f.score} зі 100, рівень ${n} з 5, ${level.label.toLowerCase()}`);
    const bar = btn.querySelector(".risk-swatch");
    bar.dataset.level = n;
    bar.style.transitionDelay = `${dayDelays[i]}ms`;
    bar.style.transform = `scaleY(${Math.max(0.03, f.score / 100).toFixed(3)})`;
  });
  v.weekHint.hidden = forecast.length > 0;
  v.weekHint.textContent = forecast.length ? "" : "Прогнозу для цієї точки немає.";
  highlightRiskDay(getForecastDay());
  updateRiskHero();
}

function highlightRiskDay(day) {
  riskView?.days.forEach((btn, i) => btn.setAttribute("aria-pressed", String(i === day)));
}

onForecastDayChange((day) => {
  highlightRiskDay(day);
  updateRiskHero();
});

// ---------- події ----------

riskPanel.addEventListener("click", (event) => {
  const day = event.target.closest(".rp-day");
  if (day) return setForecastDay(day.dataset.day);
  if (event.target.closest('[data-action="retry"]') && riskPoint) loadRisk(riskPoint.lat, riskPoint.lon);
});

// Стрілки ліворуч/праворуч — між днями тижня.
riskPanel.addEventListener("keydown", (event) => {
  if (!event.target.closest(".rp-day") || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const last = (riskData?.forecast.length || FORECAST_DAYS) - 1;
  const cur = getForecastDay();
  const next = event.key === "Home" ? 0 : event.key === "End" ? last : Math.max(0, Math.min(last, cur + (event.key === "ArrowLeft" ? -1 : 1)));
  setForecastDay(next);
  riskView?.days[next]?.focus();
});

async function loadRisk(lat, lon) {
  const requestId = ++riskRequestId;
  riskPoint = { lat, lon };
  // Є дані — лишаємо їх приглушеними, поки летить новий запит (без стрибка розмітки). Немає — скелет.
  if (riskView) riskPanel.classList.add("is-busy");
  else renderRiskSkeleton();
  try {
    const risk = await fetchRisk(lat, lon);
    if (requestId !== riskRequestId) return;
    riskPanel.classList.remove("is-busy");
    if (risk.sea) {
      riskData = null;
      return renderRiskMessage("Тут море", "Ризику лісової пожежі немає. Оберіть точку на суходолі.");
    }
    const fresh = !riskView;
    if (fresh) buildRiskView();
    riskData = risk;
    // Новий каркас: дати браузеру намалювати «нульовий» стан, щоб стовпчики й смужки виросли.
    if (fresh) requestAnimationFrame(() => requestAnimationFrame(() => { if (riskData === risk) updateRiskView(risk); }));
    else updateRiskView(risk);
  } catch (err) {
    if (requestId !== riskRequestId) return;
    riskData = null;
    renderRiskMessage("Не вдалося отримати ризик", err.message, true);
  }
}

// Точку обирає weather.js (клік по карті або по пожежі), тут лише слухаємо.
onPointSelected(({ lat, lon }) => loadRisk(lat, lon));

renderRiskEmpty();
