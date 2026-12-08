// Вибраний день прогнозу: 0 — сьогодні, 1…6 — наступні дні.
//
// Один спільний стан для всього застосунку: повзунок на карті, шар ризику і графік у панелі ризику.
// Хто хоче знати про зміну дня — підписується:
//   onForecastDayChange((day) => { ... });
// Хто хоче змінити день — викликає setForecastDay(day).

const FORECAST_DAYS = 7;            // сьогодні + 6 днів
const FORECAST_PLAY_INTERVAL = 1200; // мс на один день під час «програти тиждень»

let forecastDay = 0;
const forecastListeners = [];

function getForecastDay() { return forecastDay; }

function setForecastDay(day) {
  day = Math.max(0, Math.min(FORECAST_DAYS - 1, Math.round(Number(day) || 0)));
  if (day === forecastDay) return;
  forecastDay = day;
  for (const listener of forecastListeners) listener(day);
}

function onForecastDayChange(listener) { forecastListeners.push(listener); }

// Дата для дня прогнозу (за часом комп'ютера користувача).
function forecastDate(day) {
  const date = new Date();
  date.setDate(date.getDate() + day);
  return date;
}

function forecastShortLabel(day) {
  if (day === 0) return "Сьог.";
  const name = forecastDate(day).toLocaleDateString("uk-UA", { weekday: "short" });
  return name.charAt(0).toUpperCase() + name.slice(1); // «пт» → «Пт», як на графіку в панелі
}

function forecastLongLabel(day) {
  const date = forecastDate(day).toLocaleDateString("uk-UA", { weekday: "long", day: "numeric", month: "long" });
  return day === 0 ? `Сьогодні, ${date}` : date.charAt(0).toUpperCase() + date.slice(1);
}

// ---------- повзунок на карті ----------

// Повзунок показується разом із шаром ризику (його додає і прибирає risk-layer.js).
// Йому потрібно знати, коли шар домалював новий день, щоб «програвання» не бігло попереду картинки:
// для цього шар передає функцію whenReady(day) → Promise.
// «Програти тиждень» — як кіно: у світлому кадрі біжить смужка рівно за час показу дня, шар перехресно згасає.
let forecastPlaying = false;

const ForecastControl = L.Control.extend({
  options: { position: "bottomleft", whenReady: null },

  onAdd() {
    const box = L.DomUtil.create("div", "forecast-control");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Прогноз ризику на 7 днів");
    // Тиждень як кіноплівка: сім кадрів-днів, світлий кадр їде до вибраного дня.
    // Якщо на карті обрано точку, під датою — зразок рівня ризику в ній на цей день.
    const ticks = Array.from({ length: FORECAST_DAYS }, (_, day) =>
      `<button type="button" class="fc-tick" data-day="${day}" aria-pressed="false" aria-label="${forecastLongLabel(day)}">
         <span class="fc-wd">${forecastShortLabel(day)}</span><span class="fc-num">${forecastDate(day).getDate()}</span><span class="fc-risk"></span>
       </button>`).join("");
    box.innerHTML = `
      <div class="fc-head">
        <button type="button" class="fc-play"></button>
        <div class="fc-label" aria-live="polite"><span></span></div>
        <span class="fc-where"></span>
      </div>
      <div class="fc-strip"><div class="fc-frame"><i></i></div>${ticks}</div>`;

    this.playButton = box.querySelector(".fc-play");
    this.label = box.querySelector(".fc-label");
    this.frame = box.querySelector(".fc-frame");
    this.fill = box.querySelector(".fc-frame > i");
    this.where = box.querySelector(".fc-where");
    this.tickButtons = [...box.querySelectorAll(".fc-tick")];
    this.shownDay = null;
    window.fsForecastPaintRisk = () => this.paintRisk();

    for (const tick of this.tickButtons) {
      tick.addEventListener("click", () => { this.stop(); setForecastDay(tick.dataset.day); });
    }
    box.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight"].includes(e.key) || !e.target.closest(".fc-tick")) return;
      e.preventDefault();
      this.stop();
      setForecastDay(forecastDay + (e.key === "ArrowLeft" ? -1 : 1));
      this.tickButtons[forecastDay].focus();
    });
    this.playButton.addEventListener("click", () => (this.playing ? this.stop() : this.play()));

    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    this.onDayChange = (day) => this.refresh(day);
    forecastListeners.push(this.onDayChange);
    this.refreshPlay();
    this.refresh(forecastDay);
    this.paintRisk();
    return box;
  },

  onRemove() {
    this.stop();
    const i = forecastListeners.indexOf(this.onDayChange);
    if (i >= 0) forecastListeners.splice(i, 1);
    if (window.fsForecastPaintRisk) window.fsForecastPaintRisk = null;
  },

  // Рівень ризику в обраній точці на кожен день (з панелі ризику), інакше — нічого.
  paintRisk() {
    if (!this.tickButtons) return;
    const data = typeof riskData !== "undefined" ? riskData : null;
    this.where.textContent = data ? "ризик у точці" : "";
    this.tickButtons.forEach((tick, i) => {
      const slot = tick.querySelector(".fc-risk");
      const f = data?.forecast?.[i];
      const score = i === 0 && data ? data.score : f?.score;
      if (score == null) { slot.replaceChildren(); return; }
      const lvl = riskLevelNumber(riskLevelByKey(i === 0 ? data.level : f.level, score));
      slot.innerHTML = `<span class="risk-swatch" data-level="${lvl}" title="Рівень ${lvl} з 5"></span>`;
    });
  },

  refresh(day) {
    this.tickButtons.forEach((tick, i) => {
      tick.setAttribute("aria-pressed", String(i === day));
      tick.classList.toggle("is-past", i < day);
    });
    // Світлий кадр переїжджає на вибраний день (--ease-in-out); смужка в ньому — час показу дня під час програвання.
    this.frame.style.transform = `translateX(${day * 100}%)`;
    if (!this.playing) { this.fill.style.transition = "none"; this.fill.style.transform = "scaleX(0)"; }
    this.setLabel(day);
  },

  // Підпис дня змінюється коротким зсувом: новий приходить знизу, старий іде вгору.
  setLabel(day) {
    const text = forecastLongLabel(day);
    const old = this.label.lastElementChild;
    if (old && old.textContent === text) return;
    const next = document.createElement("span");
    next.textContent = text;
    this.label.appendChild(next);
    const dir = this.shownDay == null ? 0 : Math.sign(day - this.shownDay);
    this.shownDay = day;
    if (!old || !dir || FS.motion.reduced) { this.label.replaceChildren(next); return; }
    const opts = { duration: FS.motion.ms("--d-base"), easing: FS.motion.ease("--ease-out"), fill: "both" };
    old.animate([{ transform: "none", opacity: 1 }, { transform: `translateY(${-60 * dir}%)`, opacity: 0 }], opts)
      .finished.then(() => old.remove(), () => {});
    next.animate([{ transform: `translateY(${60 * dir}%)`, opacity: 0 }, { transform: "none", opacity: 1 }], opts);
  },

  refreshPlay() {
    if (!this.playButton) return;
    const label = this.playing ? "Пауза" : "Програти тиждень";
    this.playButton.innerHTML = FS.icon(this.playing ? "pause" : "play");
    this.playButton.title = label;
    this.playButton.setAttribute("aria-label", label);
  },

  // «Програти тиждень»: від поточного дня (або з сьогодні, якщо вже стоїмо на останньому) до кінця тижня.
  async play() {
    const run = (this.playRun || 0) + 1;
    this.playRun = run;
    this.playing = forecastPlaying = true;
    this.refreshPlay();
    if (forecastDay === FORECAST_DAYS - 1) setForecastDay(0);

    const whenReady = this.options.whenReady || (() => Promise.resolve());
    while (this.playRun === run) {
      // Шкала біжить до наступного дня рівно за час показу (linear), як таймлайн у плеєрі.
      if (!FS.motion.reduced) {
        this.fill.style.transition = "none";
        this.fill.style.transform = "scaleX(0)";
        void this.fill.offsetWidth;
        this.fill.style.transition = `transform ${FORECAST_PLAY_INTERVAL}ms linear`;
        this.fill.style.transform = "scaleX(1)";
      }
      // Чекаємо і паузу, і поки шар домалює поточний день, — що довше.
      await Promise.all([whenReady(forecastDay), new Promise((r) => setTimeout(r, FORECAST_PLAY_INTERVAL))]);
      if (this.playRun !== run) return;
      if (forecastDay >= FORECAST_DAYS - 1) break;
      setForecastDay(forecastDay + 1);
    }
    if (this.playRun === run) this.stop();
  },

  stop() {
    this.playRun = (this.playRun || 0) + 1;
    const was = this.playing;
    this.playing = forecastPlaying = false;
    if (!this.playButton) return;
    this.refreshPlay();
    if (was) this.refresh(forecastDay); // шкала повертається точно на поточний день
  },
});
