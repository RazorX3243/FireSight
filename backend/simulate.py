import heapq
import math
import random

import landcover
import risk
import terrain

GRID_CELLS = 151
MIN_HALF_M = 1500.0
MAX_HALF_M = 60000.0
MIN_CELL_M = 30.0
SNOW_STOP_M = 0.03
FUEL_VARIATION = 0.2

_NEIGHBOURS = []
for _dr in (-2, -1, 0, 1, 2):
    for _dc in (-2, -1, 0, 1, 2):
        if (_dr, _dc) == (0, 0) or (abs(_dr) == 2 and abs(_dc) == 2) or (abs(_dr) == 2 and _dc == 0) or (_dr == 0 and abs(_dc) == 2):
            continue
        sr = (_dr > 0) - (_dr < 0)
        sc = (_dc > 0) - (_dc < 0)
        if abs(_dr) == 1 and abs(_dc) == 1:
            between = [(_dr, 0), (0, _dc)]
        elif abs(_dc) == 2:
            between = [(0, sc), (_dr, sc)]
        elif abs(_dr) == 2:
            between = [(sr, 0), (sr, _dc)]
        else:
            between = []
        _NEIGHBOURS.append((_dr, _dc, math.hypot(_dr, _dc), math.atan2(_dc, -_dr), between))


def hourly_weather(weather: list[dict], ffmc_start: float) -> list[dict]:
    ffmc = ffmc_start
    out = []
    for w in weather:
        ffmc = risk.hourly_ffmc(w["temperature"], w["humidity"], w["wind_speed"], w["precipitation"], ffmc)
        isi_head = risk.isi(w["wind_speed"], ffmc)
        isi_back = isi_head * math.exp(-0.05039 * w["wind_speed"]) / math.exp(0.05039 * w["wind_speed"])
        snow = w.get("snow_depth", 0.0) >= SNOW_STOP_M
        if snow:
            isi_head = isi_back = 0.0
        out.append({**w, "ffmc": ffmc, "isi": isi_head, "isi_back": isi_back, "snow": snow})
    return out


def _directional_ros(head: float, back: float, lb: float, angle: float) -> float:
    a = (head + back) / 2.0
    if a <= 0:
        return 0.0
    c = (head - back) / 2.0
    b = a / lb
    cos, sin = math.cos(angle), math.sin(angle)
    qa = cos * cos / (a * a) + sin * sin / (b * b)
    qb = -2.0 * c * cos / (a * a)
    qc = c * c / (a * a) - 1.0
    return (-qb + math.sqrt(qb * qb - 4.0 * qa * qc)) / (2.0 * qa)


def _ros_tables(hours: list[dict], bui: float) -> list[list[list[float]]]:
    tables = []
    for w in hours:
        downwind = math.radians((w["wind_direction"] + 180.0) % 360.0)
        per_fuel = []
        for fuel in landcover.FUEL_KEYS:
            head = landcover.head_ros(fuel, w["isi"], bui)
            if head <= 0:
                per_fuel.append([0.0] * len(_NEIGHBOURS))
                continue
            back = landcover.head_ros(fuel, w["isi_back"], bui)
            lb = landcover.length_to_breadth(fuel, w["wind_speed"])
            per_fuel.append([_directional_ros(head, back, lb, bearing - downwind)
                             for _, _, _, bearing, _ in _NEIGHBOURS])
        tables.append(per_fuel)
    return tables


def _fastest_spread_m(hours: list[dict], bui: float) -> float:
    return sum(max(landcover.head_ros(f, w["isi"], bui) for f in ("grass", "shrub", "conifer")) * 60.0
               for w in hours)


def first_half_m(weather: list[dict], hours: int, ffmc_start: float, bui: float) -> float:
    hourly = hourly_weather(weather[:hours], ffmc_start)
    return min(MAX_HALF_M, max(MIN_HALF_M, _fastest_spread_m(hourly, bui) * 1.1 + 300.0))


def _grid(lat: float, lon: float, half_m: float) -> dict:
    cell_m = max(MIN_CELL_M, 2.0 * half_m / GRID_CELLS)
    n = GRID_CELLS
    dlat = cell_m / 111320.0
    dlon = cell_m / (111320.0 * max(0.05, math.cos(math.radians(lat))))
    north = lat + dlat * n / 2.0
    west = lon - dlon * n / 2.0
    return {"cell_m": cell_m, "rows": n, "cols": n, "dlat": dlat, "dlon": dlon,
            "north": north, "south": north - dlat * n, "west": west, "east": west + dlon * n}


def _spread(grid: dict, fuel: list[int], patchiness: list[float], tables, hours: int,
            elevation: list[float] | None = None) -> list[float]:
    rows, cols, cell = grid["rows"], grid["cols"], grid["cell_m"]
    burnable = [landcover.FUELS[landcover.FUEL_KEYS[f]]["ros"] != [] for f in fuel]
    inf = math.inf
    arrival = [inf] * (rows * cols)
    start = (rows // 2) * cols + cols // 2
    arrival[start] = 0.0
    heap = [(0.0, start)]
    last_hour = len(tables) - 1
    while heap:
        t, u = heapq.heappop(heap)
        if t > arrival[u] or t > hours:
            continue
        r, c = divmod(u, cols)
        table = tables[min(int(t), last_hour)]
        speed_u = table[fuel[u]]
        for k, (dr, dc, dist, _, between) in enumerate(_NEIGHBOURS):
            rr, cc = r + dr, c + dc
            if not (0 <= rr < rows and 0 <= cc < cols):
                continue
            v = rr * cols + cc
            if not burnable[v] or arrival[v] <= t:
                continue
            if between and not any(burnable[(r + br) * cols + (c + bc)] for br, bc in between):
                continue
            s_u = speed_u[k] * patchiness[u]
            s_v = table[fuel[v]][k] * patchiness[v]
            if s_u <= 0 or s_v <= 0:
                continue
            step = (dist * cell / 2.0) * (1.0 / s_u + 1.0 / s_v) / 60.0
            if elevation is not None:
                step /= terrain.slope_factor(elevation[v] - elevation[u], dist * cell)
            tv = t + step
            if tv < arrival[v] and tv <= hours:
                arrival[v] = tv
                heapq.heappush(heap, (tv, v))
    return arrival


def run(lat: float, lon: float, hours: int, weather: list[dict], ffmc_start: float, bui: float,
        fuel_at, fine_cover=None, relief=None) -> dict:
    hourly = hourly_weather(weather[:hours], ffmc_start)
    tables = _ros_tables(hourly, bui)
    rnd = random.Random(f"{lat:.4f},{lon:.4f}")

    half = first_half_m(weather, hours, ffmc_start, bui)
    attempts = 4
    for attempt in range(attempts):
        grid = _grid(lat, lon, half)
        rows, cols = grid["rows"], grid["cols"]
        fine = fine_cover(grid["south"], grid["west"], grid["north"], grid["east"], rows, cols) if fine_cover else None
        elevation = (relief(grid["south"], grid["west"], grid["north"], grid["east"], rows, cols, grid["cell_m"])
                     if relief else None)
        fuel, density = [], []
        for r in range(rows):
            cell_lat = grid["north"] - (r + 0.5) * grid["dlat"]
            for c in range(cols):
                code = fuel_at(cell_lat, grid["west"] + (c + 0.5) * grid["dlon"])
                if fine:
                    esri_class, share = fine[r * cols + c]
                    key = landcover.combine_fuel(code, esri_class, cell_lat)
                    density.append(max(0.15, share))
                else:
                    key = landcover.fuel_of_class(code, cell_lat)
                    density.append(1.0)
                fuel.append(landcover.FUEL_ID[key])
        start = (rows // 2) * cols + cols // 2
        if not landcover.FUELS[landcover.FUEL_KEYS[fuel[start]]]["ros"]:
            label = landcover.FUELS[landcover.FUEL_KEYS[fuel[start]]]["label"].lower()
            raise ValueError(f"У цій точці не горить: {label}. Оберіть місце з рослинністю.")
        patchiness = [(1.0 + FUEL_VARIATION * (2.0 * rnd.random() - 1.0)) * d for d in density]
        arrival = _spread(grid, fuel, patchiness, tables, hours, elevation)

        reach = 0.0
        cr, cc = rows // 2, cols // 2
        at_edge = False
        for i, t in enumerate(arrival):
            if t <= hours:
                r, c = divmod(i, cols)
                reach = max(reach, math.hypot(r - cr, c - cc) * grid["cell_m"])
                at_edge = at_edge or r in (0, rows - 1) or c in (0, cols - 1)
        if attempt == attempts - 1:
            break
        if at_edge and half < MAX_HALF_M:
            half = min(MAX_HALF_M, half * 2.0)
            continue
        new_half = max(MIN_HALF_M, reach * 1.3 + 2 * grid["cell_m"])
        if new_half >= half * 0.6:
            break
        half = new_half

    result = _result(lat, lon, hours, grid, fuel, arrival, hourly, bui, reach)
    result["fine_cover"] = bool(fine)
    result["summary"]["relief"] = _relief_summary(grid, elevation, arrival, hours)
    return result


def _relief_summary(grid: dict, elevation: list[float] | None, arrival: list[float], hours: int) -> dict | None:
    if elevation is None:
        return None
    rows, cols, cell = grid["rows"], grid["cols"], grid["cell_m"]
    burned = [i for i, t in enumerate(arrival) if t <= hours]
    steepest = 0.0
    for i in burned:
        r, c = divmod(i, cols)
        for dr, dc in ((0, 1), (1, 0)):
            rr, cc = r + dr, c + dc
            if rr < rows and cc < cols and arrival[rr * cols + cc] <= hours:
                steepest = max(steepest, abs(elevation[rr * cols + cc] - elevation[i]) / cell)
    heights = [elevation[i] for i in burned] or [elevation[(rows // 2) * cols + cols // 2]]
    return {
        "area_min_m": round(min(elevation)), "area_max_m": round(max(elevation)),
        "burned_min_m": round(min(heights)), "burned_max_m": round(max(heights)),
        "steepest_slope_pct": round(steepest * 100),
    }


def _result(lat, lon, hours, grid, fuel, arrival, hourly, bui, reach) -> dict:
    rows, cols = grid["rows"], grid["cols"]
    cell_ha = grid["cell_m"] ** 2 / 10000.0
    burning: list[list[list[int]]] = [[] for _ in range(hours + 1)]
    fuel_ha: dict[str, float] = {}
    arrival_grid = []
    for r in range(rows):
        row = []
        for c in range(cols):
            t = arrival[r * cols + c]
            if t <= hours:
                row.append(round(t, 2))
                burning[math.ceil(t)].append([r, c])
                key = landcover.FUEL_KEYS[fuel[r * cols + c]]
                fuel_ha[key] = fuel_ha.get(key, 0.0) + cell_ha
            else:
                row.append(None)
        arrival_grid.append(row)

    frames, area, total = [], [], 0
    for h in range(hours + 1):
        frames.append({"hour": h, "burning": burning[h], "burned": []})
        total += len(burning[h])
        area.append(round(total * cell_ha, 1))

    used = sorted(set(fuel))
    return {
        "lat": lat,
        "lon": lon,
        "hours": hours,
        "cell_m": round(grid["cell_m"], 1),
        "rows": rows,
        "cols": cols,
        "south": round(grid["south"], 6),
        "west": round(grid["west"], 6),
        "north": round(grid["north"], 6),
        "east": round(grid["east"], 6),
        "wind": [{"hour": h, "speed": w["wind_speed"], "direction": w["wind_direction"],
                  "temperature": w["temperature"], "humidity": w["humidity"],
                  "ffmc": round(w["ffmc"], 1), "isi": round(w["isi"], 1), "snow": w["snow"]}
                 for h, w in enumerate(hourly)],
        "frames": frames,
        "area_ha": area,
        "arrival": arrival_grid,
        "fuel": {
            "grid": [fuel[r * cols:(r + 1) * cols] for r in range(rows)],
            "legend": [{"id": i, "key": landcover.FUEL_KEYS[i], "label": landcover.FUELS[landcover.FUEL_KEYS[i]]["label"]}
                       for i in used],
        },
        "summary": {
            "area_ha": area[-1],
            "reach_km": round(reach / 1000.0, 2),
            "bui": round(bui, 1),
            "snow_hours": sum(1 for w in hourly if w["snow"]),
            "burned_by_fuel_ha": {k: round(v, 1) for k, v in sorted(fuel_ha.items(), key=lambda kv: -kv[1])},
        },
    }
