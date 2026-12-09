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
