r"""Tests for the fire-spread simulation on synthetic land cover.

Run from the project folder:
    backend\.venv\Scripts\python.exe -m unittest discover -s backend -v
"""

import unittest

import landcover
import simulate
import terrain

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

    def test_10m_map_draws_water_inside_modis_grass(self):
        # MODIS sees grass everywhere; the 10 m map shows a river 2 cells east of the ignition.
        def fine(south, west, north, east, rows, cols):
            return [(1, 0.0) if c in (cols // 2 + 2, cols // 2 + 3) else (11, 1.0)
                    for r in range(rows) for c in range(cols)]
        result = simulate.run(LAT, LON, 6, WEATHER, FFMC, BUI, lambda lat, lon: 10, fine)
        centre = result["cols"] // 2
        for row in result["arrival"]:
            self.assertTrue(all(t is None for t in row[centre + 2:]), "fire crossed the river from the 10 m map")
        self.assertTrue(result["fine_cover"])

    def test_fire_runs_uphill(self):
        # No wind; the ground rises to the east with a 30 % slope.
        calm = [{**w, "wind_speed": 0.0} for w in WEATHER]
        def relief(south, west, north, east, rows, cols, cell_m):
            return [max(0.0, (c - cols // 2) * cell_m * 0.3 + 1000.0) for r in range(rows) for c in range(cols)]
        flat = simulate.run(LAT, LON, 6, calm, FFMC, BUI, lambda lat, lon: 10)
        hill = simulate.run(LAT, LON, 6, calm, FFMC, BUI, lambda lat, lon: 10, None, relief)
        # On flat ground a calm fire is round; on the slope it runs uphill (east) much further than downhill.
        self.assertLessEqual(abs(reach(flat, (0, 1)) - reach(flat, (0, -1))), 3 * flat["cell_m"])
        self.assertGreater(reach(hill, (0, 1)), 1.8 * reach(hill, (0, -1)))
        self.assertEqual(hill["summary"]["relief"]["steepest_slope_pct"], 30)

    def test_slope_factor(self):
        self.assertEqual(terrain.slope_factor(0, 100), 1.0)
        self.assertAlmostEqual(terrain.slope_factor(30, 100), 2.3, delta=0.1)   # FBP: 30 % slope ~2.3x
        self.assertAlmostEqual(terrain.slope_factor(100, 100), 10.0, delta=0.1)  # capped at 10x
        self.assertLess(terrain.slope_factor(-30, 100), 1.0)
        self.assertGreaterEqual(terrain.slope_factor(-100, 100), 0.5)

    def test_combine_fuel(self):
        self.assertEqual(landcover.combine_fuel(1, 2, 45.0), "conifer")    # trees + MODIS conifer
        self.assertEqual(landcover.combine_fuel(12, 2, 45.0), "mixed")     # trees MODIS did not see
        self.assertEqual(landcover.combine_fuel(10, 1, 45.0), "water")     # river inside MODIS grass
        self.assertEqual(landcover.combine_fuel(1, 5, 45.0), "cropland")   # field inside MODIS forest
        self.assertEqual(landcover.combine_fuel(4, 0, 45.0), "deciduous")  # no 10 m data: MODIS
        self.assertEqual(landcover.fuel_of_class(2, -3.0), "rainforest")   # Amazon
        self.assertEqual(landcover.fuel_of_class(2, -33.7), "sclerophyll") # Blue Mountains eucalypts

    def test_png_decoder_all_filters(self):
        import struct
        import zlib
        width, rows = 5, [bytes([1, 2, 3, 4, 5]), bytes([6, 7, 8, 9, 10]), bytes([11, 12, 13, 14, 15]),
                          bytes([16, 17, 18, 19, 20]), bytes([21, 22, 23, 24, 25])]

        def paeth(a, b, c):
            p = a + b - c
            pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
            return a if pa <= pb and pa <= pc else (b if pb <= pc else c)

        raw, prev = b"", bytes(width)
        for ftype, line in enumerate(rows):  # filter types 0..4, one per row
            enc = bytearray()
            for x, v in enumerate(line):
                a = line[x - 1] if x else 0
                b = prev[x]
                c = prev[x - 1] if x else 0
                pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][ftype]
                enc.append((v - pred) & 0xFF)
            raw += bytes([ftype]) + bytes(enc)
            prev = line

        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, 5, 8, 0, 0, 0, 0))
               + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
        w, h, pixels = landcover.decode_png_gray(png)
        self.assertEqual((w, h), (5, 5))
        self.assertEqual(pixels, b"".join(rows))

    def test_land_cover_scales_risk(self):
        self.assertEqual(landcover.adjust_index(80, landcover.FUELS["barren"]["risk"]), 4)
        self.assertEqual(landcover.adjust_index(80, landcover.FUELS["grass"]["risk"]), 80)
        self.assertEqual(landcover.class_at(23.0, 10.0), 16)   # Sahara: barren
        self.assertIn(landcover.class_at(43.0, 34.0), (0, 17))  # Black Sea: water


if __name__ == "__main__":
    unittest.main()
