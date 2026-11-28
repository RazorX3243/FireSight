"""FireSight backend.

Day 1: health check, weather for any point on Earth (Open-Meteo),
place search (OpenStreetMap Nominatim), NASA FIRMS key status.
The frontend is served from the same server, so one command runs everything.
"""

import os
import time
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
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

HTTP_TIMEOUT = httpx.Timeout(15.0)
USER_AGENT = "FireSight/0.1 (student wildfire project)"

app = FastAPI(title="FireSight API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)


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


# Frontend (must be mounted last so /api/* routes win).
app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
