"""Fire risk: the Canadian Forest Fire Weather Index (FWI) System.

The same system is used by the European Forest Fire Information System (EFFIS)
and Copernicus. Equations: Van Wagner, C.E. (1987), "Development and structure
of the Canadian Forest Fire Weather Index System", Forestry Technical Report 35.

How it works, in short. Three "fuel moisture codes" are updated day by day from
the weather, each describing a different layer of the forest floor:
  FFMC - fine fuel (dry grass, needles): reacts within a day,
  DMC  - loosely packed duff a few cm deep: reacts within ~2 weeks,
  DC   - deep compact organic layer: reacts over ~2 months (drought).
From them come:
  ISI  - initial spread index: how fast a fire would spread (FFMC + wind),
  BUI  - buildup index: how much fuel is available to burn (DMC + DC),
  FWI  - fire weather index: overall fire intensity (ISI + BUI).

Because the codes carry "memory", we run the system over the past 30 days first
(spin-up) and then through the 7-day forecast.

Inputs are daily values. The standard uses noon readings; we use the daily
maximum temperature, minimum humidity and mean wind as a close proxy for the
dry afternoon conditions (slightly conservative, i.e. a bit higher risk).
"""

import math
from datetime import date

# Standard start-up values for the moisture codes.
FFMC_START = 85.0
DMC_START = 6.0
DC_START = 15.0

# DMC effective day length by month, by latitude band (as in the cffdrs reference package).
_DMC_DAY_LENGTH = {
    "north_30": [6.5, 7.5, 9.0, 12.8, 13.9, 13.9, 12.4, 10.9, 9.4, 8.0, 7.0, 6.0],
    "north_10": [7.9, 8.4, 8.9, 9.5, 9.9, 10.2, 10.1, 9.7, 9.1, 8.6, 8.1, 7.8],
    "equator": [9.0] * 12,
    "south_10": [10.1, 9.6, 9.1, 8.5, 8.1, 7.8, 7.9, 8.3, 8.9, 9.4, 9.9, 10.2],
    "south_30": [11.5, 10.5, 9.2, 7.9, 6.8, 6.2, 6.5, 7.4, 8.7, 10.0, 11.2, 11.8],
}
# DC day-length adjustment by month.
_DC_DAY_LENGTH_NORTH = [-1.6, -1.6, -1.6, 0.9, 3.8, 5.8, 6.4, 5.0, 2.4, 0.4, -1.6, -1.6]
_DC_DAY_LENGTH_SOUTH = [6.4, 5.0, 2.4, 0.4, -1.6, -1.6, -1.6, -1.6, -1.6, 0.9, 3.8, 5.8]
_DC_DAY_LENGTH_EQUATOR = 1.4


def _dmc_day_length(lat: float, month: int) -> float:
    if lat > 30:
        band = "north_30"
    elif lat > 10:
        band = "north_10"
    elif lat > -10:
        band = "equator"
    elif lat > -30:
        band = "south_10"
    else:
        band = "south_30"
    return _DMC_DAY_LENGTH[band][month - 1]


def _dc_day_length(lat: float, month: int) -> float:
    if lat > 20:
        return _DC_DAY_LENGTH_NORTH[month - 1]
    if lat < -20:
        return _DC_DAY_LENGTH_SOUTH[month - 1]
    return _DC_DAY_LENGTH_EQUATOR


def ffmc(temp: float, rh: float, wind: float, rain: float, ffmc_prev: float) -> float:
    """Fine Fuel Moisture Code. temp °C, rh %, wind km/h, rain mm (24 h)."""
    rh = min(max(rh, 0.0), 100.0)
    mo = 147.2 * (101.0 - ffmc_prev) / (59.5 + ffmc_prev)  # previous moisture content, %
    if rain > 0.5:
        rf = rain - 0.5  # the first 0.5 mm is caught by the canopy
        wetting = 42.5 * rf * math.exp(-100.0 / (251.0 - mo)) * (1.0 - math.exp(-6.93 / rf))
        if mo > 150.0:
            wetting += 0.0015 * (mo - 150.0) ** 2 * math.sqrt(rf)
        mo = min(mo + wetting, 250.0)

    # Equilibrium moisture content for drying (ed) and wetting (ew).
    ed = 0.942 * rh ** 0.679 + 11.0 * math.exp((rh - 100.0) / 10.0) + 0.18 * (21.1 - temp) * (1.0 - math.exp(-0.115 * rh))
    if mo > ed:
        ko = 0.424 * (1.0 - (rh / 100.0) ** 1.7) + 0.0694 * math.sqrt(wind) * (1.0 - (rh / 100.0) ** 8)
        kd = ko * 0.581 * math.exp(0.0365 * temp)
        m = ed + (mo - ed) * 10.0 ** (-kd)
    else:
        ew = 0.618 * rh ** 0.753 + 10.0 * math.exp((rh - 100.0) / 10.0) + 0.18 * (21.1 - temp) * (1.0 - math.exp(-0.115 * rh))
        if mo < ew:
            k1 = 0.424 * (1.0 - ((100.0 - rh) / 100.0) ** 1.7) + 0.0694 * math.sqrt(wind) * (1.0 - ((100.0 - rh) / 100.0) ** 8)
            kw = k1 * 0.581 * math.exp(0.0365 * temp)
            m = ew - (ew - mo) * 10.0 ** (-kw)
        else:
            m = mo
    return min(max(59.5 * (250.0 - m) / (147.2 + m), 0.0), 101.0)


def hourly_ffmc(temp: float, rh: float, wind: float, rain: float, ffmc_prev: float) -> float:
    """FFMC after one hour of weather (Van Wagner 1977, as in cffdrs::hffmc).

    Same physics as the daily code, but with a one-hour drying/wetting step and no
    canopy interception. Used by the fire-spread simulation to follow day and night.
    """
    rh = min(max(rh, 0.0), 100.0)
    mo = 147.27723 * (101.0 - ffmc_prev) / (59.5 + ffmc_prev)
    if rain > 0:
        wetting = 42.5 * rain * math.exp(-100.0 / (251.0 - mo)) * (1.0 - math.exp(-6.93 / rain))
        if mo > 150.0:
            wetting += 0.0015 * (mo - 150.0) ** 2 * math.sqrt(rain)
        mo = min(mo + wetting, 250.0)
    ed = 0.942 * rh ** 0.679 + 11.0 * math.exp((rh - 100.0) / 10.0) + 0.18 * (21.1 - temp) * (1.0 - math.exp(-0.115 * rh))
    ew = 0.618 * rh ** 0.753 + 10.0 * math.exp((rh - 100.0) / 10.0) + 0.18 * (21.1 - temp) * (1.0 - math.exp(-0.115 * rh))
    if mo > ed:
        k1 = 0.424 * (1.0 - (rh / 100.0) ** 1.7) + 0.0694 * math.sqrt(wind) * (1.0 - (rh / 100.0) ** 8)
        kd = k1 * 0.0579 * math.exp(0.0365 * temp)
        m = ed + (mo - ed) * 10.0 ** (-kd)
    elif mo < ew:
        k1 = 0.424 * (1.0 - ((100.0 - rh) / 100.0) ** 1.7) + 0.0694 * math.sqrt(wind) * (1.0 - ((100.0 - rh) / 100.0) ** 8)
        kw = k1 * 0.0579 * math.exp(0.0365 * temp)
        m = ew - (ew - mo) * 10.0 ** (-kw)
    else:
        m = mo
    return min(max(59.5 * (250.0 - m) / (147.27723 + m), 0.0), 101.0)


def dmc(temp: float, rh: float, rain: float, dmc_prev: float, month: int, lat: float) -> float:
    """Duff Moisture Code."""
    rh = min(max(rh, 0.0), 100.0)
    temp = max(temp, -1.1)
    k = 1.894 * (temp + 1.1) * (100.0 - rh) * _dmc_day_length(lat, month) * 1e-6
    if rain > 1.5:
        re = 0.92 * rain - 1.27
        mo = 20.0 + math.exp(5.6348 - dmc_prev / 43.43)
        if dmc_prev <= 33.0:
            b = 100.0 / (0.5 + 0.3 * dmc_prev)
        elif dmc_prev <= 65.0:
            b = 14.0 - 1.3 * math.log(dmc_prev)
        else:
            b = 6.2 * math.log(dmc_prev) - 17.2
        mr = mo + 1000.0 * re / (48.77 + b * re)
        pr = max(244.72 - 43.43 * math.log(mr - 20.0), 0.0)
    else:
        pr = dmc_prev
    return max(pr + 100.0 * k, 0.0)


def dc(temp: float, rain: float, dc_prev: float, month: int, lat: float) -> float:
    """Drought Code."""
    temp = max(temp, -2.8)
    if rain > 2.8:
        rd = 0.83 * rain - 1.27
        qo = 800.0 * math.exp(-dc_prev / 400.0)
        qr = qo + 3.937 * rd
        dr = max(400.0 * math.log(800.0 / qr), 0.0)
    else:
        dr = dc_prev
    v = max(0.36 * (temp + 2.8) + _dc_day_length(lat, month), 0.0)
    return max(dr + 0.5 * v, 0.0)


def isi(wind: float, ffmc_value: float) -> float:
    """Initial Spread Index."""
    m = 147.2 * (101.0 - ffmc_value) / (59.5 + ffmc_value)
    f_wind = math.exp(0.05039 * wind)
    f_fuel = 91.9 * math.exp(-0.1386 * m) * (1.0 + m ** 5.31 / 4.93e7)
    return 0.208 * f_wind * f_fuel


def bui(dmc_value: float, dc_value: float) -> float:
    """Buildup Index."""
    if dmc_value == 0 and dc_value == 0:
        return 0.0
    if dmc_value <= 0.4 * dc_value:
        u = 0.8 * dmc_value * dc_value / (dmc_value + 0.4 * dc_value)
    else:
        u = dmc_value - (1.0 - 0.8 * dc_value / (dmc_value + 0.4 * dc_value)) * (0.92 + (0.0114 * dmc_value) ** 1.7)
    return max(u, 0.0)


def fwi(isi_value: float, bui_value: float) -> float:
    """Fire Weather Index."""
    if bui_value <= 80.0:
        f_d = 0.626 * bui_value ** 0.809 + 2.0
    else:
        f_d = 1000.0 / (25.0 + 108.64 * math.exp(-0.023 * bui_value))
    b = 0.1 * isi_value * f_d
    if b > 1.0:
        return math.exp(2.72 * (0.434 * math.log(b)) ** 0.647)
    return b


# ---------------------------------------------------------------------------
# FWI -> FireSight index 0..100 and danger level
# ---------------------------------------------------------------------------

# EFFIS danger classes by FWI value, mapped onto our 0..100 scale so that every
# class gets an equal 20-point band (see docs/API.md for the level names).
_FWI_BREAKS = [0.0, 11.2, 21.3, 38.0, 50.0, 80.0]
_INDEX_BREAKS = [0.0, 20.0, 40.0, 60.0, 80.0, 100.0]
LEVELS = [
    ("low", "Низький"),
    ("moderate", "Помірний"),
    ("high", "Високий"),
    ("very_high", "Дуже високий"),
    ("extreme", "Надзвичайний"),
]


def fwi_to_index(fwi_value: float) -> int:
    """Piecewise-linear map of FWI onto 0..100 (FWI 50+ = extreme = 80+)."""
    for i in range(1, len(_FWI_BREAKS)):
        if fwi_value <= _FWI_BREAKS[i]:
            f0, f1 = _FWI_BREAKS[i - 1], _FWI_BREAKS[i]
            i0, i1 = _INDEX_BREAKS[i - 1], _INDEX_BREAKS[i]
            return round(i0 + (fwi_value - f0) / (f1 - f0) * (i1 - i0))
    return 100


def index_level(index: int) -> tuple[str, str]:
    """(level id, Ukrainian label) for a 0..100 index."""
    return LEVELS[min(index // 20, len(LEVELS) - 1)]


# ---------------------------------------------------------------------------
# Whole time series for one place
# ---------------------------------------------------------------------------

RAIN_DAY_MM = 1.0  # a day with at least this much rain "breaks" a dry spell


def compute_risk(lat: float, daily: dict, today_index: int) -> dict:
    """Runs FWI over the whole series and describes today plus the forecast.

    daily: Open-Meteo "daily" block with time, temperature_2m_max,
           relative_humidity_2m_min, wind_speed_10m_mean, precipitation_sum.
    today_index: position of today in the series (= number of past days).
    """
    days = daily["time"]
    temps = daily["temperature_2m_max"]
    rhs = daily["relative_humidity_2m_min"]
    winds = daily["wind_speed_10m_mean"]
    rains = daily["precipitation_sum"]

    f, p, d = FFMC_START, DMC_START, DC_START
    per_day = []
    for i, day in enumerate(days):
        t, h, w, r = temps[i], rhs[i], winds[i], rains[i]
        if t is None or h is None or w is None:
            per_day.append(None)  # missing weather: keep the codes, no value for this day
            continue
        r = r or 0.0
        month = date.fromisoformat(day).month
        f = ffmc(t, h, w, r, f)
        p = dmc(t, h, r, p, month, lat)
        d = dc(t, r, d, month, lat)
        i_s = isi(w, f)
        b_u = bui(p, d)
        fw = fwi(i_s, b_u)
        index = fwi_to_index(fw)
        level, label = index_level(index)
        per_day.append({
            "date": day,
            "index": index,
            "level": level,
            "label": label,
            "fwi": {"ffmc": round(f, 1), "dmc": round(p, 1), "dc": round(d, 1),
                    "isi": round(i_s, 1), "bui": round(b_u, 1), "fwi": round(fw, 1)},
        })

    # Dry spell: whole days before today without meaningful rain.
    days_without_rain = 0
    for r in reversed(rains[:today_index]):
        if r is not None and r >= RAIN_DAY_MM:
            break
        days_without_rain += 1

    forecast = [day for day in per_day[today_index:] if day is not None]
    return {
        "now": forecast[0] if forecast else None,
        "factors": {
            "temperature": temps[today_index],
            "humidity": rhs[today_index],
            "wind_speed": winds[today_index],
            "precipitation": rains[today_index],
            "days_without_rain": days_without_rain,
            "days_without_rain_capped": days_without_rain == today_index,  # dry for the whole known history
            "precipitation_7d": round(sum(r or 0.0 for r in rains[max(0, today_index - 7):today_index]), 1),
        },
        "forecast": forecast,
    }
