// Панель «Ризик пожежі»: після кліку по карті або по пожежі показує індекс 0–100, рівень, фактори і прогноз на 7 днів.
// День, вибраний повзунком прогнозу (forecast.js), підсвічується на графіку; клік по стовпчику обирає день.

const riskPanel = document.getElementById("risk-panel");
let riskRequestId = 0; // щоб відповідь на старий клік не перезаписала новішу

const WEEKDAYS = ["Нд", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

function riskScaleHtml(score) {
  const ticks = RISK_LEVELS.map((l) => `<span style="left:${l.min}%">${l.min}</span>`).join("");
  return `
    <div class="risk-scale" role="img" aria-label="Шкала ризику, значення ${score} зі 100">
      <div class="risk-scale-bar" style="background:${riskGradientCss()}"></div>
      <div class="risk-scale-marker" style="left:${score}%"></div>
    </div>
    <div class="risk-scale-ticks">${ticks}<span style="left:100%">100</span></div>`;
}

function riskFactorsHtml(factors = {}) {
  return RISK_FACTORS.map((f) => {
    const value = factors[f.key];
    const impact = value == null ? 0 : f.impact(value);
    const color = riskLevel(impact * 100).color;
    return `
      <div class="risk-factor" title="Наскільки цей фактор підвищує ризик: ${Math.round(impact * 100)}%">
        <span class="risk-factor-label">${f.label}</span>
        <span class="risk-factor-value">${f.key === "days_without_rain" && factors.days_without_rain_capped ? `${value}+` : fmt(value, f.unit, f.digits)}</span>
        <span class="risk-factor-bar"><span style="width:${impact * 100}%; background:${color}"></span></span>
      </div>`;
  }).join("");
}

// Стовпчиковий графік на 7 днів, намальований вручну в SVG.
function riskChartSvg(forecast = []) {
  if (forecast.length === 0) return `<p class="muted">Прогнозу немає.</p>`;
  const width = 300, height = 130, top = 18, bottom = 30;
  const plotHeight = height - top - bottom;
  const slot = width / forecast.length;
  const barWidth = slot * 0.6;

  // Горизонтальні лінії на межах рівнів (20, 40, 60, 80).
  const grid = RISK_LEVELS.slice(1).map((l) => l.min).map((v) => {
    const y = top + plotHeight * (1 - v / 100);
    return `<line x1="0" x2="${width}" y1="${y}" y2="${y}" class="risk-chart-grid"/>`;
  }).join("");

  const bars = forecast.map((day, i) => {
    const level = riskLevelByKey(day.level, day.score);
    const barHeight = Math.max(2, plotHeight * day.score / 100);
    const x = i * slot + (slot - barWidth) / 2;
    const y = top + plotHeight - barHeight;
    const date = new Date(`${day.date}T00:00:00`);
    const dayName = i === 0 ? "Сьог." : WEEKDAYS[date.getDay()];
    const cx = x + barWidth / 2;
    return `
      <g class="risk-chart-col${i === getForecastDay() ? " is-selected" : ""}" data-day="${i}">
        <title>${escapeHtml(day.date)}: ${day.score} — ${level.label.toLowerCase()} ризик. Клікніть, щоб показати цей день на карті</title>
        <rect x="${i * slot + 1}" y="0" width="${slot - 2}" height="${height}" rx="6" class="risk-chart-highlight"/>
        <rect x="${x}" y="${y}" width="${barWidth}" height="${barHeight}" rx="3" fill="${level.color}"/>
        <text x="${cx}" y="${y - 5}" class="risk-chart-value">${day.score}</text>
        <text x="${cx}" y="${height - 16}" class="risk-chart-day">${dayName}</text>
        <text x="${cx}" y="${height - 4}" class="risk-chart-date">${date.getDate()}</text>
      </g>`;
  }).join("");

  return `<svg class="risk-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Прогноз ризику на 7 днів">${grid}${bars}</svg>`;
}

function renderRisk(risk) {
  if (risk.sea) {
    riskPanel.innerHTML = `<h2>Ризик пожежі</h2><p class="muted">🌊 Тут море, ризику пожежі немає.</p>`;
    return;
  }
  const level = riskLevelByKey(risk.level, risk.score);
  const fwiNote = risk.fwi
    ? `<div class="muted small risk-fwi" title="Канадська система FWI: FFMC ${risk.fwi.ffmc} · DMC ${risk.fwi.dmc} · DC ${risk.fwi.dc} · ISI ${risk.fwi.isi} · BUI ${risk.fwi.bui}">Канадський індекс FWI: ${risk.fwi.fwi}. Враховує лише погоду, не рослинність.</div>`
    : "";
  riskPanel.innerHTML = `
    <h2>Ризик пожежі ${risk.stub ? `<span class="badge" title="Сервер не відповів на /api/risk. Температура, вологість і вітер справжні, решта вигадана.">демо-дані</span>` : ""}</h2>
    <div class="risk-head">
      <div class="risk-score" style="color:${level.color}">${risk.score}</div>
      <div>
        <div class="risk-level" style="color:${level.color}">${escapeHtml(risk.label || level.label)}</div>
        <div class="muted">індекс ризику зі 100</div>
      </div>
    </div>
    ${riskScaleHtml(risk.score)}
    ${fwiNote}
    <h3>Фактори</h3>
    <div class="risk-factors">${riskFactorsHtml(risk.factors)}</div>
    <h3>Прогноз на 7 днів</h3>
    ${riskChartSvg(risk.forecast)}`;
}

function highlightRiskChartDay(day) {
  for (const col of riskPanel.querySelectorAll(".risk-chart-col")) {
    col.classList.toggle("is-selected", Number(col.dataset.day) === day);
  }
}
onForecastDayChange(highlightRiskChartDay);

// Клік по стовпчику графіка — перемкнути карту на цей день.
riskPanel.addEventListener("click", (event) => {
  const col = event.target.closest(".risk-chart-col");
  if (col) setForecastDay(col.dataset.day);
});

// Точку обирає weather.js (клік по карті або по пожежі), тут лише слухаємо.
onPointSelected(async ({ lat, lon: lng }) => {
  const requestId = ++riskRequestId;

  riskPanel.innerHTML = `<h2>Ризик пожежі</h2><p class="muted">Рахуємо ризик…</p>`;
  try {
    const risk = await fetchRisk(lat, lng);
    if (requestId !== riskRequestId) return;
    renderRisk(risk);
  } catch (err) {
    if (requestId !== riskRequestId) return;
    riskPanel.innerHTML = `<h2>Ризик пожежі</h2><p class="error">Не вдалося отримати ризик: ${escapeHtml(err.message)}</p>`;
  }
});
