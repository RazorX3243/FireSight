"""Land cover (what grows where) and the fuel it means for a fire.

Source: NASA MODIS MCD12Q1, IGBP classification (17 classes). Two resolutions:
  * global 0.1° (~11 km) map shipped in backend/data/landcover_01deg.bin.gz
    (built once by tools/build_landcover.py): instant lookups anywhere on Earth,
    used for the risk grid and the risk at a point;
  * 463 m MODIS pixels around one place from the ORNL MODIS Web Service
    (https://modis.ornl.gov/data/modis_webservice.html, free, no key), fetched
    on demand for the fire-spread simulation.

Every IGBP class maps to a fuel type. Spread rates follow the Canadian Forest Fire
Behavior Prediction (FBP) System (Forestry Canada 1992, ST-X-3; Wotton et al. 2009):
    ROS = a * (1 - exp(-b * ISI)) ** c      [m/min]
with a, b, c per fuel type, plus the buildup effect (BUI) for forest fuels.
At ISI = 10 this gives roughly: grass ~18, chaparral/shrub ~13, conifer ~13,
mixed ~8, deciduous ~2.5 m/min; water, ice and bare rock do not burn.
"""

import gzip
import math
from pathlib import Path

DATA_PATH = Path(__file__).resolve().parent / "data" / "landcover_01deg.bin.gz"
GLOBAL_STEP = 10                      # cells per degree in the global map
GLOBAL_ROWS, GLOBAL_COLS = 180 * GLOBAL_STEP, 360 * GLOBAL_STEP

# MODIS sinusoidal projection (used by the ORNL service).
MODIS_EARTH_RADIUS = 6371007.181

# ---------------------------------------------------------------------------
# Fuel types
# ---------------------------------------------------------------------------
# ros: FBP parameters (a, b, c) of the base fuel and a multiplier for how much of
#      the ground is actually covered by it; q, bui0: FBP buildup effect (None = no BUI effect);
# grass: grass-like (uses the grass length-to-breadth ratio and the curing factor);
# risk: how much this land cover scales the weather-only fire danger (0 = cannot burn).
_C2 = (110.0, 0.0282, 1.5)    # boreal spruce
_D1 = (30.0, 0.0232, 1.6)     # leafless aspen / deciduous
_S1 = (75.0, 0.0297, 1.3)     # slash, used for dense shrub (chaparral, maquis)
_O1A = (190.0, 0.0310, 1.4)   # matted grass
_O1B = (250.0, 0.0350, 1.7)   # standing grass

FUELS = {
    "conifer":     {"label": "Хвойний ліс",          "ros": [(_C2, 1.0)],              "q": 0.7, "bui0": 64,  "grass": False, "risk": 1.0},
    "rainforest":  {"label": "Вологий тропічний ліс", "ros": [(_D1, 0.5)],              "q": 0.9, "bui0": 32,  "grass": False, "risk": 0.5},
    "sclerophyll": {"label": "Евкаліптовий / жорстколистий ліс", "ros": [(_C2, 1.0)],   "q": 0.7, "bui0": 64,  "grass": False, "risk": 1.0},
    "deciduous":   {"label": "Листяний ліс",          "ros": [(_D1, 1.0)],              "q": 0.9, "bui0": 32,  "grass": False, "risk": 0.8},
    "mixed":       {"label": "Мішаний ліс",           "ros": [(_C2, 0.5), (_D1, 0.5)],  "q": 0.8, "bui0": 50,  "grass": False, "risk": 0.9},
    "shrub":       {"label": "Чагарники",             "ros": [(_S1, 1.0)],              "q": 0.75, "bui0": 38, "grass": False, "risk": 1.0},
    "open_shrub":  {"label": "Рідкі чагарники",       "ros": [(_O1A, 0.45)],            "q": None, "bui0": None, "grass": True, "risk": 0.6},
    "savanna":     {"label": "Савана, рідколісся",    "ros": [(_O1B, 0.85)],            "q": None, "bui0": None, "grass": True, "risk": 1.0},
    "grass":       {"label": "Трава, степ",           "ros": [(_O1B, 1.0)],             "q": None, "bui0": None, "grass": True, "risk": 1.0},
    "wetland":     {"label": "Болото",                "ros": [(_O1A, 0.25)],            "q": None, "bui0": None, "grass": True, "risk": 0.4},
    "cropland":    {"label": "Поля",                  "ros": [(_O1A, 0.6)],             "q": None, "bui0": None, "grass": True, "risk": 0.7},
    "mosaic":      {"label": "Поля з лісосмугами",    "ros": [(_O1A, 0.6), (_D1, 0.3)], "q": None, "bui0": None, "grass": True, "risk": 0.8},
    "urban":       {"label": "Місто",                 "ros": [(_O1A, 0.08)],            "q": None, "bui0": None, "grass": True, "risk": 0.3},
    "barren":      {"label": "Пустеля, скелі",        "ros": [],                        "q": None, "bui0": None, "grass": True, "risk": 0.05},
    "snow":        {"label": "Сніг, лід",             "ros": [],                        "q": None, "bui0": None, "grass": True, "risk": 0.0},
    "water":       {"label": "Вода",                  "ros": [],                        "q": None, "bui0": None, "grass": True, "risk": 0.0},
}
FUEL_KEYS = list(FUELS)                       # stable order: index = fuel id in API grids
FUEL_ID = {key: i for i, key in enumerate(FUEL_KEYS)}

# IGBP class -> (Ukrainian class name, fuel type)
IGBP = {
    0:  ("Вода", "water"),
    1:  ("Вічнозелений хвойний ліс", "conifer"),
    2:  ("Вічнозелений листяний ліс", "rainforest"),
    3:  ("Листопадний хвойний ліс (модрина)", "conifer"),
    4:  ("Листопадний листяний ліс", "deciduous"),
    5:  ("Мішаний ліс", "mixed"),
    6:  ("Густі чагарники", "shrub"),
    7:  ("Рідкі чагарники", "open_shrub"),
    8:  ("Лісова савана", "savanna"),
    9:  ("Савана", "savanna"),
    10: ("Трав'янисті угіддя", "grass"),
    11: ("Постійні болота", "wetland"),
    12: ("Поля", "cropland"),
    13: ("Місто, забудова", "urban"),
    14: ("Поля впереміш з природною рослинністю", "mosaic"),
    15: ("Постійний сніг і лід", "snow"),
    16: ("Пустеля, скелі", "barren"),
    17: ("Вода", "water"),
}

GRASS_CURING = 80.0  # % of dead grass; unknown per place, 80 is a typical fire-season value


def fuel_of_class(code: int, lat: float = 0.0) -> str:
    # In the boreal zone "woody savanna" is open larch/pine taiga, which burns like a conifer forest.
    if code == 8 and abs(lat) >= 50.0:
        return "conifer"
    # Evergreen broadleaf outside the tropics is not rainforest but dry eucalypt (Australia) or
    # evergreen oak (Mediterranean): oily leaves and bark, among the fastest forest fires on Earth.
    if code == 2 and abs(lat) >= 23.5:
        return "sclerophyll"
    return IGBP.get(code, IGBP[0])[1]


def describe_class(code: int, lat: float = 0.0) -> dict:
    name = IGBP.get(code, IGBP[0])[0]
    fuel = fuel_of_class(code, lat)
    return {"class": code, "name": name, "fuel": fuel, "fuel_label": FUELS[fuel]["label"],
            "factor": FUELS[fuel]["risk"]}


# ---------------------------------------------------------------------------
# Global 0.1° map
# ---------------------------------------------------------------------------

_global: bytes | None = None


def _global_map() -> bytes:
    global _global
    if _global is None:
        _global = gzip.decompress(DATA_PATH.read_bytes())
        assert len(_global) == GLOBAL_ROWS * GLOBAL_COLS
    return _global


def class_at(lat: float, lon: float) -> int:
    """IGBP class of the 0.1° cell containing the point (0 or 17 = water)."""
    row = min(max(int((90.0 - lat) * GLOBAL_STEP), 0), GLOBAL_ROWS - 1)
    col = int((lon + 180.0) * GLOBAL_STEP) % GLOBAL_COLS
    return _global_map()[row * GLOBAL_COLS + col]


def is_water(code: int) -> bool:
    return code in (0, 17)


def area_factor(south: float, west: float, north: float, east: float, samples: int) -> tuple[float | None, int | None]:
    """Mean fire-danger factor over the land in a box, and its most common class.

    Samples a samples × samples lattice; returns (None, None) if everything is water.
    """
    total, land = 0.0, 0
    counts: dict[int, int] = {}
    for i in range(samples):
        lat = north - (i + 0.5) * (north - south) / samples
        for j in range(samples):
            lon = west + (j + 0.5) * (east - west) / samples
            code = class_at(lat, lon)
            if is_water(code):
                continue
            land += 1
            total += FUELS[fuel_of_class(code, lat)]["risk"]
            counts[code] = counts.get(code, 0) + 1
    if not land:
        return None, None
    return total / land, max(counts, key=counts.get)


def point_landcover(lat: float, lon: float) -> dict:
    """Land cover at a point and the danger factor of its surroundings (~30 km box).

    The factor is a neighbourhood average: a fire nearby matters even if the exact
    point is a road or a village.
    """
    half = 0.15
    factor, common = area_factor(lat - half, lon - half, lat + half, lon + half, 7)
    code = class_at(lat, lon)
    info = describe_class(code, lat)
    info["water"] = factor is None
    info["factor"] = round(factor, 2) if factor is not None else 0.0
    if common is not None:
        info["around"] = describe_class(common, lat)["name"]
    return info


# ---------------------------------------------------------------------------
# Applying land cover to the weather-only risk
# ---------------------------------------------------------------------------

def adjust_index(weather_index: int, factor: float) -> int:
    return max(0, min(100, round(weather_index * factor)))


# ---------------------------------------------------------------------------
# 463 m MODIS pixels from ORNL (for the simulation)
# ---------------------------------------------------------------------------

class ModisPatch:
    """A block of MODIS sinusoidal pixels as returned by the ORNL subset API."""

    def __init__(self, data: dict) -> None:
        self.xll = float(data["xllcorner"])
        self.yll = float(data["yllcorner"])
        self.cell = float(data["cellsize"])
        self.rows = int(data["nrows"])
        self.cols = int(data["ncols"])
        self.values = data["subset"][0]["data"]  # row 0 = north
        self.date = data["subset"][0].get("calendar_date", "")

    def class_at(self, lat: float, lon: float) -> int | None:
        lat_r = math.radians(lat)
        x = MODIS_EARTH_RADIUS * math.radians(lon) * math.cos(lat_r)
        y = MODIS_EARTH_RADIUS * lat_r
        col = int((x - self.xll) / self.cell)
        row = self.rows - 1 - int((y - self.yll) / self.cell)
        if 0 <= row < self.rows and 0 <= col < self.cols:
            value = self.values[row * self.cols + col]
            return value if 0 <= value <= 17 else None  # 255 = unclassified
        return None


# ---------------------------------------------------------------------------
# 10 m Esri / Impact Observatory land cover (Sentinel-2) on top of MODIS
# ---------------------------------------------------------------------------
# MODIS knows WHAT forest it is (conifer, deciduous...) but sees only 463 m pixels.
# The Esri 10 m map knows exactly WHERE the water, fields, buildings and trees are,
# but has a single "trees" class. Together: the 10 m map draws the borders, MODIS names the forest.
# Service: Esri Living Atlas "Sentinel-2 10m Land Use/Land Cover", public, no key.

ESRI_URL = "https://ic.imagery1.arcgis.com/arcgis/rest/services/Sentinel2_10m_LandCover/ImageServer/exportImage"
ESRI_CLASSES = {1: "water", 2: "trees", 4: "flooded_vegetation", 5: "crops", 7: "built",
                8: "bare", 9: "snow", 10: "clouds", 11: "rangeland"}
ESRI_NOT_BURNING = {1, 8, 9}        # water, bare ground, snow/ice
ESRI_UNKNOWN = {0, 10}              # no data, clouds -> trust MODIS
ESRI_SAMPLES = 4                    # samples per simulation cell along each side
ESRI_MAX_PX = 4000                  # service limit

_FOREST = {"conifer", "rainforest", "sclerophyll", "deciduous", "mixed"}
_WOODY = _FOREST | {"shrub", "savanna", "open_shrub"}
_OPEN = {"grass", "savanna", "shrub", "open_shrub"}


def combine_fuel(modis_code: int, esri_class: int, lat: float) -> str:
    """Fuel type of a cell from its MODIS class (forest type) and its 10 m Esri class (what is there)."""
    modis = fuel_of_class(modis_code, lat)
    if esri_class in ESRI_UNKNOWN:
        return modis
    if esri_class == 1:
        return "water"
    if esri_class == 9:
        return "snow"
    if esri_class == 8:
        return "barren"
    if esri_class == 7:
        return "urban"
    if esri_class == 5:
        return "cropland"
    if esri_class == 4:
        return "wetland"
    if esri_class == 2:   # trees: MODIS says which ones
        if modis in _WOODY:
            return modis
        return "conifer" if abs(lat) >= 50.0 else "mixed"
    if esri_class == 11:  # rangeland: grass or shrubs, MODIS says which
        return modis if modis in _OPEN else "grass"
    return modis


def decode_png(data: bytes) -> tuple[int, int, int, bytes]:
    """Minimal PNG reader: 8-bit greyscale (Esri land cover) or RGB (elevation tiles).

    Returns (width, height, channels, pixel bytes row by row). Standard library only.
    """
    import struct
    import zlib

    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG")
    pos, idat, width, height, bpp = 8, [], 0, 0, 1
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + length]
        if kind == b"IHDR":
            width, height, depth, color = struct.unpack(">IIBB", chunk[:10])
            if depth != 8 or color not in (0, 2) or chunk[12] != 0:
                raise ValueError(f"unsupported PNG (depth {depth}, colour type {color})")
            bpp = 1 if color == 0 else 3
        elif kind == b"IDAT":
            idat.append(chunk)
        elif kind == b"IEND":
            break
        pos += 12 + length
    raw = zlib.decompress(b"".join(idat))
    stride = width * bpp
    out = bytearray(stride * height)
    prev = bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        ftype = raw[start]
        line = bytearray(raw[start + 1:start + 1 + stride])
        if ftype == 1:      # Sub
            for x in range(bpp, stride):
                line[x] = (line[x] + line[x - bpp]) & 0xFF
        elif ftype == 2:    # Up
            line = bytearray((a + b) & 0xFF for a, b in zip(line, prev))
        elif ftype == 3:    # Average
            for x in range(stride):
                left = line[x - bpp] if x >= bpp else 0
                line[x] = (line[x] + ((left + prev[x]) >> 1)) & 0xFF
        elif ftype == 4:    # Paeth
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                b = prev[x]
                c = prev[x - bpp] if x >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pred = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                line[x] = (line[x] + pred) & 0xFF
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return width, height, bpp, bytes(out)


def decode_png_gray(data: bytes) -> tuple[int, int, bytes]:
    """8-bit greyscale PNG (what the Esri land cover service returns)."""
    width, height, channels, pixels = decode_png(data)
    if channels != 1:
        raise ValueError("expected a greyscale PNG")
    return width, height, pixels


def esri_cells(south: float, west: float, north: float, east: float, rows: int, cols: int,
               year: int, timeout: float = 20.0) -> list[tuple[int, float]] | None:
    """For every cell of a rows × cols lat/lon grid (row 0 = north): (most common 10 m class,
    share of the cell that can burn). None if the service is unavailable.

    Synchronous on purpose: it runs inside the simulation thread.
    """
    import json as _json
    from datetime import datetime, timezone

    import httpx

    k = max(1, min(ESRI_SAMPLES, ESRI_MAX_PX // max(rows, cols)))
    start = int(datetime(year, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    end = int(datetime(year + 1, 1, 1, tzinfo=timezone.utc).timestamp() * 1000) - 1
    params = {
        "bbox": f"{west},{south},{east},{north}", "bboxSR": 4326, "imageSR": 4326,
        "size": f"{cols * k},{rows * k}", "format": "png", "pixelType": "U8",
        "interpolation": "RSP_NearestNeighbor", "renderingRule": _json.dumps({"rasterFunction": "None"}),
        "time": f"{start},{end}", "f": "image",
    }
    try:
        response = httpx.get(ESRI_URL, params=params, timeout=timeout,
                             headers={"User-Agent": "FireSight/0.1 (student wildfire project)"})
        response.raise_for_status()
        width, height, pixels = decode_png_gray(response.content)
    except (httpx.HTTPError, ValueError, OSError):
        return None
    if width != cols * k or height != rows * k:
        return None

    cells = []
    known_total = 0
    for r in range(rows):
        for c in range(cols):
            counts: dict[int, int] = {}
            for i in range(k):
                base = (r * k + i) * width + c * k
                for value in pixels[base:base + k]:
                    counts[value] = counts.get(value, 0) + 1
            known = {v: n for v, n in counts.items() if v not in ESRI_UNKNOWN}
            if not known:
                cells.append((0, 1.0))
                continue
            known_total += 1
            total = sum(known.values())
            burning = total - sum(n for v, n in known.items() if v in ESRI_NOT_BURNING)
            cells.append((max(known, key=known.get), burning / total))
    return cells if known_total else None


# ---------------------------------------------------------------------------
# Rate of spread (FBP)
# ---------------------------------------------------------------------------

def _curing_factor(curing: float) -> float:
    if curing < 58.8:
        return 0.005 * (math.exp(0.061 * curing) - 1.0)
    return 0.176 + 0.02 * (curing - 58.8)


_CURING = _curing_factor(GRASS_CURING)


def head_ros(fuel: str, isi_value: float, bui_value: float) -> float:
    """Head-fire rate of spread, m/min, for a fuel type at given ISI and BUI."""
    spec = FUELS[fuel]
    ros = 0.0
    for (a, b, c), share in spec["ros"]:
        ros += share * a * (1.0 - math.exp(-b * isi_value)) ** c
    if spec["grass"]:
        ros *= _CURING
    elif spec["q"] is not None:
        # Buildup effect (FBP eq. 54): dry deep fuel makes forest fires faster, and with
        # no dry fuel at all (BUI near 0, e.g. after weeks of rain or in winter) they barely spread.
        ros *= math.exp(50.0 * math.log(spec["q"]) * (1.0 / max(bui_value, 1.0) - 1.0 / spec["bui0"]))
    return ros


def length_to_breadth(fuel: str, wind_kmh: float) -> float:
    """How elongated the fire ellipse gets with wind (FBP eqs. 79-81)."""
    if FUELS[fuel]["grass"]:
        return 1.1 * wind_kmh ** 0.464 if wind_kmh >= 1.0 else 1.0
    return 1.0 + 8.729 * (1.0 - math.exp(-0.030 * wind_kmh)) ** 2.155
