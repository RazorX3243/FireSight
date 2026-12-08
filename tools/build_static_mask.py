"""Маска постійних джерел тепла (заводи, газові факели, металургія) з річного архіву NASA FIRMS.

Супутник бачить будь-яке гаряче місце, не лише пожежі. Завод чи газовий факел світиться
майже щодня цілий рік, а справжня пожежа на одному місці горить кілька днів. Тому:
  1. ділимо світ на клітинки 0,01° (~1 км);
  2. для кожної клітинки рахуємо, у скільки РІЗНИХ днів року там були точки
     і в скількох різних місяцях;
  3. клітинка «постійна», якщо точки були >= MIN_DAYS днів і >= MIN_MONTHS місяців,
     або NASA сама позначила їх type=2 («інше статичне джерело на суші») >= MIN_TYPE2_DAYS днів.

Ключ FIRMS не потрібен: річні архіви по країнах NASA віддає відкрито.
Запуск (з папки проєкту, займає кілька хвилин і ~1 ГБ трафіку):
    backend\\.venv\\Scripts\\python.exe tools\\build_static_mask.py
Результат: frontend/data/static-sources.json (його читає frontend/js/static-sources.js).
Тільки стандартна бібліотека Python, нових залежностей немає.
"""

import argparse
import csv
import io
import json
import os
import sys
import urllib.request
import zipfile
from collections import defaultdict
from datetime import date

ARCHIVE_URL = "https://firms.modaps.eosdis.nasa.gov/data/country/zips/{name}_{year}_all_countries.zip"
STEP = 100            # клітинок на градус (0,01°)
MIN_DAYS = 30         # різних днів за рік
MIN_MONTHS = 6        # різних місяців (щоб сезон спалювання полів чи довга пожежа не стали «заводом»)
MIN_TYPE2_DAYS = 3    # днів, коли NASA сама позначила точку як статичне джерело

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "frontend", "data", "static-sources.json")


def cell_key(lat_i: int, lon_i: int) -> int:
    """Одне ціле число на клітинку (так само рахує frontend/js/static-sources.js)."""
    return (lat_i + 90 * STEP) * (360 * STEP + 1) + (lon_i + 180 * STEP)


def download(url: str, path: str) -> None:
    if os.path.exists(path):
        print("Вже завантажено:", path)
        return
    print("Завантажую", url)
    req = urllib.request.Request(url, headers={"User-Agent": "FireSight static-source mask"})
    with urllib.request.urlopen(req, timeout=120) as resp, open(path + ".part", "wb") as out:
        total = int(resp.headers.get("Content-Length") or 0)
        done = 0
        while chunk := resp.read(1 << 20):
            out.write(chunk)
            done += len(chunk)
            if total:
                print(f"\r  {done >> 20} / {total >> 20} МБ", end="", flush=True)
    print()
    os.replace(path + ".part", path)


def scan(zip_path: str, days, months, type2) -> int:
    rows = 0
    with zipfile.ZipFile(zip_path) as zf:
        for name in zf.namelist():
            if not name.lower().endswith(".csv"):
                continue
            with zf.open(name) as raw:
                for row in csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8", newline="")):
                    try:
                        if row.get("confidence") in ("l", "low"):
                            continue
                        lat_i = round(float(row["latitude"]) * STEP)
                        lon_i = round(float(row["longitude"]) * STEP)
                        d = date.fromisoformat(row["acq_date"])
                    except (KeyError, ValueError):
                        continue
                    key = cell_key(lat_i, lon_i)
                    doy = d.timetuple().tm_yday
                    days[key] |= 1 << doy
                    months[key] |= 1 << d.month
                    if row.get("type") == "2":
                        type2[key] |= 1 << doy
                    rows += 1
            print(f"  {name}: всього рядків {rows}", flush=True)
    return rows


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--year", type=int, default=2025)
    parser.add_argument("--sensor", default="viirs-snpp", help="viirs-snpp / viirs-noaa20 / modis")
    parser.add_argument("--zip", help="вже завантажений архів (необов'язково)")
    parser.add_argument("--cache", default=os.path.join(ROOT, "tools", "_firms_cache"))
    parser.add_argument("--out", default=OUT_PATH)
    parser.add_argument("--min-days", type=int, default=MIN_DAYS)
    parser.add_argument("--min-months", type=int, default=MIN_MONTHS)
    parser.add_argument("--min-type2-days", type=int, default=MIN_TYPE2_DAYS)
    args = parser.parse_args()

    zip_path = args.zip
    if not zip_path:
        os.makedirs(args.cache, exist_ok=True)
        name = f"{args.sensor}_{args.year}_all_countries.zip"
        zip_path = os.path.join(args.cache, name)
        download(ARCHIVE_URL.format(name=args.sensor, year=args.year), zip_path)

    days, months, type2 = defaultdict(int), defaultdict(int), defaultdict(int)
    rows = scan(zip_path, days, months, type2)

    cells = sorted(
        k for k, bits in days.items()
        if (bits.bit_count() >= args.min_days and months[k].bit_count() >= args.min_months)
        or type2.get(k, 0).bit_count() >= args.min_type2_days
    )
    by_type2 = sum(1 for k in cells if type2.get(k, 0).bit_count() >= args.min_type2_days)
    print(f"Рядків {rows}, клітинок з вогнем {len(days)}, постійних джерел {len(cells)} (з них type=2: {by_type2})")

    # Відсортовані ключі як різниці між сусідами — так JSON у кілька разів менший.
    deltas, prev = [], 0
    for k in cells:
        deltas.append(k - prev)
        prev = k
    payload = {
        "about": "Постійні джерела тепла (заводи, газові факели). Згенеровано tools/build_static_mask.py",
        "source": f"NASA FIRMS {args.sensor} {args.year}",
        "step": 1 / STEP,
        "rule": f">= {args.min_days} днів і >= {args.min_months} місяців, або type=2 >= {args.min_type2_days} днів",
        "count": len(cells),
        "cells_delta": deltas,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    print("Записано", args.out, os.path.getsize(args.out) // 1024, "КБ")


if __name__ == "__main__":
    sys.exit(main())
