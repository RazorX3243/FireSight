// Сітка ризику пожежі для видимої області карти: з бекенду /api/risk/grid, а поки його немає — демо-заглушка.
//
// Очікуваний формат (треба узгодити з бекендом):
// GET /api/risk/grid?south=40&west=20&north=56&east=42&step=1&day=0
//   south/west/north/east — межі області в градусах (фронтенд вирівнює їх на кратне step);
//   step — відстань між вузлами сітки в градусах (0.1 … 5, фронтенд обирає за зумом);
//   day  — 0 = сьогодні, 1…6 = прогноз на наступні дні (повзунок прогнозу під картою).
// Відповідь:
// {
//   "south": 40, "west": 20, "north": 56, "east": 42, "step": 1,
//   "day": 0,                   // необов'язково: той самий day, що в запиті
//   "date": "2026-12-03",       // дата, на яку порахована сітка (сьогодні + day)
//   "scores": [                 // рядки з півдня на північ, у рядку — з заходу на схід;
//     [12, 15, null, ...],      // scores[r][c] — ризик 0–100 у точці (south + r*step, west + c*step);
//     ...                       // null — немає даних (вода, сніг тощо), там шар прозорий
//   ]
// }

// Поки бекенд не віддає /api/risk/grid, малюємо демо-сітку. Поставте false, щоб бачити помилки бекенду.
const RISK_GRID_USE_STUB_FALLBACK = true;

const RISK_GRID_STEPS = [0.1, 0.25, 0.5, 1, 2, 5];
const RISK_GRID_TARGET_NODES = 48; // приблизно стільки вузлів уздовж довшої сторони області

function round6(x) { return Math.round(x * 1e6) / 1e6; }

// Обирає крок сітки і вирівнює межі, щоб сусідні запити давали ті самі вузли (і кешувались на бекенді).
function riskGridArea(bounds) {
  const south = Math.max(-85, bounds.getSouth()), north = Math.min(85, bounds.getNorth());
  const west = Math.max(-180, bounds.getWest()), east = Math.min(180, bounds.getEast());
  const needed = Math.max(north - south, east - west) / RISK_GRID_TARGET_NODES;
  const step = RISK_GRID_STEPS.find((s) => s >= needed) || RISK_GRID_STEPS[RISK_GRID_STEPS.length - 1];
  return {
    south: round6(Math.max(-85, Math.floor(south / step) * step)),
    north: round6(Math.min(85, Math.ceil(north / step) * step)),
    west: round6(Math.max(-180, Math.floor(west / step) * step)),
    east: round6(Math.min(180, Math.ceil(east / step) * step)),
    step,
  };
}

// ---------- демо-заглушка ----------

// Плавне «клімат-подібне» поле: тепліше й сухіше в субтропіках, влітку відповідної півкулі, плюс регіональні хвилі.
// Хвилі повільно «пливуть» із заходу на схід день за днем, як погодні фронти, — щоб повзунок прогнозу було видно.
function stubRiskScore(lat, lon, date) {
  const dayOfYear = (date - new Date(date.getFullYear(), 0, 0)) / 86400000;
  const northSummer = Math.cos((2 * Math.PI * (dayOfYear - 172)) / 365); // +1 у червні, −1 у грудні
  const summer = northSummer * Math.sign(lat);                           // літо саме в цій півкулі
  const absLat = Math.abs(lat);

  const warmth = 30 - 0.45 * absLat + 10 * summer * Math.min(absLat, 50) / 50;     // умовна температура, °C
  const dryBelt = Math.exp(-((absLat - 25) ** 2) / (2 * 10 ** 2));                // пояс пустель і саван
  const t = dayOfYear * 0.5;                                                       // зсув хвиль за добу
  const waves =
    Math.sin(lat * 0.21 + lon * 0.13 - t) * 0.5 +
    Math.sin(lat * 0.47 - lon * 0.31 + t * 1.4) * 0.3 +
    Math.sin(lon * 0.9 + lat * 0.6 - t * 0.6) * 0.2;                               // −1…1

  const score = 20 + 1.2 * (warmth - 10) + 30 * dryBelt + 18 * waves;
  return Math.round(Math.min(100, Math.max(0, score)));
}

function buildStubRiskGrid(area, day) {
  const date = new Date();
  date.setDate(date.getDate() + day);
  const rows = Math.round((area.north - area.south) / area.step) + 1;
  const cols = Math.round((area.east - area.west) / area.step) + 1;
  const scores = [];
  for (let r = 0; r < rows; r++) {
    const lat = area.south + r * area.step;
    const row = [];
    for (let c = 0; c < cols; c++) {
      const lon = area.west + c * area.step;
      row.push(isLand(lat, lon) ? stubRiskScore(lat, lon, date) : null);
    }
    scores.push(row);
  }
  return { ...area, day, date: isoDate(date), scores, stub: true };
}

// ---------- головна функція ----------

// Кеш уже отриманих сіток: повзунок і «програти тиждень» ганяють ті самі 7 днів туди-сюди,
// тож повторно за тією самою областю й днем на сервер не ходимо. Ключ — рядок запиту.
const RISK_GRID_CACHE_SIZE = 40;
const riskGridCache = new Map();

async function loadRiskGrid(area, day) {
  const query = `south=${area.south}&west=${area.west}&north=${area.north}&east=${area.east}&step=${area.step}&day=${day}`;
  try {
    const data = await getJson(`/api/risk/grid?${query}`);
    if (!Array.isArray(data.scores)) throw new Error("Неочікуваний формат /api/risk/grid");
    return { ...data, day, stub: false };
  } catch (err) {
    if (!RISK_GRID_USE_STUB_FALLBACK) throw err;
    return buildStubRiskGrid(area, day);
  }
}

// Повертає сітку ризику для області карти (L.LatLngBounds). day — 0 (сьогодні) … 6.
function fetchRiskGrid(bounds, day = 0) {
  const area = riskGridArea(bounds);
  const key = `${area.south},${area.west},${area.north},${area.east},${area.step},${day},${isoDate(new Date())}`;
  if (riskGridCache.has(key)) {
    const cached = riskGridCache.get(key);
    riskGridCache.delete(key); // переносимо в кінець — «нещодавно використаний»
    riskGridCache.set(key, cached);
    return cached;
  }
  const promise = loadRiskGrid(area, day);
  promise.catch(() => riskGridCache.delete(key)); // помилки не кешуємо
  riskGridCache.set(key, promise);
  if (riskGridCache.size > RISK_GRID_CACHE_SIZE) riskGridCache.delete(riskGridCache.keys().next().value);
  return promise;
}

// Ризик у довільній точці всередині сітки: білінійна інтерполяція між чотирма сусідніми вузлами.
// Повертає { score, coverage }, де coverage 0…1 — яка частка сусідів має дані (для плавного краю біля води),
// або null, якщо точка поза сіткою чи навколо самі null.
function riskGridSample(grid, lat, lon) {
  const fr = (lat - grid.south) / grid.step;
  const fc = (lon - grid.west) / grid.step;
  const rows = grid.scores.length, cols = rows ? grid.scores[0].length : 0;
  if (fr < 0 || fc < 0 || fr > rows - 1 || fc > cols - 1) return null;

  const r0 = Math.max(0, Math.min(Math.floor(fr), rows - 2));
  const c0 = Math.max(0, Math.min(Math.floor(fc), cols - 2));
  const r1 = Math.min(r0 + 1, rows - 1), c1 = Math.min(c0 + 1, cols - 1);
  const tr = fr - r0, tc = fc - c0;
  const nodes = [
    [grid.scores[r0][c0], (1 - tr) * (1 - tc)],
    [grid.scores[r0][c1], (1 - tr) * tc],
    [grid.scores[r1][c0], tr * (1 - tc)],
    [grid.scores[r1][c1], tr * tc],
  ];
  let weight = 0, sum = 0;
  for (const [value, w] of nodes) {
    if (value == null) continue;
    weight += w;
    sum += w * value;
  }
  if (weight <= 0) return null;
  return { score: sum / weight, coverage: weight };
}
