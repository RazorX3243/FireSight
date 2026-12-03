// Дані про ризик пожежі: беремо з бекенду /api/risk, а поки його немає — з локальної заглушки.
//
// Очікуваний формат відповіді GET /api/risk?lat=..&lon=.. (треба узгодити з бекендом):
// {
//   "lat": 48.45, "lon": 34.98,
//   "score": 63,                 // 0–100
//   "level": "high",             // low | moderate | high | very_high | extreme (необов'язково)
//   "factors": {
//     "temperature": 28.4,       // °C
//     "humidity": 22,            // %
//     "wind_speed": 18,          // км/год
//     "dry_days": 9,             // днів поспіль без дощу
//     "precipitation_7d": 1.2    // мм за останні 7 днів
//   },
//   "forecast": [                // 7 днів, починаючи з сьогодні
//     { "date": "2026-12-03", "score": 63, "level": "high" }
//   ]
// }

// Коли бекенд віддаватиме справжній /api/risk, заглушка вмикатиметься лише якщо запит не вдався.
// Поставте false, щоб помилки бекенду було видно замість демо-даних.
const RISK_USE_STUB_FALLBACK = true;

const RISK_LEVELS = [
  { key: "low",       min: 0,  label: "Низький",      color: "#3ccf7a" },
  { key: "moderate",  min: 25, label: "Помірний",     color: "#f2c94c" },
  { key: "high",      min: 50, label: "Високий",      color: "#ff8a2b" },
  { key: "very_high", min: 75, label: "Дуже високий", color: "#ff4d4d" },
  { key: "extreme",   min: 90, label: "Надзвичайний", color: "#c03aff" },
];

// Плавна шкала кольорів для смуги в панелі, шару на карті і легенди: колір рівня починається з його нижньої межі.
const RISK_GRADIENT_STOPS = [
  ...RISK_LEVELS.map((l) => [l.min, l.color]),
  [100, RISK_LEVELS[RISK_LEVELS.length - 1].color],
];

function riskGradientCss(direction = "to right") {
  return `linear-gradient(${direction}, ${RISK_GRADIENT_STOPS.map(([at, color]) => `${color} ${at}%`).join(", ")})`;
}

function riskLevel(score) {
  let level = RISK_LEVELS[0];
  for (const l of RISK_LEVELS) if (score >= l.min) level = l;
  return level;
}

function riskLevelByKey(key, score) {
  return RISK_LEVELS.find((l) => l.key === key) || riskLevel(score);
}

function clamp01(x) { return Math.min(1, Math.max(0, x)); }

// Наскільки кожен фактор «тягне» ризик угору: 0 — зовсім ні, 1 — максимально.
// weight — скільки балів зі 100 цей фактор дає в демо-формулі.
const RISK_FACTORS = [
  { key: "temperature",      label: "Температура",     unit: "°C",      digits: 1, weight: 30, impact: (v) => clamp01((v - 5) / 35) },
  { key: "humidity",         label: "Вологість",       unit: "%",       digits: 0, weight: 25, impact: (v) => clamp01((80 - v) / 70) },
  { key: "wind_speed",       label: "Вітер",           unit: " км/год", digits: 0, weight: 15, impact: (v) => clamp01(v / 50) },
  { key: "dry_days",         label: "Днів без дощу",   unit: "",        digits: 0, weight: 20, impact: (v) => clamp01(v / 14) },
  { key: "precipitation_7d", label: "Опади за 7 днів", unit: " мм",     digits: 1, weight: 10, impact: (v) => 1 - clamp01(v / 30) },
];

// Детермінований «випадковий» генератор: та сама точка завжди дає ті самі демо-дані.
function seededRandom(lat, lon) {
  let seed = (Math.round(lat * 100) * 73856093) ^ (Math.round(lon * 100) * 19349663);
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// Заглушка: температура, вологість і вітер — справжні (з /api/weather),
// дні без дощу, опади за тиждень і прогноз — вигадані.
async function buildStubRisk(lat, lon) {
  const random = seededRandom(lat, lon);
  let weather = {};
  try { weather = await getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`); } catch { /* залишимо вигадані */ }

  const factors = {
    temperature: weather.temperature ?? Math.round(5 + random() * 30),
    humidity: weather.humidity ?? Math.round(15 + random() * 70),
    wind_speed: weather.wind_speed ?? Math.round(random() * 40),
    dry_days: Math.floor(random() * 15),
    precipitation_7d: Math.round(random() * 250) / 10,
  };

  const score = Math.round(RISK_FACTORS.reduce((sum, f) => sum + f.weight * f.impact(factors[f.key]), 0));

  const forecast = [];
  let dayScore = score;
  for (let i = 0; i < 7; i++) {
    const date = new Date();
    date.setDate(date.getDate() + i);
    if (i > 0) dayScore = Math.round(Math.min(100, Math.max(0, dayScore + (random() - 0.45) * 24)));
    forecast.push({ date: isoDate(date), score: dayScore, level: riskLevel(dayScore).key });
  }

  return { lat, lon, score, level: riskLevel(score).key, factors, forecast, stub: true };
}

// Головна функція: повертає дані ризику для точки (справжні або демо).
async function fetchRisk(lat, lon) {
  try {
    const data = await getJson(`/api/risk?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
    return { ...data, stub: false };
  } catch (err) {
    if (!RISK_USE_STUB_FALLBACK) throw err;
    return buildStubRisk(lat, lon);
  }
}
