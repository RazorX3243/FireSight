r"""Tests for the fire-spread simulation on synthetic land cover.

Run from the project folder:
    backend\.venv\Scripts\python.exe -m unittest discover -s backend -v
"""

import unittest

import landcover
import simulate

# Dry, windy summer afternoon, wind FROM the west (blows to the east), steady for the whole run.
WEATHER = [{"temperature": 30.0, "humidity": 25.0, "wind_speed": 20.0, "wind_direction": 270.0,
            "precipitation": 0.0, "snow_depth": 0.0}] * 12
FFMC, BUI = 90.0, 60.0
LAT, LON = 45.0, 30.0


def reach(result, direction):
    """Distance in cells from the ignition cell to the furthest burned cell along a direction."""
    arrival = result["arrival"]
    r0, c0 = result["rows"] // 2, result["cols"] // 2
    dr, dc = direction
    k = 0
    while 0 <= r0 + (k + 1) * dr < result["rows"] and 0 <= c0 + (k + 1) * dc < result["cols"] \
            and arrival[r0 + (k + 1) * dr][c0 + (k + 1) * dc] is not None:
        k += 1
    return k * result["cell_m"]


def burned_cells(result):
    return sum(v is not None for row in result["arrival"] for v in row)


class SimulationTest(unittest.TestCase):
    def run_sim(self, fuel_at, hours=6, weather=WEATHER):
        return simulate.run(LAT, LON, hours, weather, FFMC, BUI, fuel_at)

    def test_wind_stretches_fire_downwind(self):
        result = self.run_sim(lambda lat, lon: 10)  # grassland everywhere
        self.assertGreater(reach(result, (0, 1)), 3 * reach(result, (0, -1)))  # east >> west
        self.assertGreater(result["area_ha"][-1], result["area_ha"][1])

    def test_fire_does_not_cross_water(self):
        lake_lon = LON + 0.01  # a north-south strip of water ~0.8 km east of the ignition
        def fuel_at(lat, lon):
            return 17 if lake_lon <= lon <= lake_lon + 0.01 else 10
        result = self.run_sim(fuel_at)
        cols = result["cols"]
        west, east = result["west"], result["east"]
        for row in result["arrival"]:
            for c, t in enumerate(row):
                if t is not None:
                    cell_lon = west + (c + 0.5) * (east - west) / cols
                    self.assertLess(cell_lon, lake_lon, "fire jumped over the water")

    def test_fuel_types_differ(self):
        head = {}
        for name, code in [("grass", 10), ("conifer", 1), ("deciduous", 4)]:
            head[name] = reach(self.run_sim(lambda lat, lon, code=code: code), (0, 1))
        # FBP: the head fire runs fastest in grass, then conifer; deciduous forest is far slower.
        self.assertGreater(head["grass"], head["conifer"])
        self.assertGreater(head["conifer"], 3 * head["deciduous"])

    def test_water_ignition_is_rejected(self):
        with self.assertRaises(ValueError):
            self.run_sim(lambda lat, lon: 17)

    def test_snow_stops_fire(self):
        snowy = [{**w, "snow_depth": 0.2} for w in WEATHER]
        result = self.run_sim(lambda lat, lon: 10, weather=snowy)
        self.assertEqual(burned_cells(result), 1)
        self.assertEqual(result["summary"]["snow_hours"], 6)

    def test_land_cover_scales_risk(self):
        self.assertEqual(landcover.adjust_index(80, landcover.FUELS["barren"]["risk"]), 4)
        self.assertEqual(landcover.adjust_index(80, landcover.FUELS["grass"]["risk"]), 80)
        self.assertEqual(landcover.class_at(23.0, 10.0), 16)   # Sahara: barren
        self.assertIn(landcover.class_at(43.0, 34.0), (0, 17))  # Black Sea: water


if __name__ == "__main__":
    unittest.main()
