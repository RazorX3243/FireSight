"""FireSight backend.

Day 1: health check, weather for any point on Earth (Open-Meteo),
place search (OpenStreetMap Nominatim), NASA FIRMS key status.
Day 2: active fires worldwide from NASA FIRMS (/api/fires), cached.
The frontend is served from the same server, so one command runs everything.
"""

import asyncio
import csv
import io
import json
import os
import time
from collections import defaultdict
from datetime import date, datetime, timezone
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR.parent / "frontend"

load_dotenv(BASE_DIR / ".env")
FIRMS_KEY = os.getenv("FIRMS_KEY", "").strip()

# NASA FIRMS allows 5000 transactions per 10 minutes per MAP_KEY.
# A world-wide request counts as several transactions, so FIRMS data
# must always go through the cache (used from day 2).
FIRMS_LIMIT_PER_10_MIN = 5000
FIRMS_CACHE_SECONDS = 30 * 60
FIRMS_BASE_URL = "https://firms.modaps.eosdis.nasa.gov"

# Suomi NPP near-real-time data stopped on 2026-11-02, so NOAA-21 is the default.
FIRMS_SOURCES = {
    "VIIRS_NOAA21_NRT": "VIIRS NOAA-21",
    "VIIRS_NOAA20_NRT": "VIIRS NOAA-20",
    "MODIS_NRT": "MODIS Terra/Aqua",
}
FIRMS_DEFAULT_SOURCE = "VIIRS_NOAA21_NRT"

# The FIRMS area API accepts 1..5 *calendar dates* (UTC), and "1" means only today
# (almost empty right after midnight). For a rolling "last N x 24 hours" window we
# fetch N+1 dates and filter by time ourselves, so N is at most 4.
FIRMS_API_MAX_DATES = 5
FIRMS_MAX_DAYS = FIRMS_API_MAX_DATES - 1

# Order of values in every fire row sent to the frontend (compact arrays, not objects).
FIRE_FIELDS = ["lat", "lon", "frp", "confidence", "time", "day"]
CONFIDENCE_LEVELS = {"l": 0, "n": 1, "h": 2}  # 0 = low, 1 = nominal, 2 = high

HTTP_TIMEOUT = httpx.Timeout(15.0)
USER_AGENT = "FireSight/0.1 (student wildfire project)"

app = FastAPI(title="FireSight API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)
# Fire data is a few MB of JSON; gzip makes it several times smaller.
app.add_middleware(GZipMiddleware, minimum_size=1000)


class TTLCache:
    """Tiny in-memory cache: key -> (expires_at, value)."""

    def __init__(self) -> None:
        self._data: dict[str, tuple[float, object]] = {}

    def get(self, key: str):
        item = self._data.get(key)
        if item is None:
            return None
        expires_at, value = item
        if time.time() > expires_at:
            del self._data[key]
            return None
        return value

    def set(self, key: str, value, ttl_seconds: float) -> None:
        self._data[key] = (time.time() + ttl_seconds, value)


cache = TTLCache()


async def fetch_json(url: str, params: dict) -> dict | list:
    try:
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            response = await client.get(url, params=params)
            response.raise_for_status()
            return response.json()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Зовнішній сервіс недоступний: {exc}") from exc


@app.get("/api/health")
async def health():
    return {"status": "ok", "firms_key_configured": bool(FIRMS_KEY)}


@app.get("/api/weather")
async def weather(
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
):
    """Current weather at any point on Earth (Open-Meteo, no key needed)."""
    key = f"weather:{lat:.2f}:{lon:.2f}"
    cached = cache.get(key)
    if cached is not None:
        return cached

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
    """Find a place anywhere in the world (OpenStreetMap Nominatim)."""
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
    """How many FIRMS transactions are used in the current 10-minute window."""
    if not FIRMS_KEY:
        raise HTTPException(status_code=503, detail="FIRMS_KEY не задано в backend/.env")
    data = await fetch_json(
        "https://firms.modaps.eosdis.nasa.gov/mapserver/mapkey_status/",
        {"MAP_KEY": FIRMS_KEY},
    )
    return {"limit": FIRMS_LIMIT_PER_10_MIN, "nasa": data}


# ---------------------------------------------------------------------------
# Active fires (NASA FIRMS)
# ---------------------------------------------------------------------------

def _confidence_level(raw: str) -> int:
    """VIIRS gives l/n/h; MODIS gives 0..100. Both become 0 (low) / 1 (nominal) / 2 (high)."""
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
    """FIRMS CSV -> list of (lat, lon, frp, confidence, unix_time, is_day)."""
    day_start: dict[str, int] = {}  # "2026-11-29" -> unix time of 00:00 UTC (parsed once per date)
    rows = []
    for row in csv.DictReader(io.StringIO(text)):
        try:
            acq_date = row["acq_date"]
            if acq_date not in day_start:
                day_start[acq_date] = int(
                    datetime.combine(date.fromisoformat(acq_date), datetime.min.time(), timezone.utc).timestamp()
                )
            hhmm = int(row["acq_time"])  # e.g. 1431 -> 14:31 UTC
            unix_time = day_start[acq_date] + (hhmm // 100) * 3600 + (hhmm % 100) * 60
            rows.append((
                round(float(row["latitude"]), 3),   # 3 decimals ~ 100 m, enough for 375 m pixels
                round(float(row["longitude"]), 3),
                round(float(row["frp"] or 0), 1),   # fire radiative power, MW
                _confidence_level(row.get("confidence", "")),
                unix_time,
                1 if row.get("daynight") == "D" else 0,
            ))
        except (KeyError, ValueError):
            continue  # skip a broken line instead of failing the whole dataset
    return rows


# (source, dates) -> (fetched_at, rows). Kept after expiry as a fallback if NASA is down.
_fires_cache: dict[tuple[str, int], tuple[float, list[tuple]]] = {}
# One lock per dataset: many visitors at once still cause only one request to NASA.
_fires_locks: dict[tuple[str, int], asyncio.Lock] = defaultdict(asyncio.Lock)


async def get_firms_rows(source: str, dates: int) -> tuple[list[tuple], float, bool]:
    """Returns (rows, fetched_at, is_stale). Calls NASA at most once per FIRMS_CACHE_SECONDS."""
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
            # FIRMS reports some errors (bad key, limit exceeded) as plain text with HTTP 200.
            if not text.startswith("latitude"):
                raise ValueError(text.strip()[:200] or "empty response")
            rows = await asyncio.to_thread(parse_firms_csv, text)
        except (httpx.HTTPError, ValueError) as exc:
            if cached:
                return cached[1], cached[0], True  # NASA is unavailable: serve the last good data
            raise HTTPException(status_code=502, detail=f"NASA FIRMS недоступний: {exc}") from exc

        fetched_at = time.time()
        _fires_cache[key] = (fetched_at, rows)
        return rows, fetched_at, False


@app.get("/api/fires")
async def fires(
    days: int = Query(1, ge=1, le=FIRMS_MAX_DAYS, description="Rolling window: last N x 24 hours"),
    source: str = Query(FIRMS_DEFAULT_SOURCE),
    include_low: bool = Query(False, description="Include low-confidence detections (often false alarms)"),
):
    """Active fires worldwide for the last `days` x 24 hours, as compact arrays."""
    if source not in FIRMS_SOURCES:
        raise HTTPException(status_code=400, detail=f"Невідоме джерело. Доступні: {', '.join(FIRMS_SOURCES)}")
    if not FIRMS_KEY:
        raise HTTPException(status_code=503, detail="FIRMS_KEY не задано в backend/.env")

    rows, fetched_at, stale = await get_firms_rows(source, days + 1)
    since = int(time.time()) - days * 24 * 3600
    selected = [r for r in rows if r[4] >= since and (include_low or r[3] > 0)]

    payload = {
        "source": source,
        "source_name": FIRMS_SOURCES[source],
        "days": days,
        "fetched_at": int(fetched_at),
        "stale": stale,
        "count": len(selected),
        "fields": FIRE_FIELDS,
        "fires": selected,
    }
    # json.dumps directly: FastAPI's default encoder is slow for ~100k rows.
    return Response(content=json.dumps(payload, separators=(",", ":")), media_type="application/json")


# Frontend (must be mounted last so /api/* routes win).
app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
