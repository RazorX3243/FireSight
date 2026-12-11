"""Reliability: when Open-Meteo or NASA is down, the server answers with the last good data.

Run from the project folder:  backend\\.venv\\Scripts\\python.exe -m unittest discover -s backend
No network: the outside services are replaced with fakes.
"""

import asyncio
import os
import tempfile
import time
import unittest
from pathlib import Path

os.environ["THERMA_NO_WARMUP"] = "1"

import main  # noqa: E402
from fastapi import HTTPException  # noqa: E402


def down(*args, **kwargs):
    raise HTTPException(status_code=502, detail="Зовнішній сервіс недоступний")


class FallbackTest(unittest.TestCase):
    def setUp(self):
        self.real_fetch = main.fetch_json
        main.cache = main.TTLCache()

    def tearDown(self):
        main.fetch_json = self.real_fetch

    def test_weather_falls_back_to_last_known(self):
        async def ok(url, params):
            return {"current": {"temperature_2m": 21.5, "wind_speed_10m": 12}, "timezone": "Europe/Kyiv"}
        main.fetch_json = ok
        fresh = asyncio.run(main.weather(lat=50.45, lon=30.52))
        self.assertNotIn("stale", fresh)
        # The cached value expires, then Open-Meteo goes down.
        key = "weather:50.45:30.52"
        main.cache._data[key] = (time.time() - 60, main.cache._data[key][1])
        main.fetch_json = down
        old = asyncio.run(main.weather(lat=50.45, lon=30.52))
        self.assertTrue(old["stale"])
        self.assertEqual(old["temperature"], 21.5)
        # Somewhere we never had data: a clear error, not made-up weather.
        with self.assertRaises(HTTPException):
            asyncio.run(main.weather(lat=10.0, lon=10.0))

    def test_busy_service_is_retried_and_explained(self):
        calls = []
        def handler(request):
            calls.append(1)
            if len(calls) < 3:
                return main.httpx.Response(503, json={"reason": "The service is overloaded"})
            return main.httpx.Response(200, json={"ok": True})
        real_client, real_delays = main.httpx.AsyncClient, main.RETRY_DELAYS
        main.httpx.AsyncClient = lambda **kw: real_client(transport=main.httpx.MockTransport(handler), **kw)
        main.RETRY_DELAYS = (0, 0)
        try:
            self.assertEqual(asyncio.run(self.real_fetch("https://api.open-meteo.com/v1/forecast", {})), {"ok": True})
            self.assertEqual(len(calls), 3)  # two 503s, then success
            calls.clear()
            handler_fails = lambda request: main.httpx.Response(503)
            main.httpx.AsyncClient = lambda **kw: real_client(transport=main.httpx.MockTransport(handler_fails), **kw)
            with self.assertRaises(HTTPException) as err:
                asyncio.run(self.real_fetch("https://api.open-meteo.com/v1/forecast", {}))
            self.assertIn("open-meteo.com зараз перевантажений (503)", err.exception.detail)
        finally:
            main.httpx.AsyncClient, main.RETRY_DELAYS = real_client, real_delays

    def test_stale_values_are_not_kept_forever(self):
        c = main.TTLCache()
        c.set("k", 1, ttl_seconds=10)
        c._data["k"] = (time.time() - main.TTLCache.STALE_SECONDS - 1, 1)
        self.assertIsNone(c.get("k"))
        self.assertIsNone(c.get_stale("k"))

    def test_fires_survive_a_restart_while_nasa_is_down(self):
        csv = ("latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,"
               "version,bright_ti5,frp,daynight\n"
               "50.1,30.1,330,0.4,0.4,2026-12-10,1200,N21,VIIRS,h,2.0NRT,290,12.5,D\n")
        with tempfile.TemporaryDirectory() as tmp:
            real_dir, main.FIRMS_DISK_DIR = main.FIRMS_DISK_DIR, Path(tmp)
            try:
                main._firms_to_disk("TEST", 2, csv)
                main._fires_cache.clear()  # a fresh server: nothing in memory

                class Broken:
                    def __init__(self, *a, **k): pass
                    async def __aenter__(self): return self
                    async def __aexit__(self, *a): return False
                    async def get(self, url):
                        raise main.httpx.ConnectError("NASA is down")
                real_client, main.httpx.AsyncClient = main.httpx.AsyncClient, Broken
                try:
                    rows, _, stale = asyncio.run(main.get_firms_rows("TEST", 2))
                finally:
                    main.httpx.AsyncClient = real_client
            finally:
                main.FIRMS_DISK_DIR = real_dir
        self.assertTrue(stale)
        self.assertEqual(len(rows), 1)

    def test_history(self):
        data = asyncio.run(main.fires_history(id=None))
        import json
        fires = json.loads(data.body)["fires"]
        self.assertGreaterEqual(len(fires), 15)
        chornobyl = next(f for f in fires if f["id"] == "chornobyl-2020")
        self.assertEqual(chornobyl["perimeter"]["type"], "MultiPolygon")
        self.assertGreater(chornobyl["satellite"]["detections"], 1000)
        one = json.loads(asyncio.run(main.fires_history(id="chornobyl-2020")).body)
        self.assertEqual(len(one["points"]), chornobyl["satellite"]["detections"])
        with self.assertRaises(HTTPException):
            asyncio.run(main.fires_history(id="nope"))


if __name__ == "__main__":
    unittest.main()
