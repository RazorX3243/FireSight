// Дані симуляції поширення пожежі: беремо з бекенду /api/simulate, а поки його немає — з локальної заглушки.
//
// Запропонований формат (треба узгодити з бекендом):
//   GET /api/simulate?lat=48.4500&lon=34.9800&hours=24
// Відповідь:
// {
//   "lat": 48.45, "lon": 34.98,       // точка займання
//   "hours": 24,                      // скільки годин моделювали
//   "cell_size_m": 250,               // розмір клітинки сітки, метрів
//   "weather": {                      // погода, з якою рахували (необов'язково, для підпису в панелі)
//     "wind_speed": 18,               // км/год
//     "wind_direction": 225,          // звідки дме, градуси (як в /api/weather)
//     "humidity": 30,                 // %
//     "temperature": 27.5             // °C
//   },
//   "cells": [                        // клітинки, які загорілися
//     [48.4500, 34.9800, 0],          // [широта центру, довгота центру, година займання]
//     [48.4522, 34.9834, 0.7]
//   ]
// }
// Клітинка вважається «горить», поки від її займання минуло менше SIM_BURN_HOURS, потім — «згоріла».
// Фронтенд сам рахує площу, напрямок і таймлайн з цього списку, тож бекенду більше нічого не треба.

// Коли бекенд віддаватиме справжній /api/simulate, заглушка вмикатиметься лише якщо запит не вдався.
// Поставте false, щоб помилки бекенду було видно замість демо-даних.
const SIM_USE_STUB_FALLBACK = true;

const SIM_HOURS_OPTIONS = [6, 12, 24, 48];
const SIM_DEFAULT_HOURS = 24;

// Заглушка — це не клітинний автомат, а проста «еліптична» модель: вогонь розходиться еліпсом,
// витягнутим за вітром, а гладкий шум робить край нерівним. Вітер, вологість і температура — справжні.
async function buildStubSimulation(lat, lon, hours) {
  let weather = {};
  try { weather = await getJson(`/api/weather?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`); } catch { /* візьмемо середні значення */ }
  const wind = weather.wind_speed ?? 12;
  const windFrom = weather.wind_direction ?? 270;
  const humidity = weather.humidity ?? 40;
  const temperature = weather.temperature ?? 20;

  // Швидкість фронту за вітром, км/год: сухо і вітряно — швидше; мороз — повільніше.
  const dryness = Math.min(1.6, Math.max(0.3, (100 - humidity) / 60)) * (temperature > 0 ? 1 : 0.5);
  const headSpeed = Math.min(6, (0.1 + 0.04 * wind) * dryness);
  // Наскільки еліпс витягнутий (довжина / ширина): у штиль — майже коло.
  const lengthToBreadth = Math.min(6, 1 + 0.08 * wind);
  const e = Math.sqrt(1 - 1 / (lengthToBreadth * lengthToBreadth));
  const downwind = ((windFrom + 180) % 360) * Math.PI / 180; // куди дме, радіани від півночі за годинниковою

  // Еліпс через `hours` годин: точка займання — у задньому фокусі, голова — за вітром.
  const headKm = headSpeed * hours;
  const a = headKm / (1 + e);                 // велика піввісь
  const b = a * Math.sqrt(1 - e * e);         // мала піввісь
  const ux = Math.sin(downwind), uy = Math.cos(downwind);
  // Прямокутник навколо еліпса (з запасом на нерівний край), у км від точки займання.
  const hx = Math.hypot(a * ux, b * uy) * 1.35 + 0.1, hy = Math.hypot(a * uy, b * ux) * 1.35 + 0.1;
  const cx = a * e * ux, cy = a * e * uy;
  const cellKm = Math.max(0.05, (2 * Math.max(hx, hy)) / 80); // ~80 клітинок уздовж довшої сторони
  const i0 = Math.floor((cx - hx) / cellKm), i1 = Math.ceil((cx + hx) / cellKm);
  const j0 = Math.floor((cy - hy) / cellKm), j1 = Math.ceil((cy + hy) / cellKm);

  const random = seededRandom(lat, lon);
  // Гладкий шум: випадкові значення у вузлах грубої сітки (кожні 6 клітинок), між ними — плавно.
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
  for (let j = j0; j <= j1; j++) {       // j — на північ
    for (let i = i0; i <= i1; i++) {     // i — на схід
      const dx = i * cellKm, dy = j * cellKm, r = Math.hypot(dx, dy);
      let t = 0;
      if (r > 0) {
        const theta = Math.atan2(dx, dy) - downwind;
        // Точка займання — у задньому фокусі еліпса, еліпс росте пропорційно часу.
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
    stub: true,
  };
}

// Головна функція: повертає симуляцію для точки (справжню або демо).
async function fetchSimulation(lat, lon, hours) {
  try {
    const data = await getJson(`/api/simulate?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&hours=${hours}`);
    if (!Array.isArray(data.cells)) throw new Error("Відповідь /api/simulate без поля cells");
    return { ...data, hours: data.hours ?? hours, stub: false };
  } catch (err) {
    if (!SIM_USE_STUB_FALLBACK) throw err;
    return buildStubSimulation(lat, lon, hours);
  }
}
