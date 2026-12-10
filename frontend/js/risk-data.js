// Дані про ризик пожежі: беремо з бекенду /api/risk (Богдан, канадська система FWI), а якщо він недоступний — з локальної заглушки.
//
// Формат GET /api/risk?lat=..&lon=.. описано в docs/API.md. Коротко:
// {
//   "lat": 9.0, "lon": 20.0, "sea": false,
//   "now": { "date": "2026-12-04", "index": 91, "level": "extreme", "label": "Надзвичайний", "fwi": { "fwi": 66.6, ... } },
//   "factors": { "temperature": 39.1, "humidity": 11, "wind_speed": 10.8, "precipitation": 0.0,
//                "days_without_rain": 30, "days_without_rain_capped": true, "precipitation_7d": 0.0 },
//   "forecast": [ { "date": "2026-12-04", "index": 91, "level": "extreme", "label": "Надзвичайний" }, ... 7 днів ]
// }
// Море: "sea": true, now = null, factors = null, forecast = [].
//
// Решта фронтенду працює з «нормалізованим» видом (normalizeRisk нижче):
// { lat, lon, sea, score, level, label, fwi, factors, forecast: [{ date, score, level, label }], stub }

// Заглушка вмикається лише якщо запит до /api/risk не вдався (наприклад, бекенд без гілки back/risk).
// Поставте false, щоб помилки бекенду було видно замість демо-даних.
const RISK_USE_STUB_FALLBACK = true;

const RISK_LEVELS = [
  // Межі рівнів — як у бекенді (5 класів EFFIS, docs/API.md).
  { key: "low",       min: 0,  label: "Низький",      color: "#3ccf7a" },
  { key: "moderate",  min: 20, label: "Помірний",     color: "#f2c94c" },
  { key: "high",      min: 40, label: "Високий",      color: "#ff8a2b" },
  { key: "very_high", min: 60, label: "Дуже високий", color: "#ff4d4d" },
  { key: "extreme",   min: 80, label: "Надзвичайний", color: "#c03aff" },
];

// Кольори тут — лише запас: js/tokens.js (applyRiskTokens) одразу замінює їх на --risk-1…5 з base.css.
// Плавна шкала кольорів (лишилась для сумісності; панель, шар і легенда тепер показують рівні сходинками).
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

// Номер рівня 1…5 (для .risk-swatch[data-level] і цифри поруч із назвою).
function riskLevelNumber(level) { return RISK_LEVELS.indexOf(level) + 1; }

function clamp01(x) { return Math.min(1, Math.max(0, x)); }

// Наскільки кожен фактор «тягне» ризик угору: 0 — зовсім ні, 1 — максимально.
// Це тільки для смужок у панелі і для демо-заглушки; справжній індекс рахує бекенд за формулою FWI.
// weight — скільки балів зі 100 цей фактор дає в демо-формулі.
const RISK_FACTORS = [
  { key: "temperature",      label: "Температура",     unit: "°C",      digits: 1, weight: 30, impact: (v) => clamp01((v - 5) / 35) },
  { key: "humidity",         label: "Вологість",       unit: "%",       digits: 0, weight: 25, impact: (v) => clamp01((80 - v) / 70) },
  { key: "wind_speed",       label: "Вітер",           unit: " км/год", digits: 0, weight: 15, impact: (v) => clamp01(v / 50) },
  { key: "days_without_rain", label: "Днів без дощу",  unit: "",        digits: 0, weight: 20, impact: (v) => clamp01(v / 14) },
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
// дні без дощу, опади за тиждень і прогноз — вигадані. Повертає вже нормалізований вид.
async function buildStubRisk(lat, lon) {
  const random = seededRandom(lat, lon);
  let weather = {};
  try { weather = await getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`); } catch { /* залишимо вигадані */ }

  const factors = {
    temperature: weather.temperature ?? Math.round(5 + random() * 30),
    humidity: weather.humidity ?? Math.round(15 + random() * 70),
    wind_speed: weather.wind_speed ?? Math.round(random() * 40),
    days_without_rain: Math.floor(random() * 15),
    days_without_rain_capped: false,
    precipitation_7d: Math.round(random() * 250) / 10,
  };

  const score = Math.round(RISK_FACTORS.reduce((sum, f) => sum + f.weight * f.impact(factors[f.key]), 0));

  const forecast = [];
  let dayScore = score;
  for (let i = 0; i < 7; i++) {
    const date = new Date();
    date.setDate(date.getDate() + i);
    if (i > 0) dayScore = Math.round(Math.min(100, Math.max(0, dayScore + (random() - 0.45) * 24)));
    const level = riskLevel(dayScore);
    forecast.push({ date: isoDate(date), score: dayScore, level: level.key, label: level.label });
  }

  const level = riskLevel(score);
  return { lat, lon, sea: false, score, level: level.key, label: level.label, fwi: null, factors, forecast, stub: true };
}

// Відповідь /api/risk → вид, з яким працює панель (index → score).
function normalizeRisk(data) {
  if (data.sea) return { lat: data.lat, lon: data.lon, sea: true, factors: null, forecast: [], stub: false };
  if (!data.now || typeof data.now.index !== "number") throw new Error("Неочікуваний формат /api/risk");
  const day = (d) => ({ date: d.date, score: d.index, level: d.level, label: d.label });
  return {
    lat: data.lat,
    lon: data.lon,
    sea: false,
    ...day(data.now),
    fwi: data.now.fwi || null,
    factors: data.factors || {},
    forecast: (data.forecast || []).map(day),
    landcover: data.landcover || null, // рослинність навколо (NASA MODIS): name, fuel_label, factor
    stub: false,
  };
}

// Головна функція: повертає дані ризику для точки (справжні або демо).
async function fetchRisk(lat, lon) {
  try {
    const data = await getJson(`/api/risk?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
    return normalizeRisk(data);
  } catch (err) {
    if (!RISK_USE_STUB_FALLBACK) throw err;
    return buildStubRisk(lat, lon);
  }
}
