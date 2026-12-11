const SIM_OFFLINE_DEMO = true;

const SIM_HOURS_OPTIONS = [6, 12, 24, 48];
const SIM_DEFAULT_HOURS = 24;

async function demoSimulation(lat, lon, hours) {
  let weather = {};
  try { weather = await getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`); } catch { }
  const wind = weather.wind_speed ?? 12;
  const windFrom = weather.wind_direction ?? 270;
  const humidity = weather.humidity ?? 40;
  const temperature = weather.temperature ?? 20;

  const dryness = Math.min(1.6, Math.max(0.3, (100 - humidity) / 60)) * (temperature > 0 ? 1 : 0.5);
  const headSpeed = Math.min(6, (0.1 + 0.04 * wind) * dryness);
  const lengthToBreadth = Math.min(6, 1 + 0.08 * wind);
  const e = Math.sqrt(1 - 1 / (lengthToBreadth * lengthToBreadth));
  const downwind = ((windFrom + 180) % 360) * Math.PI / 180;

  const headKm = headSpeed * hours;
  const a = headKm / (1 + e);
  const b = a * Math.sqrt(1 - e * e);
  const ux = Math.sin(downwind), uy = Math.cos(downwind);
  const hx = Math.hypot(a * ux, b * uy) * 1.35 + 0.1, hy = Math.hypot(a * uy, b * ux) * 1.35 + 0.1;
  const cx = a * e * ux, cy = a * e * uy;
  const cellKm = Math.max(0.05, (2 * Math.max(hx, hy)) / 80);
  const i0 = Math.floor((cx - hx) / cellKm), i1 = Math.ceil((cx + hx) / cellKm);
  const j0 = Math.floor((cy - hy) / cellKm), j1 = Math.ceil((cy + hy) / cellKm);

  const random = seededRandom(lat, lon);
  const coarse = 6, cols = Math.ceil((i1 - i0) / coarse) + 2, rows = Math.ceil((j1 - j0) / coarse) + 2;
  const knots = Array.from({ length: cols * rows }, () => 0.85 + random() * 0.4);
  const smooth = (i, j) => {
    const x = i / coarse, y = j / coarse, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const k = (p, q) => knots[q * cols + p];
    return (k(x0, y0) * (1 - fx) + k(x0 + 1, y0) * fx) * (1 - fy) + (k(x0, y0 + 1) * (1 - fx) + k(x0 + 1, y0 + 1) * fx) * fy;
  };

  const kmPerDegLat = 111.32;
  const kmPerDegLon = 111.32 * Math.max(0.05, Math.cos(lat * Math.PI / 180));
  const cells = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const dx = i * cellKm, dy = j * cellKm, r = Math.hypot(dx, dy);
      let t = 0;
      if (r > 0) {
        const theta = Math.atan2(dx, dy) - downwind;
        t = (r * (1 - e * Math.cos(theta))) / (headSpeed * (1 - e));
        t *= smooth(i - i0, j - j0) * (0.92 + random() * 0.16);
      }
      if (t > hours) continue;
      const cellLat = lat + dy / kmPerDegLat;
      const cellLon = lon + dx / kmPerDegLon;
      cells.push([+cellLat.toFixed(5), +cellLon.toFixed(5), Math.round(t * 10) / 10]);
    }
  }

  return {
    lat, lon, hours,
    cell_size_m: Math.round(cellKm * 1000),
    weather: { wind_speed: wind, wind_direction: windFrom, humidity, temperature },
    cells,
    demo: true,
  };
}

function normalizeSimulation(data, lat, lon, hours) {
  if (!Array.isArray(data.frames) || !data.rows || !data.cols) throw new Error("Неочікуваний формат /api/simulate");
  const cellLat = (data.north - data.south) / data.rows;
  const cellLon = (data.east - data.west) / data.cols;
  const frames = [...data.frames].sort((a, b) => a.hour - b.hour);
  const center = (r, c) => [data.north - (r + 0.5) * cellLat, data.west + (c + 0.5) * cellLon];
  let cells;
  if (Array.isArray(data.arrival)) {
    cells = [];
    data.arrival.forEach((row, r) => row.forEach((t, c) => { if (t != null) cells.push([...center(r, c), t]); }));
  } else {
    const ignition = new Map();
    for (const frame of frames) {
      for (const [r, c] of [...(frame.burning || []), ...(frame.burned || [])]) {
        const key = `${r},${c}`;
        if (!ignition.has(key)) ignition.set(key, frame.hour);
      }
    }
    cells = [...ignition].map(([key, hour]) => { const [r, c] = key.split(",").map(Number); return [...center(r, c), hour]; });
  }
  const wind = (data.wind || [])[0] || {};
  return {
    lat, lon,
    hours: frames.length ? frames[frames.length - 1].hour : hours,
    cell_size_m: Math.round(data.cell_m),
    weather: { wind_speed: wind.speed, wind_direction: wind.direction, humidity: wind.humidity, temperature: wind.temperature },
    cells,
    fuel: data.fuel || null,
    summary: data.summary || null,
    landcover_source: data.landcover_source || null,
    demo: false,
  };
}

async function fetchSimulation(lat, lon, hours, { strict = false } = {}) {
  try {
    const data = await postJson("/api/simulate", { lat: +lat.toFixed(4), lon: +lon.toFixed(4), hours });
    return normalizeSimulation(data, lat, lon, hours);
  } catch (err) {
    if (!SIM_OFFLINE_DEMO || (strict && err.status === 400)) throw err;
    return demoSimulation(lat, lon, hours);
  }
}
