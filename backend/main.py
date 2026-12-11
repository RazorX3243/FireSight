import asyncio
import csv
import gzip
import io
import json
import math
import os
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import landcover
import risk
import simulate
import terrain

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR.parent / "frontend"

load_dotenv(BASE_DIR / ".env")
FIRMS_KEY = os.getenv("FIRMS_KEY", "").strip()

FIRMS_LIMIT_PER_10_MIN = 5000
FIRMS_CACHE_SECONDS = 30 * 60
FIRMS_BASE_URL = "https://firms.modaps.eosdis.nasa.gov"

FIRMS_SOURCES = {
    "VIIRS_NOAA21_NRT": "VIIRS NOAA-21",
    "VIIRS_NOAA20_NRT": "VIIRS NOAA-20",
    "MODIS_NRT": "MODIS Terra/Aqua",
}
FIRMS_DEFAULT_SOURCE = "VIIRS_NOAA21_NRT"

FIRMS_API_MAX_DATES = 5
FIRMS_MAX_DAYS = FIRMS_API_MAX_DATES - 1

FIRE_FIELDS = ["lat", "lon", "frp", "confidence", "time", "day"]
CONFIDENCE_LEVELS = {"l": 0, "n": 1, "h": 2}

SINGLE_FIRE_RADIUS_KM = 1.5

RISK_PAST_DAYS = 30
RISK_FORECAST_DAYS = 7
RISK_DAILY_VARS = "temperature_2m_max,relative_humidity_2m_min,wind_speed_10m_mean,precipitation_sum"
RISK_CACHE_SECONDS = 6 * 60 * 60
OPEN_METEO_BATCH = 100

GRID_STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 15, 20, 30]
GRID_MAX_CELLS = 120

HTTP_TIMEOUT = httpx.Timeout(15.0)
USER_AGENT = "THERMA/0.1 (student wildfire project)"

app = FastAPI(title="THERMA API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=1000)


class TTLCache:

    def __init__(self) -> None:
        self._data: dict[str, tuple[float, object]] = {}

    STALE_SECONDS = 2 * 24 * 60 * 60
    MAX_ITEMS = 200_000

    def get(self, key: str):
        item = self._data.get(key)
        if item is None:
            return None
        expires_at, value = item
        if time.time() > expires_at:
            return None
        return value

    def get_stale(self, key: str):
        item = self._data.get(key)
        if item is None or time.time() > item[0] + self.STALE_SECONDS:
            return None
        return item[1]

    def set(self, key: str, value, ttl_seconds: float) -> None:
        if len(self._data) >= self.MAX_ITEMS:
            now = time.time()
            self._data = {k: v for k, v in self._data.items() if now <= v[0] + self.STALE_SECONDS}
        self._data[key] = (time.time() + ttl_seconds, value)


cache = TTLCache()


RETRY_DELAYS = (0.7, 2.0)


def _service_error(url: str, exc: Exception) -> str:
    service = httpx.URL(url).host.replace("api.", "")
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        if code in (429, 503):
            return f"{service} зараз перевантажений ({code}). Спробуйте за хвилину."
        return f"{service} відповів помилкою {code}."
    if isinstance(exc, httpx.TimeoutException):
        return f"{service} не відповів вчасно. Спробуйте за хвилину."
    return f"Немає зв'язку з {service} ({type(exc).__name__}). Спробуйте за хвилину."


async def fetch_json(url: str, params: dict) -> dict | list:
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
        for attempt in range(len(RETRY_DELAYS) + 1):
            try:
                response = await client.get(url, params=params)
                response.raise_for_status()
                return response.json()
            except httpx.HTTPError as exc:
                permanent = (isinstance(exc, httpx.HTTPStatusError)
                        and exc.response.status_code not in (429, 500, 502, 503, 504))
                if permanent or attempt == len(RETRY_DELAYS):
                    raise HTTPException(status_code=502, detail=_service_error(url, exc)) from exc
                await asyncio.sleep(RETRY_DELAYS[attempt])


@app.get("/api/health")
async def health():
    return {"status": "ok", "firms_key_configured": bool(FIRMS_KEY)}


@app.get("/api/weather")
async def weather(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
):
    key = f"weather:{lat:.2f}:{lon:.2f}"
    cached = cache.get(key)
    if cached is not None:
        return cached

    try:
        data = await fetch_json(
            "https://api.open-meteo.com/v1/forecast",
            {
            "latitude": lat,
            "longitude": lon,
            "current": ",".join([
                "temperature_2m",
                "apparent_temperature",
                "relative_humidity_2m",
                "precipitation",
                "wind_speed_10m",
                "wind_direction_10m",
                "wind_gusts_10m",
            ]),
            "wind_speed_unit": "kmh",
            "timezone": "auto",
            },
        )
    except HTTPException:
        stale = cache.get_stale(key)
        if stale is None:
            raise
        return {**stale, "stale": True}
    current = data.get("current", {})
    result = {
        "lat": lat,
        "lon": lon,
        "time": current.get("time"),
        "timezone": data.get("timezone"),
        "temperature": current.get("temperature_2m"),
        "feels_like": current.get("apparent_temperature"),
        "humidity": current.get("relative_humidity_2m"),
        "precipitation": current.get("precipitation"),
        "wind_speed": current.get("wind_speed_10m"),
        "wind_direction": current.get("wind_direction_10m"),
        "wind_gusts": current.get("wind_gusts_10m"),
    }
    cache.set(key, result, ttl_seconds=10 * 60)
    return result


@app.get("/api/search")
async def search(q: str = Query(..., min_length=2, max_length=100)):
    key = f"search:{q.lower().strip()}"
    cached = cache.get(key)
    if cached is not None:
        return cached

    data = await fetch_json(
        "https://nominatim.openstreetmap.org/search",
        {"q": q, "format": "json", "limit": 5, "accept-language": "uk,en"},
    )
    result = [
        {
            "name": item.get("display_name"),
            "lat": float(item["lat"]),
            "lon": float(item["lon"]),
            "bbox": [float(v) for v in item.get("boundingbox", [])],
        }
        for item in data
    ]
    cache.set(key, result, ttl_seconds=24 * 60 * 60)
    return result


@app.get("/api/firms/status")
async def firms_status():
    if not FIRMS_KEY:
        raise HTTPException(status_code=503, detail="FIRMS_KEY не задано в backend/.env")
    data = await fetch_json(
        "https://firms.modaps.eosdis.nasa.gov/mapserver/mapkey_status/",
        {"MAP_KEY": FIRMS_KEY},
    )
    return {"limit": FIRMS_LIMIT_PER_10_MIN, "nasa": data}


def _confidence_level(raw: str) -> int:
    if raw in CONFIDENCE_LEVELS:
        return CONFIDENCE_LEVELS[raw]
    try:
        value = int(raw)
    except ValueError:
        return 1
    if value < 30:
        return 0
    if value >= 80:
        return 2
    return 1


def parse_firms_csv(text: str) -> list[tuple]:
    day_start: dict[str, int] = {}
    rows = []
    for row in csv.DictReader(io.StringIO(text)):
        try:
            acq_date = row["acq_date"]
            if acq_date not in day_start:
                day_start[acq_date] = int(
                    datetime.combine(date.fromisoformat(acq_date), datetime.min.time(), timezone.utc).timestamp()
                )
            hhmm = int(row["acq_time"])
            unix_time = day_start[acq_date] + (hhmm // 100) * 3600 + (hhmm % 100) * 60
            rows.append((
                round(float(row["latitude"]), 3),
                round(float(row["longitude"]), 3),
                round(float(row["frp"] or 0), 1),
                _confidence_level(row.get("confidence", "")),
                unix_time,
                1 if row.get("daynight") == "D" else 0,
            ))
        except (KeyError, ValueError):
            continue
    return rows


_fires_cache: dict[tuple[str, int], tuple[float, list[tuple]]] = {}
_fires_locks: dict[tuple[str, int], asyncio.Lock] = defaultdict(asyncio.Lock)


FIRMS_DISK_DIR = BASE_DIR / "data" / "cache"


def _firms_disk_path(source: str, dates: int) -> Path:
    return FIRMS_DISK_DIR / f"firms_{source}_{dates}.csv.gz"


def _firms_from_disk(source: str, dates: int) -> tuple[float, list[tuple]] | None:
    path = _firms_disk_path(source, dates)
    try:
        text = gzip.decompress(path.read_bytes()).decode("utf-8")
        return path.stat().st_mtime, parse_firms_csv(text)
    except (OSError, ValueError, EOFError):
        return None


def _firms_to_disk(source: str, dates: int, text: str) -> None:
    try:
        FIRMS_DISK_DIR.mkdir(parents=True, exist_ok=True)
        tmp = _firms_disk_path(source, dates).with_suffix(".tmp")
        tmp.write_bytes(gzip.compress(text.encode("utf-8"), compresslevel=6))
        tmp.replace(_firms_disk_path(source, dates))
    except OSError:
        pass


async def get_firms_rows(source: str, dates: int) -> tuple[list[tuple], float, bool]:
    key = (source, dates)
    async with _fires_locks[key]:
        cached = _fires_cache.get(key)
        if cached and time.time() - cached[0] < FIRMS_CACHE_SECONDS:
            return cached[1], cached[0], False

        url = f"{FIRMS_BASE_URL}/api/area/csv/{FIRMS_KEY}/{source}/world/{dates}"
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60.0), headers={"User-Agent": USER_AGENT}) as client:
                response = await client.get(url)
                response.raise_for_status()
            text = response.text
            if not text.startswith("latitude"):
                raise ValueError(text.strip()[:200] or "empty response")
            rows = await asyncio.to_thread(parse_firms_csv, text)
        except (httpx.HTTPError, ValueError) as exc:
            if not cached:
                cached = await asyncio.to_thread(_firms_from_disk, source, dates)
                if cached:
                    _fires_cache[key] = cached
            if cached:
                return cached[1], cached[0], True
            raise HTTPException(status_code=502, detail=f"NASA FIRMS недоступний: {exc}") from exc
        await asyncio.to_thread(_firms_to_disk, source, dates, text)

        fetched_at = time.time()
        _fires_cache[key] = (fetched_at, rows)
        return rows, fetched_at, False


def drop_single_fires(rows: list[tuple]) -> list[tuple]:
    cell_deg = SINGLE_FIRE_RADIUS_KM / 111.32
    buckets: dict[tuple[int, int], list[int]] = defaultdict(list)
    for i, row in enumerate(rows):
        buckets[(int(math.floor(row[0] / cell_deg)), int(math.floor(row[1] / cell_deg)))].append(i)

    r2 = SINGLE_FIRE_RADIUS_KM ** 2
    kept = []
    for i, row in enumerate(rows):
        lat, lon = row[0], row[1]
        km_lon = 111.32 * math.cos(math.radians(lat))
        span = min(int(1.0 / max(math.cos(math.radians(lat)), 0.05)) + 1, 40)
        by, bx = int(math.floor(lat / cell_deg)), int(math.floor(lon / cell_deg))
        found = False
        for dy in (-1, 0, 1):
            for dx in range(-span, span + 1):
                for j in buckets.get((by + dy, bx + dx), ()):
                    if j == i:
                        continue
                    other = rows[j]
                    d_lat = (other[0] - lat) * 111.32
                    d_lon = (other[1] - lon) * km_lon
                    if d_lat * d_lat + d_lon * d_lon <= r2:
                        found = True
                        break
                if found:
                    break
            if found:
                break
        if found:
            kept.append(row)
    return kept


_no_single_cache: dict[tuple, list[tuple]] = {}


@app.get("/api/fires")
async def fires(
    days: int = Query(1, ge=1, le=FIRMS_MAX_DAYS, description="Rolling window: last N x 24 hours"),
    source: str = Query(FIRMS_DEFAULT_SOURCE),
    include_low: bool = Query(False, description="Include low-confidence detections (often false alarms)"),
    include_single: bool = Query(False, description="Include isolated single detections (micro-fires)"),
):
    if source not in FIRMS_SOURCES:
        raise HTTPException(status_code=400, detail=f"Невідоме джерело. Доступні: {', '.join(FIRMS_SOURCES)}")
    if not FIRMS_KEY:
        raise HTTPException(status_code=503, detail="FIRMS_KEY не задано в backend/.env")

    rows, fetched_at, stale = await get_firms_rows(source, days + 1)
    since = int(time.time()) - days * 24 * 3600
    selected = [r for r in rows if r[4] >= since and (include_low or r[3] > 0)]
    total = len(selected)

    if not include_single:
        key = (source, days, include_low, fetched_at, since // 600)
        cached = _no_single_cache.get(key)
        if cached is None:
            cached = await asyncio.to_thread(drop_single_fires, selected)
            if len(_no_single_cache) > 16:
                _no_single_cache.clear()
            _no_single_cache[key] = cached
        selected = cached

    payload = {
        "source": source,
        "source_name": FIRMS_SOURCES[source],
        "days": days,
        "fetched_at": int(fetched_at),
        "stale": stale,
        "single_removed": total - len(selected),
        "count": len(selected),
        "fields": FIRE_FIELDS,
        "fires": selected,
    }
    return Response(content=json.dumps(payload, separators=(",", ":")), media_type="application/json")


def _risk_key(lat: float, lon: float) -> str:
    return f"risk:{lat:.4f}:{lon:.4f}"


async def fetch_risk_points(points: list[tuple[float, float]]) -> list[dict]:
    results: dict[tuple[float, float], dict] = {}
    missing = []
    for point in dict.fromkeys(points):
        cached = cache.get(_risk_key(*point))
        if cached is not None:
            results[point] = cached
        else:
            missing.append(point)

    for start in range(0, len(missing), OPEN_METEO_BATCH):
        chunk = missing[start:start + OPEN_METEO_BATCH]
        try:
            data = await fetch_json(
                "https://api.open-meteo.com/v1/forecast",
                {
                    "latitude": ",".join(f"{lat:.4f}" for lat, _ in chunk),
                    "longitude": ",".join(f"{lon:.4f}" for _, lon in chunk),
                    "daily": RISK_DAILY_VARS,
                    "past_days": RISK_PAST_DAYS,
                    "forecast_days": RISK_FORECAST_DAYS,
                    "timezone": "auto",
                    "wind_speed_unit": "kmh",
                },
            )
        except HTTPException:
            stale = {p: cache.get_stale(_risk_key(*p)) for p in chunk}
            if any(v is None for v in stale.values()):
                raise
            results.update(stale)
            continue
        if isinstance(data, dict):
            data = [data]
        for point, item in zip(chunk, data):
            if item.get("elevation") == 0:
                value = {"sea": True}
            else:
                value = {"sea": False, **risk.compute_risk(point[0], item["daily"], RISK_PAST_DAYS)}
            cache.set(_risk_key(*point), value, RISK_CACHE_SECONDS)
            results[point] = value

    return [results[point] for point in points]


@app.get("/api/risk")
async def risk_point(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
):
    point = (round(lat, 2), round(lon, 2))
    cover = landcover.point_landcover(lat, lon)
    [result] = await fetch_risk_points([point])
    if result["sea"] or cover["water"]:
        return {"lat": lat, "lon": lon, "sea": True, "now": None, "factors": None, "forecast": [],
                "landcover": cover}

    forecast = []
    for day in result["forecast"]:
        index = landcover.adjust_index(day["index"], cover["factor"])
        level, label = risk.index_level(index)
        forecast.append({**day, "index": index, "level": level, "label": label, "weather_index": day["index"]})
    return {"lat": lat, "lon": lon, "sea": False, "now": forecast[0] if forecast else None,
            "factors": result["factors"], "forecast": forecast, "landcover": cover}


def _grid_step(south: float, west: float, north: float, east: float) -> float:
    for step in GRID_STEPS:
        rows = math.ceil(north / step) - math.floor(south / step)
        cols = math.ceil(east / step) - math.floor(west / step)
        if rows * cols <= GRID_MAX_CELLS:
            return step
    return GRID_STEPS[-1]


@app.get("/api/risk/grid")
async def risk_grid(
    south: float = Query(..., ge=-90, le=90),
    west: float = Query(..., ge=-180, le=180),
    north: float = Query(..., ge=-90, le=90),
    east: float = Query(..., ge=-180, le=180),
    day: int = Query(0, ge=0, le=RISK_FORECAST_DAYS - 1, description="0 = today"),
):
    if north <= south or east <= west:
        raise HTTPException(status_code=400, detail="Потрібно south < north і west < east")
    south, north = max(south, -85.0), min(north, 85.0)

    step = _grid_step(south, west, north, east)
    s = round(max(math.floor(south / step) * step, -90.0), 6)
    n = round(min(math.ceil(north / step) * step, 90.0), 6)
    w = round(max(math.floor(west / step) * step, -180.0), 6)
    e = round(min(math.ceil(east / step) * step, 180.0), 6)
    rows = round((n - s) / step)
    cols = round((e - w) / step)

    points = [
        (round(n - (r + 0.5) * step, 4), round(w + (c + 0.5) * step, 4))
        for r in range(rows)
        for c in range(cols)
    ]
    samples = max(2, min(12, round(step / 0.1) + 1))
    factors = [
        landcover.area_factor(n - (r + 1) * step, w + c * step, n - r * step, w + (c + 1) * step, samples)[0]
        for r in range(rows)
        for c in range(cols)
    ]
    land_points = [p for p, f in zip(points, factors) if f is not None]
    land_results = dict(zip(land_points, await fetch_risk_points(land_points))) if land_points else {}

    values = []
    for r in range(rows):
        row = []
        for c in range(cols):
            factor = factors[r * cols + c]
            result = land_results.get(points[r * cols + c]) if factor is not None else None
            forecast = result["forecast"] if result and not result["sea"] else []
            row.append(landcover.adjust_index(forecast[day]["index"], factor) if day < len(forecast) else None)
        values.append(row)

    return {
        "day": day,
        "date": (datetime.now(timezone.utc).date() + timedelta(days=day)).isoformat(),
        "step": step,
        "rows": rows,
        "cols": cols,
        "south": s,
        "west": w,
        "north": n,
        "east": e,
        "values": values,
    }


HISTORY_PATH = BASE_DIR / "data" / "history.json"
HISTORY_POINTS_PATH = BASE_DIR / "data" / "history_points.json.gz"
_history: dict | None = None
_history_points: dict | None = None


def _load_history() -> tuple[dict, dict]:
    global _history, _history_points
    if _history is None:
        _history = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
        _history_points = json.loads(gzip.decompress(HISTORY_POINTS_PATH.read_bytes()).decode("utf-8"))
    return _history, _history_points


@app.get("/api/fires/history")
async def fires_history(id: str | None = Query(None, description="One fire with its satellite points")):
    history, points = _load_history()
    if id is None:
        return Response(content=json.dumps(history, ensure_ascii=False, separators=(",", ":")),
                        media_type="application/json")
    fire = next((f for f in history["fires"] if f["id"] == id), None)
    if fire is None:
        raise HTTPException(status_code=404, detail=f"Немає пожежі з id «{id}»")
    detail = {**fire, "points_fields": ["lat", "lon", "day", "frp"], "points": points.get(id, [])}
    return Response(content=json.dumps(detail, ensure_ascii=False, separators=(",", ":")),
                    media_type="application/json")


ORNL_URL = "https://modis.ornl.gov/rst/api/v1/MCD12Q1"
ORNL_CACHE_SECONDS = 7 * 24 * 3600
ORNL_TIMEOUT_SECONDS = 5.0
SIM_MAX_HOURS = 72
SIM_CACHE_SECONDS = 30 * 60
ESRI_YEAR = 2025


class SimulateRequest(BaseModel):
    lat: float = Field(..., ge=-85, le=85)
    lon: float = Field(..., ge=-180, le=180)
    hours: int = Field(24, ge=1, le=SIM_MAX_HOURS)


async def modis_latest_date(lat: float, lon: float) -> str:
    cached = cache.get("ornl:date")
    if cached:
        return cached
    data = await fetch_json(f"{ORNL_URL}/dates", {"latitude": lat, "longitude": lon})
    latest = data["dates"][-1]["modis_date"]
    cache.set("ornl:date", latest, ORNL_CACHE_SECONDS)
    return latest


async def modis_patch(lat: float, lon: float, km: int) -> landcover.ModisPatch | None:
    key = f"ornl:{lat:.3f}:{lon:.3f}:{km}"
    cached = cache.get(key)
    if cached is not None:
        return cached
    async def fetch() -> landcover.ModisPatch:
        modis_date = await modis_latest_date(lat, lon)
        async with httpx.AsyncClient(headers={"User-Agent": USER_AGENT, "Accept": "application/json"}) as client:
            response = await client.get(f"{ORNL_URL}/subset", params={
                "latitude": lat, "longitude": lon, "band": "LC_Type1",
                "startDate": modis_date, "endDate": modis_date,
                "kmAboveBelow": km, "kmLeftRight": km,
            })
            response.raise_for_status()
            return landcover.ModisPatch(response.json())

    try:
        patch = await asyncio.wait_for(fetch(), ORNL_TIMEOUT_SECONDS)
    except (TimeoutError, httpx.HTTPError, HTTPException, KeyError, IndexError, ValueError):
        return None
    cache.set(key, patch, ORNL_CACHE_SECONDS)
    return patch


async def hourly_forecast(lat: float, lon: float, hours: int) -> list[dict]:
    key = f"hourly:{lat:.2f}:{lon:.2f}:{hours}"
    try:
        data = await fetch_json(
            "https://api.open-meteo.com/v1/forecast",
            {
                "latitude": lat,
                "longitude": lon,
                "hourly": "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,precipitation,snow_depth",
                "forecast_hours": hours,
                "wind_speed_unit": "kmh",
                "timezone": "auto",
            },
        )
        cache.set(key, data, ttl_seconds=30 * 60)
    except HTTPException:
        data = cache.get_stale(key)
        if data is None:
            raise
    h = data["hourly"]
    out = []
    for i, t in enumerate(h["time"]):
        values = [h["temperature_2m"][i], h["relative_humidity_2m"][i], h["wind_speed_10m"][i],
                  h["wind_direction_10m"][i]]
        if any(v is None for v in values):
            if out:
                out.append({**out[-1], "time": t})
            continue
        out.append({"time": t, "temperature": values[0], "humidity": values[1], "wind_speed": values[2],
                    "wind_direction": values[3], "precipitation": h["precipitation"][i] or 0.0,
                    "snow_depth": (h.get("snow_depth") or [None] * len(h["time"]))[i] or 0.0})
    if not out:
        raise HTTPException(status_code=502, detail="Open-Meteo не дав прогнозу погоди для симуляції")
    return out


@app.post("/api/simulate")
async def simulate_fire(body: SimulateRequest):
    lat, lon, hours = round(body.lat, 4), round(body.lon, 4), body.hours
    key = f"sim:{lat}:{lon}:{hours}"
    cached = cache.get(key)
    if cached is not None:
        return Response(content=cached, media_type="application/json")

    [state] = await fetch_risk_points([(round(lat, 2), round(lon, 2))])
    if state["sea"] or not state["now"]:
        raise HTTPException(status_code=400, detail="Тут вода. Оберіть точку на суходолі.")
    fwi_today = state["now"]["fwi"]

    weather = await hourly_forecast(lat, lon, hours)
    half_km = simulate.first_half_m(weather, hours, fwi_today["ffmc"], fwi_today["bui"]) / 1000.0
    patch = await modis_patch(lat, lon, min(100, math.ceil(half_km) + 1))

    def fuel_at(cell_lat: float, cell_lon: float) -> int:
        code = patch.class_at(cell_lat, cell_lon) if patch else None
        return code if code is not None else landcover.class_at(cell_lat, cell_lon)

    def fine_cover(south, west, north, east, rows, cols):
        return landcover.esri_cells(south, west, north, east, rows, cols, ESRI_YEAR)

    def relief(south, west, north, east, rows, cols, cell_m):
        return terrain.elevation_grid(south, west, north, east, rows, cols, cell_m)

    try:
        result = await asyncio.to_thread(
            simulate.run, lat, lon, min(hours, len(weather)), weather, fwi_today["ffmc"], fwi_today["bui"],
            fuel_at, fine_cover, relief,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    sources = [f"NASA MODIS MCD12Q1 {patch.date[:4]}, 463 м (ORNL)" if patch else "NASA MODIS MCD12Q1, карта 0,1°"]
    if result.pop("fine_cover"):
        sources.insert(0, f"Esri / Impact Observatory {ESRI_YEAR}, 10 м (Sentinel-2)")
    result["landcover_source"] = " + ".join(sources)
    result["terrain_source"] = terrain.SOURCE if result["summary"]["relief"] else None
    content = json.dumps(result, separators=(",", ":"))
    cache.set(key, content, SIM_CACHE_SECONDS)
    return Response(content=content, media_type="application/json")


WARM_RISK_POINTS = [(50.45, 30.52), (51.3, 29.7), (46.64, 32.61), (34.07, -118.54), (-33.87, 151.21)]
_warmup_task: asyncio.Task | None = None


async def warm_up() -> None:
    steps = [
        ("пожежі за 24 год", get_firms_rows(FIRMS_DEFAULT_SOURCE, 2) if FIRMS_KEY else None),
        ("ризик у демо-точках", fetch_risk_points(WARM_RISK_POINTS)),
        ("ризик на карті світу", risk_grid(south=-60.0, west=-180.0, north=80.0, east=180.0, day=0)),
        ("історичні пожежі", asyncio.to_thread(_load_history)),
    ]
    for name, job in steps:
        if job is None:
            continue
        started = time.time()
        try:
            await job
            print(f"[warm-up] {name}: {time.time() - started:.1f} с", flush=True)
        except Exception as exc:
            print(f"[warm-up] {name}: не вдалося ({exc})", flush=True)


@app.on_event("startup")
async def start_warm_up() -> None:
    global _warmup_task
    if os.getenv("THERMA_NO_WARMUP") != "1":
        _warmup_task = asyncio.create_task(warm_up())


app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
