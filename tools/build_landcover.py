"""Глобальна карта рослинності (land cover) для бекенду: backend/data/landcover_01deg.bin.gz.

Джерело: NASA MODIS MCD12Q1, класифікація IGBP (17 класів: хвойні ліси, листяні, савани, трава,
поля, міста, вода, лід, пустеля...). Беремо готову розфарбовану карту з NASA GIBS (WMS, без ключа),
по кольору повертаємо номер класу і для кожної клітинки 0,1° (~11 км) залишаємо клас, якого в ній
найбільше (з 4 точок 0,05°).

Ця карта потрібна, щоб швидко знати рослинність будь-де на Землі (сітка ризику, точка ризику).
Для симуляції бекенд бере точнішу карту 463 м з ORNL MODIS API прямо під час запиту.

Запуск (раз на рік, коли NASA оновить MCD12Q1; ~2 хв, ~30 МБ трафіку):
    pip install numpy pillow
    python tools/build_landcover.py
Серверу numpy і pillow НЕ потрібні: він читає готовий файл стандартною бібліотекою.

Формат файлу (gzip): 3600 × 1800 байтів, рядок 0 — північ (89,95° пн. ш.), стовпець 0 — 179,95° зх. д.
Значення — клас IGBP 1..17 (17 — вода), 0 — немає даних (теж вода/океан).
"""

import argparse
import gzip
import io
import os
import time
import urllib.request

import numpy as np
from PIL import Image

WMS = ("https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0"
       "&LAYERS=MODIS_Combined_L3_IGBP_Land_Cover_Type_Annual&CRS=EPSG:4326&STYLES="
       "&BBOX={s},{w},{n},{e}&WIDTH={px}&HEIGHT={px}&FORMAT=image/png&TIME={year}-01-01")

# Кольори класів з https://gibs.earthdata.nasa.gov/colormaps/v1.3/MODIS_IGBP_Land_Cover_Type.xml
COLORS = {
    (33, 138, 33): 1, (49, 204, 49): 2, (152, 204, 49): 3, (150, 250, 150): 4, (141, 186, 141): 5,
    (186, 141, 141): 6, (245, 222, 179): 7, (218, 235, 157): 8, (255, 213, 0): 9, (240, 185, 103): 10,
    (71, 131, 181): 11, (250, 239, 115): 12, (255, 0, 0): 13, (153, 147, 86): 14, (255, 255, 255): 15,
    (191, 191, 189): 16, (134, 202, 227): 17,
}

STEP = 10          # клітинок на градус у результаті (0,1°)
SUB = 2            # точок на клітинку по кожній осі при завантаженні (0,05°)
TILE_DEG = 20      # розмір шматка, який просимо в GIBS за раз

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "backend", "data", "landcover_01deg.bin.gz")


def fetch_tile(s, w, year):
    px = TILE_DEG * STEP * SUB
    url = WMS.format(s=s, w=w, n=s + TILE_DEG, e=w + TILE_DEG, px=px, year=year)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "FireSight/0.1 (student wildfire project)"})
            with urllib.request.urlopen(req, timeout=120) as r:
                img = Image.open(io.BytesIO(r.read())).convert("RGBA")
            break
        except Exception as err:  # мережа інколи рветься — пробуємо ще
            if attempt == 3:
                raise
            print(f"  повтор ({err})")
            time.sleep(3)
    rgba = np.asarray(img)
    key = (rgba[..., 0].astype(np.int32) << 16) | (rgba[..., 1].astype(np.int32) << 8) | rgba[..., 2]
    classes = np.zeros(key.shape, dtype=np.uint8)
    for (r, g, b), code in COLORS.items():
        classes[key == ((r << 16) | (g << 8) | b)] = code
    classes[rgba[..., 3] == 0] = 0
    return classes


def majority(fine):
    """Клас, якого найбільше в кожному блоці SUB × SUB. Нічия — менший код (ліс важливіший за воду)."""
    h, w = fine.shape[0] // SUB, fine.shape[1] // SUB
    blocks = fine.reshape(h, SUB, w, SUB).transpose(0, 2, 1, 3).reshape(h, w, SUB * SUB)
    counts = np.zeros((h, w, 18), dtype=np.uint8)
    for k in range(SUB * SUB):
        np.add.at(counts, (np.arange(h)[:, None], np.arange(w)[None, :], blocks[..., k]), 1)
    counts[..., 0] = 0  # «немає даних» не перемагає, якщо поруч є суша
    best = counts.argmax(axis=2).astype(np.uint8)
    best[counts.max(axis=2) == 0] = 0
    return best


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--year", type=int, default=2023, help="рік карти MCD12Q1 у GIBS")
    args = parser.parse_args()

    out = np.zeros((180 * STEP, 360 * STEP), dtype=np.uint8)
    tiles = [(s, w) for s in range(-90, 90, TILE_DEG) for w in range(-180, 180, TILE_DEG)]
    for i, (s, w) in enumerate(tiles, 1):
        print(f"[{i}/{len(tiles)}] {s}..{s + TILE_DEG}° ш., {w}..{w + TILE_DEG}° д.")
        coarse = majority(fetch_tile(s, w, args.year))
        row0 = (90 - (s + TILE_DEG)) * STEP
        col0 = (w + 180) * STEP
        out[row0:row0 + TILE_DEG * STEP, col0:col0 + TILE_DEG * STEP] = coarse

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with gzip.open(OUT_PATH, "wb", compresslevel=9) as f:
        f.write(out.tobytes())
    values, counts = np.unique(out, return_counts=True)
    print("класи:", dict(zip(values.tolist(), counts.tolist())))
    print(f"Готово: {OUT_PATH} ({os.path.getsize(OUT_PATH) / 1e6:.2f} МБ)")


if __name__ == "__main__":
    main()
