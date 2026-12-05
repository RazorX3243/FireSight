"""Tests for the FWI risk module. Run from the project folder:

    backend\\.venv\\Scripts\\python.exe -m unittest discover -s backend -v
"""

import unittest

import risk


class ReferenceDay(unittest.TestCase):
    """First day of the standard FWI test data set (Van Wagner & Pickett 1985,
    also used by the cffdrs package): 13 April, latitude 45.98 N, start-up codes,
    T = 17 °C, RH = 42 %, wind = 25 km/h, no rain."""

    def setUp(self):
        self.ffmc = risk.ffmc(17, 42, 25, 0, risk.FFMC_START)
        self.dmc = risk.dmc(17, 42, 0, risk.DMC_START, 4, 45.98)
        self.dc = risk.dc(17, 0, risk.DC_START, 4, 45.98)
        self.isi = risk.isi(25, self.ffmc)
        self.bui = risk.bui(self.dmc, self.dc)
        self.fwi = risk.fwi(self.isi, self.bui)

    def test_codes(self):
        self.assertAlmostEqual(self.ffmc, 87.69, places=1)
        self.assertAlmostEqual(self.dmc, 8.55, places=1)
        self.assertAlmostEqual(self.dc, 19.01, places=1)

    def test_indices(self):
        self.assertAlmostEqual(self.isi, 10.85, places=1)
        self.assertAlmostEqual(self.bui, 8.49, places=1)
        self.assertAlmostEqual(self.fwi, 10.10, places=1)


class Behaviour(unittest.TestCase):
    def test_rain_wets_fuel(self):
        dry = risk.ffmc(25, 30, 10, 0, 90)
        wet = risk.ffmc(25, 30, 10, 20, 90)
        self.assertLess(wet, dry)

    def test_drought_builds_up(self):
        d = risk.DC_START
        for _ in range(30):
            d = risk.dc(30, 0, d, 7, 45)
        self.assertGreater(d, 150)

    def test_index_mapping_matches_effis_classes(self):
        self.assertEqual(risk.fwi_to_index(0), 0)
        self.assertEqual(risk.fwi_to_index(11.2), 20)   # low -> moderate
        self.assertEqual(risk.fwi_to_index(21.3), 40)   # moderate -> high
        self.assertEqual(risk.fwi_to_index(38.0), 60)   # high -> very high
        self.assertEqual(risk.fwi_to_index(50.0), 80)   # very high -> extreme
        self.assertEqual(risk.fwi_to_index(500), 100)
        self.assertEqual(risk.index_level(19)[0], "low")
        self.assertEqual(risk.index_level(80)[0], "extreme")
        self.assertEqual(risk.index_level(100)[0], "extreme")

    def test_compute_risk_series(self):
        n_past, n_future = 30, 7
        days = [f"2026-11-{d:02d}" for d in range(1, 31)] + [f"2026-12-{d:02d}" for d in range(1, 8)]
        hot_dry = {
            "time": days,
            "temperature_2m_max": [38.0] * 37,
            "relative_humidity_2m_min": [10.0] * 37,
            "wind_speed_10m_mean": [20.0] * 37,
            "precipitation_sum": [5.0] + [0.0] * 36,
        }
        result = risk.compute_risk(9.0, hot_dry, n_past)
        self.assertEqual(len(result["forecast"]), n_future)
        self.assertEqual(result["now"]["date"], "2026-12-01")
        self.assertEqual(result["now"]["level"], "extreme")
        self.assertEqual(result["factors"]["days_without_rain"], 29)

        cold_wet = dict(hot_dry, **{
            "temperature_2m_max": [2.0] * 37,
            "relative_humidity_2m_min": [85.0] * 37,
            "wind_speed_10m_mean": [10.0] * 37,
            "precipitation_sum": [4.0] * 37,
        })
        result = risk.compute_risk(50.0, cold_wet, n_past)
        self.assertEqual(result["now"]["level"], "low")
        self.assertEqual(result["factors"]["days_without_rain"], 0)


if __name__ == "__main__":
    unittest.main()
