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
const ForecastControl = L.Control.extend({
  options: { position: "bottomleft", whenReady: null },

  onAdd() {
    const box = L.DomUtil.create("div", "forecast-control");
    const ticks = Array.from({ length: FORECAST_DAYS }, (_, day) =>
      `<button type="button" class="forecast-tick" data-day="${day}" title="${forecastLongLabel(day)}">
         <span>${forecastShortLabel(day)}</span><small>${forecastDate(day).getDate()}</small>
       </button>`).join("");
    box.innerHTML = `
      <div class="forecast-head">
        <button type="button" class="forecast-play" title="Програти тиждень" aria-label="Програти тиждень">▶</button>
        <div class="forecast-title">
          <div class="forecast-label"></div>
          <div class="forecast-hint">Прогноз ризику на 7 днів</div>
        </div>
      </div>
      <input class="forecast-range" type="range" min="0" max="${FORECAST_DAYS - 1}" step="1" value="${forecastDay}"
             aria-label="День прогнозу">
      <div class="forecast-ticks">${ticks}</div>`;

    this.playButton = box.querySelector(".forecast-play");
    this.range = box.querySelector(".forecast-range");
    this.label = box.querySelector(".forecast-label");
    this.tickButtons = [...box.querySelectorAll(".forecast-tick")];

    this.range.addEventListener("input", () => { this.stop(); setForecastDay(this.range.value); });
    for (const tick of this.tickButtons) {
      tick.addEventListener("click", () => { this.stop(); setForecastDay(tick.dataset.day); });
    }
    this.playButton.addEventListener("click", () => (this.playing ? this.stop() : this.play()));

    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    this.onDayChange = (day) => this.refresh(day);
    forecastListeners.push(this.onDayChange);
    this.refresh(forecastDay);
    return box;
  },

  onRemove() {
    this.stop();
    const i = forecastListeners.indexOf(this.onDayChange);
    if (i >= 0) forecastListeners.splice(i, 1);
  },

  refresh(day) {
    this.range.value = day;
    this.label.textContent = forecastLongLabel(day);
    this.tickButtons.forEach((tick, i) => tick.classList.toggle("is-selected", i === day));
  },

  // «Програти тиждень»: від поточного дня (або з сьогодні, якщо вже стоїмо на останньому) до кінця тижня.
  async play() {
    const run = (this.playRun || 0) + 1;
    this.playRun = run;
    this.playing = true;
    this.playButton.textContent = "⏸";
    this.playButton.title = "Пауза";
    this.playButton.setAttribute("aria-label", "Пауза");
    if (forecastDay === FORECAST_DAYS - 1) setForecastDay(0);

    const whenReady = this.options.whenReady || (() => Promise.resolve());
    while (this.playRun === run) {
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
    this.playing = false;
    if (!this.playButton) return;
    this.playButton.textContent = "▶";
    this.playButton.title = "Програти тиждень";
    this.playButton.setAttribute("aria-label", "Програти тиждень");
  },
});
