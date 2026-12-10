"""Історичні пожежі для /api/fires/history: справжні супутникові точки NASA FIRMS і контур згарища.

Що робить:
  1. бере список відомих пожеж з tools/history_cases.json (назва, дата, центр, площа за офіційними
     джерелами; `window_days` — скільки днів від початку брати, `box_km` — половина ширини області пошуку);
  2. завантажує з архіву NASA FIRMS (стандартні, вже перевірені дані *_SP) усі точки в цій області за ці дні:
     VIIRS Suomi NPP (375 м) від 2012 року, раніше — MODIS (1 км);
  3. відкидає сторонні вогники (спалювання полів поруч): лишає найбільшу групу точок, що торкаються
     одна одної, та інші великі групи (якщо пожежа складалася з кількох вогнищ);
  4. будує контур: пікселі з точками → закриваємо щілини між проходами супутника → обводимо межу;
  5. рахує площу за супутником (оцінка, зазвичай трохи більша за офіційну) і хронологію по днях;
  6. ставить центр (lat, lon) у медіану супутникових точок, щоб маркер був посеред згарища.

Пожежам до 2000 року (Пештіго, «Попеляста середа», Єллоустоун) супутникових даних немає: лишаються без контуру.

Запуск (з папки проєкту, потрібен FIRMS_KEY у backend/.env; ~130 запитів до NASA, кілька хвилин):
    backend\\.venv\\Scripts\\python.exe tools\\build_history.py
Результат:
    backend/data/history.json            — список для /api/fires/history
    backend/data/history_points.json.gz  — точки кожної пожежі для /api/fires/history?id=...
Тільки стандартна бібліотека Python.
"""

import csv
import gzip
import io
import json
import math
import os
import sys
import time
import urllib.request
from collections import defaultdict
from datetime import date, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CASES_PATH = os.path.join(ROOT, "tools", "history_cases.json")
OUT_PATH = os.path.join(ROOT, "backend", "data", "history.json")
POINTS_PATH = os.path.join(ROOT, "backend", "data", "history_points.json.gz")
AREA_URL = "https://firms.modaps.eosdis.nasa.gov/api/area/csv/{key}/{source}/{w:.3f},{s:.3f},{e:.3f},{n:.3f}/{days}/{day}"
KM_PER_DEG = 111.32
MAX_POINTS_PER_FIRE = 6000      # для анімації вистачить; більше — рівномірно проріджуємо


def firms_key() -> str:
    with open(os.path.join(ROOT, "backend", ".env"), encoding="utf-8") as f:
        for line in f:
            if line.startswith("FIRMS_KEY="):
                return line.split("=", 1)[1].strip()
    sys.exit("FIRMS_KEY не задано в backend/.env")


CACHE_DIR = os.path.join(ROOT, "tools", "_firms_cache", "history")


def fetch_points(key: str, case: dict) -> tuple[str, list[dict]]:
    start = date.fromisoformat(case["start"])
    source, pixel_km = ("VIIRS_SNPP_SP", 0.375) if start.year >= 2012 else ("MODIS_SP", 1.0)
    lat0, lon0, box = case["lat"], case["lon"], case["box_km"]
    dlat = box / KM_PER_DEG
    dlon = box / (KM_PER_DEG * math.cos(math.radians(lat0)))
    points = []
    day = start
    end = start + timedelta(days=case["window_days"])
    while day < end:
        days = min(5, (end - day).days)
        url = AREA_URL.format(key=key, source=source, w=lon0 - dlon, s=lat0 - dlat, e=lon0 + dlon, n=lat0 + dlat,
                              days=days, day=day.isoformat())
        cache_file = os.path.join(CACHE_DIR, f"{case['id']}_{day.isoformat()}_{days}.csv")
        for attempt in range(4):
            if os.path.exists(cache_file):
                with open(cache_file, encoding="utf-8") as f:
                    text = f.read()
                break
            try:
                with urllib.request.urlopen(url, timeout=120) as r:
                    text = r.read().decode("utf-8")
                if not text.startswith("latitude"):
                    raise ValueError(text.strip()[:200])
                os.makedirs(CACHE_DIR, exist_ok=True)
                with open(cache_file, "w", encoding="utf-8") as f:
                    f.write(text)
                break
            except Exception as err:  # мережа або ліміт NASA — пробуємо ще
                if attempt == 3:
                    raise
                print(f"    повтор ({err})")
                time.sleep(10)
        for row in csv.DictReader(io.StringIO(text)):
            conf = row.get("confidence", "")
            if conf == "l" or (conf.isdigit() and int(conf) < 30):
                continue  # низька достовірність
            points.append({"lat": float(row["latitude"]), "lon": float(row["longitude"]),
                           "date": row["acq_date"], "frp": float(row.get("frp") or 0)})
        day += timedelta(days=days)
    return source, points, pixel_km


def to_cells(points: list[dict], lat0: float, cell_km: float) -> dict[tuple[int, int], list[int]]:
    kx = KM_PER_DEG * math.cos(math.radians(lat0)) / cell_km
    ky = KM_PER_DEG / cell_km
    cells = defaultdict(list)
    for i, p in enumerate(points):
        cells[(math.floor(p["lon"] * kx), math.floor(p["lat"] * ky))].append(i)
    return cells


def components(cells: set[tuple[int, int]], reach: int) -> list[set[tuple[int, int]]]:
    """Групи клітинок, що лежать не далі `reach` клітинок одна від одної."""
    left, groups = set(cells), []
    while left:
        seed = left.pop()
        group, stack = {seed}, [seed]
        while stack:
            x, y = stack.pop()
            for dx in range(-reach, reach + 1):
                for dy in range(-reach, reach + 1):
                    n = (x + dx, y + dy)
                    if n in left:
                        left.remove(n)
                        group.add(n)
                        stack.append(n)
        groups.append(group)
    return sorted(groups, key=len, reverse=True)


def close_gaps(cells: set[tuple[int, int]], r: int) -> set[tuple[int, int]]:
    """Морфологічне закриття: розширити на r клітинок і стиснути назад — щілини між смугами сканування зникають."""
    disk = [(dx, dy) for dx in range(-r, r + 1) for dy in range(-r, r + 1) if dx * dx + dy * dy <= r * r]
    grown = {(x + dx, y + dy) for x, y in cells for dx, dy in disk}
    return {c for c in grown if all((c[0] + dx, c[1] + dy) in grown for dx, dy in disk)}


def trace_rings(cells: set[tuple[int, int]]) -> list[list[tuple[int, int]]]:
    """Межа набору квадратних клітинок як замкнені ламані (у кутах клітинок)."""
    edges = {}
    for x, y in cells:
        if (x, y - 1) not in cells:
            edges.setdefault((x, y), []).append((x + 1, y))
        if (x + 1, y) not in cells:
            edges.setdefault((x + 1, y), []).append((x + 1, y + 1))
        if (x, y + 1) not in cells:
            edges.setdefault((x + 1, y + 1), []).append((x, y + 1))
        if (x - 1, y) not in cells:
            edges.setdefault((x, y + 1), []).append((x, y))
    rings = []
    while edges:
        start = next(iter(edges))
        ring, cur = [start], start
        while True:
            nxt = edges[cur].pop()
            if not edges[cur]:
                del edges[cur]
            if nxt == start:
                break
            ring.append(nxt)
            cur = nxt
            if cur not in edges:
                break
        # прибрати точки посеред прямих відрізків
        simple = [p for i, p in enumerate(ring)
                  if not ((ring[i - 1][0] == p[0] == ring[(i + 1) % len(ring)][0]) or
                          (ring[i - 1][1] == p[1] == ring[(i + 1) % len(ring)][1]))]
        if len(simple) >= 4:
            rings.append(simple)
    return rings


def ring_area(ring) -> float:
    """Signed area (shoelace): outer rings of trace_rings go counter-clockwise (> 0), holes clockwise (< 0)."""
    return sum(ring[i - 1][0] * p[1] - p[0] * ring[i - 1][1] for i, p in enumerate(ring)) / 2.0


def inside(point, ring) -> bool:
    x, y = point
    hit = False
    for i, (x1, y1) in enumerate(ring):
        x0, y0 = ring[i - 1]
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
            hit = not hit
    return hit


def to_multipolygon(rings) -> list:
    """GeoJSON MultiPolygon coordinates: every burned patch with the unburned islands (holes) inside it."""
    outers = [[r] for r in rings if ring_area(r) > 0]
    for hole in (r for r in rings if ring_area(r) < 0):
        probe = ((hole[0][0] + hole[1][0]) / 2.0, (hole[0][1] + hole[1][1]) / 2.0)
        owner = next((poly for poly in sorted(outers, key=lambda p: ring_area(p[0])) if inside(probe, poly[0])), None)
        if owner is not None:
            owner.append(hole)
    return outers


def build_case(key: str, case: dict) -> tuple[dict, list]:
    source, points, pixel_km = fetch_points(key, case)
    out = {k: v for k, v in case.items() if k not in ("window_days", "box_km")}
    if not points:
        return out, []
    cell_km = pixel_km
    cells = to_cells(points, case["lat"], cell_km)
    groups = components(set(cells), reach=2)
    main = groups[0]
    keep = set(main)
    for g in groups[1:]:
        if len(g) >= 0.3 * len(main):  # друге велике вогнище тієї ж пожежі (комплекс пожеж)
            keep |= g
    kept_points = sorted((i for c in keep for i in cells[c]), key=lambda i: points[i]["date"])
    area_cells = close_gaps(keep, 2)
    kx = KM_PER_DEG * math.cos(math.radians(case["lat"])) / cell_km
    ky = KM_PER_DEG / cell_km
    polygons = to_multipolygon(trace_rings(area_cells))
    coords = [[[[round(x / kx, 4), round(y / ky, 4)] for x, y in ring + [ring[0]]] for ring in poly]
              for poly in polygons]
    dates = sorted({points[i]["date"] for i in kept_points})
    start = date.fromisoformat(dates[0])
    daily = defaultdict(int)
    for i in kept_points:
        daily[points[i]["date"]] += 1

    out["perimeter"] = {"type": "MultiPolygon", "coordinates": coords}
    # The marker goes to the middle of what really burned (median of the satellite points).
    lats = sorted(points[i]["lat"] for i in kept_points)
    lons = sorted(points[i]["lon"] for i in kept_points)
    out["lat"], out["lon"] = round(lats[len(lats) // 2], 3), round(lons[len(lons) // 2], 3)
    out["satellite"] = {
        "source": f"NASA FIRMS {source.replace('_SP', '').replace('_', ' ')} (архів)",
        "pixel_m": round(pixel_km * 1000),
        "detections": len(kept_points),
        "first": dates[0],
        "last": dates[-1],
        "days_burning": len(dates),
        "area_ha": round(len(area_cells) * cell_km * cell_km * 100),
        "daily": [[d, daily[d]] for d in dates],
    }
    step = max(1, math.ceil(len(kept_points) / MAX_POINTS_PER_FIRE))
    compact = [[round(points[i]["lat"], 4), round(points[i]["lon"], 4),
                (date.fromisoformat(points[i]["date"]) - start).days, round(points[i]["frp"], 1)]
               for i in kept_points[::step]]
    return out, compact


def main():
    key = firms_key()
    with open(CASES_PATH, encoding="utf-8") as f:
        cases = json.load(f)
    fires, points = [], {}
    for case in cases:
        if not case.get("window_days"):
            print(f"{case['id']}: до супутникової ери, без контуру")
            fires.append({k: v for k, v in case.items() if k not in ("window_days", "box_km")})
            continue
        print(f"{case['id']}: {case['window_days']} днів від {case['start']}…")
        fire, compact = build_case(key, case)
        sat = fire.get("satellite")
        if sat:
            print(f"    {sat['detections']} точок, {sat['days_burning']} днів, за супутником ~{sat['area_ha']:,} га"
                  f" (офіційно {case['area_ha']:,} га), ділянок у контурі: {len(fire['perimeter']['coordinates'])}")
            points[case["id"]] = compact
        fires.append(fire)

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump({"source": "NASA FIRMS (архів) і відкриті джерела", "fires": fires}, f, ensure_ascii=False,
                  separators=(",", ":"))
    with gzip.open(POINTS_PATH, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(points, f, separators=(",", ":"))
    print(f"Готово: {OUT_PATH} ({os.path.getsize(OUT_PATH) / 1e3:.0f} КБ), "
          f"{POINTS_PATH} ({os.path.getsize(POINTS_PATH) / 1e3:.0f} КБ)")


if __name__ == "__main__":
    main()
