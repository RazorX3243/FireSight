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

COLORS = {
    (33, 138, 33): 1, (49, 204, 49): 2, (152, 204, 49): 3, (150, 250, 150): 4, (141, 186, 141): 5,
    (186, 141, 141): 6, (245, 222, 179): 7, (218, 235, 157): 8, (255, 213, 0): 9, (240, 185, 103): 10,
    (71, 131, 181): 11, (250, 239, 115): 12, (255, 0, 0): 13, (153, 147, 86): 14, (255, 255, 255): 15,
    (191, 191, 189): 16, (134, 202, 227): 17,
}

STEP = 10
SUB = 2
TILE_DEG = 20

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "backend", "data", "landcover_01deg.bin.gz")


def fetch_tile(s, w, year):
    px = TILE_DEG * STEP * SUB
    url = WMS.format(s=s, w=w, n=s + TILE_DEG, e=w + TILE_DEG, px=px, year=year)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "THERMA/0.1 (student wildfire project)"})
            with urllib.request.urlopen(req, timeout=120) as r:
                img = Image.open(io.BytesIO(r.read())).convert("RGBA")
            break
        except Exception as err:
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
    h, w = fine.shape[0] // SUB, fine.shape[1] // SUB
    blocks = fine.reshape(h, SUB, w, SUB).transpose(0, 2, 1, 3).reshape(h, w, SUB * SUB)
    counts = np.zeros((h, w, 18), dtype=np.uint8)
    for k in range(SUB * SUB):
        np.add.at(counts, (np.arange(h)[:, None], np.arange(w)[None, :], blocks[..., k]), 1)
    counts[..., 0] = 0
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
