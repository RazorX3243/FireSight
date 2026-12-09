"""Terrain height for the fire-spread simulation: how steep is it between two cells.

Source: AWS Terrain Tiles ("Terrarium" format, open data on Amazon S3, no key):
https://registry.opendata.aws/terrain-tiles/ . A world-wide mosaic of SRTM, GMTED,
ETOPO1 and national elevation models, ~30 m detail on land. Every tile is a 256 × 256
PNG where the height of a pixel is  R × 256 + G + B / 256 − 32768  metres.

Why it matters: a fire runs uphill much faster (flames lean onto the slope and preheat
the fuel above), and slower downhill. The simulation uses the FBP slope factor:
    SF = exp(3.533 × (slope)^1.2)     (slope as rise/run; ~2.3× at 30 %, ~7× at 60 %, at most 10×)
"""

import math
from concurrent.futures import ThreadPoolExecutor

import httpx

from landcover import decode_png

TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TILE = 256
MAX_TILES = 16              # per simulation area (4 × 4)
MIN_ZOOM, MAX_ZOOM = 3, 14
EARTH_M_PER_PX_Z0 = 156543.03392   # Web Mercator metres per pixel at zoom 0 on the equator
SOURCE = "AWS Terrain Tiles (SRTM, Copernicus/GMTED), ~30 м"

_tiles: dict[tuple[int, int, int], list[float]] = {}   # small in-memory cache of decoded tiles
_TILE_CACHE_MAX = 256


def _world_px(lat: float, lon: float, zoom: int) -> tuple[float, float]:
    n = TILE * 2 ** zoom
    lat = max(min(lat, 85.0), -85.0)
    x = (lon + 180.0) / 360.0 * n
    s = math.sin(math.radians(lat))
    y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n
    return x, y


def _fetch_tile(client: httpx.Client, z: int, x: int, y: int) -> list[float]:
    key = (z, x, y)
    if key in _tiles:
        return _tiles[key]
    response = client.get(TILE_URL.format(z=z, x=x, y=y))
    response.raise_for_status()
    width, height, channels, px = decode_png(response.content)
    if (width, height, channels) != (TILE, TILE, 3):
        raise ValueError("unexpected elevation tile")
    heights = [px[i] * 256 + px[i + 1] + px[i + 2] / 256.0 - 32768.0 for i in range(0, len(px), 3)]
    if len(_tiles) >= _TILE_CACHE_MAX:
        _tiles.clear()
    _tiles[key] = heights
    return heights


def elevation_grid(south: float, west: float, north: float, east: float, rows: int, cols: int,
                   cell_m: float, timeout: float = 15.0) -> list[float] | None:
    """Height (m, sea = 0) at the centre of every cell of a rows × cols lat/lon grid, row 0 = north.

    None if the tiles could not be loaded (the simulation then runs on flat ground).
    """
    lat_mid = (south + north) / 2.0
    # Tile pixels about half a cell wide, but never more than MAX_TILES tiles.
    target = max(cell_m / 2.0, 5.0)
    zoom = round(math.log2(EARTH_M_PER_PX_Z0 * math.cos(math.radians(lat_mid)) / target))
    zoom = max(MIN_ZOOM, min(MAX_ZOOM, zoom))
    while True:
        x0, y0 = _world_px(north, west, zoom)
        x1, y1 = _world_px(south, east, zoom)
        tx0, ty0, tx1, ty1 = int(x0 // TILE), int(y0 // TILE), int(x1 // TILE), int(y1 // TILE)
        if (tx1 - tx0 + 1) * (ty1 - ty0 + 1) <= MAX_TILES or zoom == MIN_ZOOM:
            break
        zoom -= 1

    n_tiles = 2 ** zoom
    wanted = [(tx % n_tiles, ty) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1) if 0 <= ty < n_tiles]
    try:
        with httpx.Client(timeout=timeout, headers={"User-Agent": "FireSight/0.1 (student wildfire project)"}) as client:
            with ThreadPoolExecutor(max_workers=8) as pool:
                loaded = dict(zip(wanted, pool.map(lambda t: _fetch_tile(client, zoom, *t), wanted)))
    except (httpx.HTTPError, ValueError, OSError):
        return None

    def height_at(px: float, py: float) -> float:
        tx, ty = int(px // TILE), int(py // TILE)
        tile = loaded.get((tx % n_tiles, ty))
        if tile is None:
            return 0.0
        ix = min(int(px - tx * TILE), TILE - 1)
        iy = min(int(py - ty * TILE), TILE - 1)
        return tile[iy * TILE + ix]

    out = []
    dlat = (north - south) / rows
    dlon = (east - west) / cols
    for r in range(rows):
        lat = north - (r + 0.5) * dlat
        for c in range(cols):
            px, py = _world_px(lat, west + (c + 0.5) * dlon, zoom)
            # Bilinear between the 4 nearest pixel centres: smooth slopes without stair steps.
            fx, fy = px - 0.5, py - 0.5
            ix, iy = math.floor(fx), math.floor(fy)
            ax, ay = fx - ix, fy - iy
            h = ((height_at(ix + 0.5, iy + 0.5) * (1 - ax) + height_at(ix + 1.5, iy + 0.5) * ax) * (1 - ay)
                 + (height_at(ix + 0.5, iy + 1.5) * (1 - ax) + height_at(ix + 1.5, iy + 1.5) * ax) * ay)
            out.append(max(h, 0.0))  # sea floor depth does not matter: water does not burn
    return out


def slope_factor(rise: float, run: float) -> float:
    """How much faster (>1) or slower (<1) a fire goes along a step that climbs `rise` m over `run` m."""
    if run <= 0:
        return 1.0
    grade = abs(rise) / run
    # FBP eq. 39; FBP caps it at 10 for steep ground, which this curve reaches smoothly at a 70 % slope.
    sf = math.exp(3.533 * min(grade, 0.7) ** 1.2)
    if rise >= 0:
        return sf
    # Downhill the fire backs down slowly: a mild slow-down, never below half speed.
    return max(0.5, sf ** -0.3)
