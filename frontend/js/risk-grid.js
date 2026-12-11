const RISK_GRID_OFFLINE_DEMO = true;

const RISK_GRID_STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 15, 20, 30];
const RISK_GRID_MAX_CELLS = 120;

function round6(x) { return Math.round(x * 1e6) / 1e6; }

function riskGridArea(bounds) {
  const south = Math.max(-85, bounds.getSouth()), north = Math.min(85, bounds.getNorth());
  const west = Math.max(-180, bounds.getWest()), east = Math.min(180, bounds.getEast());
  const cells = (step) =>
    (Math.ceil(north / step) - Math.floor(south / step)) * (Math.ceil(east / step) - Math.floor(west / step));
  const step = RISK_GRID_STEPS.find((s) => cells(s) <= RISK_GRID_MAX_CELLS) || RISK_GRID_STEPS[RISK_GRID_STEPS.length - 1];
  return {
    south: round6(Math.max(-90, Math.floor(south / step) * step)),
    north: round6(Math.min(90, Math.ceil(north / step) * step)),
    west: round6(Math.max(-180, Math.floor(west / step) * step)),
    east: round6(Math.min(180, Math.ceil(east / step) * step)),
    step,
  };
}

function normalizeRiskGrid(data, day) {
  if (!Array.isArray(data.values)) throw new Error("Неочікуваний формат /api/risk/grid");
  const step = data.step;
  return {
    south: data.south + step / 2,
    west: data.west + step / 2,
    north: data.north - step / 2,
    east: data.east - step / 2,
    bounds: { south: data.south, west: data.west, north: data.north, east: data.east },
    step,
    day: data.day ?? day,
    date: data.date,
    scores: [...data.values].reverse(),
    demo: false,
  };
}

function demoRiskScore(lat, lon, date) {
  const dayOfYear = (date - new Date(date.getFullYear(), 0, 0)) / 86400000;
  const northSummer = Math.cos((2 * Math.PI * (dayOfYear - 172)) / 365);
  const summer = northSummer * Math.sign(lat);
  const absLat = Math.abs(lat);

  const warmth = 30 - 0.45 * absLat + 10 * summer * Math.min(absLat, 50) / 50;
  const dryBelt = Math.exp(-((absLat - 25) ** 2) / (2 * 10 ** 2));
  const t = dayOfYear * 0.5;
  const waves =
    Math.sin(lat * 0.21 + lon * 0.13 - t) * 0.5 +
    Math.sin(lat * 0.47 - lon * 0.31 + t * 1.4) * 0.3 +
    Math.sin(lon * 0.9 + lat * 0.6 - t * 0.6) * 0.2;

  const score = 20 + 1.2 * (warmth - 10) + 30 * dryBelt + 18 * waves;
  return Math.round(Math.min(100, Math.max(0, score)));
}

function demoRiskGrid(area, day) {
  area = { ...area, step: area.step / 4 };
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
      row.push(isLand(lat, lon) ? demoRiskScore(lat, lon, date) : null);
    }
    scores.push(row);
  }
  return { ...area, bounds: { south: area.south, west: area.west, north: area.north, east: area.east }, day, date: isoDate(date), scores, demo: true };
}

const RISK_GRID_CACHE_SIZE = 40;
const riskGridCache = new Map();

async function loadRiskGrid(area, day) {
  const query = `south=${area.south}&west=${area.west}&north=${area.north}&east=${area.east}&day=${day}`;
  try {
    return normalizeRiskGrid(await getJson(`/api/risk/grid?${query}`), day);
  } catch (err) {
    if (!RISK_GRID_OFFLINE_DEMO) throw err;
    return demoRiskGrid(area, day);
  }
}

function fetchRiskGrid(bounds, day = 0) {
  const area = riskGridArea(bounds);
  const key = `${area.south},${area.west},${area.north},${area.east},${area.step},${day},${isoDate(new Date())}`;
  if (riskGridCache.has(key)) {
    const cached = riskGridCache.get(key);
    riskGridCache.delete(key);
    riskGridCache.set(key, cached);
    return cached;
  }
  const promise = loadRiskGrid(area, day);
  promise.catch(() => riskGridCache.delete(key));
  riskGridCache.set(key, promise);
  if (riskGridCache.size > RISK_GRID_CACHE_SIZE) riskGridCache.delete(riskGridCache.keys().next().value);
  return promise;
}

function riskGridSample(grid, lat, lon) {
  const rows = grid.scores.length, cols = rows ? grid.scores[0].length : 0;
  const fr = Math.min(Math.max((lat - grid.south) / grid.step, 0), rows - 1);
  const fc = Math.min(Math.max((lon - grid.west) / grid.step, 0), cols - 1);
  const b = grid.bounds;
  if (!rows || lat < b.south || lat > b.north || lon < b.west || lon > b.east) return null;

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
