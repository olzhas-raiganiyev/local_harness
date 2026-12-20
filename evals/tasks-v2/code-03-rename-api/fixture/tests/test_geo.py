import unittest

import geo
from geo.cluster import within
from geo.core import haversine_km
from geo.nearest import nearest
from geo.route import route_length

MOSCOW = (55.7558, 37.6173)
SPB = (59.9343, 30.3351)
KAZAN = (55.7963, 49.1088)


class TestGeo(unittest.TestCase):
    def test_km(self):
        self.assertAlmostEqual(haversine_km(MOSCOW, SPB), 634.0, delta=3)

    def test_route(self):
        self.assertAlmostEqual(
            route_length([SPB, MOSCOW, KAZAN]), haversine_km(SPB, MOSCOW) + haversine_km(MOSCOW, KAZAN)
        )

    def test_nearest(self):
        self.assertEqual(nearest(KAZAN, [SPB, MOSCOW]), MOSCOW)

    def test_within(self):
        self.assertEqual(within(MOSCOW, [KAZAN, SPB], 700), [SPB])

    def test_package(self):
        self.assertTrue(hasattr(geo, "haversine_km"))
        self.assertFalse(hasattr(geo, "dist"))
        self.assertIn("haversine_km", geo.__all__)
