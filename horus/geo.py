"""Coordinate frames. Every project works in a local metric frame: x east, y north (UTM grid), z up,
origin at the area-of-interest centroid. Grid north differs from true north by the meridian
convergence; the frame stores it so sun azimuths can be converted exactly."""
from __future__ import annotations
import math
from dataclasses import dataclass, asdict
from functools import lru_cache
from pyproj import CRS, Transformer


def utm_epsg(lat: float, lon: float) -> int:
    zone = int((lon + 180) // 6) + 1
    if 56 <= lat < 64 and 3 <= lon < 12:
        zone = 32
    if 72 <= lat < 84 and lon >= 0:
        zone = 31 if lon < 9 else 33 if lon < 21 else 35 if lon < 33 else 37
    return (32600 if lat >= 0 else 32700) + zone


@lru_cache(maxsize=16)
def _tf(src: int, dst: int) -> Transformer:
    return Transformer.from_crs(CRS.from_epsg(src), CRS.from_epsg(dst), always_xy=True)


@dataclass
class Frame:
    epsg: int
    e0: float
    n0: float
    z0: float = 0.0          # absolute height (ellipsoid/ODM vertical datum) of local z = 0
    lat: float = 0.0
    lon: float = 0.0
    convergence: float = 0.0  # degrees, grid north = true north + convergence (east positive)

    @classmethod
    def from_latlon(cls, lat: float, lon: float, epsg: int | None = None, z0: float = 0.0) -> "Frame":
        epsg = epsg or utm_epsg(lat, lon)
        e, n = _tf(4326, epsg).transform(lon, lat)
        e, n = round(e), round(n)
        lon2, lat2 = _tf(epsg, 4326).transform(e, n)
        return cls(epsg, float(e), float(n), z0, lat2, lon2, grid_convergence(epsg, lat2, lon2))

    @classmethod
    def from_dict(cls, d: dict) -> "Frame":
        return cls(**{k: d[k] for k in ("epsg", "e0", "n0", "z0", "lat", "lon", "convergence") if k in d})

    def to_dict(self) -> dict:
        return asdict(self)

    def wgs_to_local(self, lat, lon):
        e, n = _tf(4326, self.epsg).transform(lon, lat)
        return e - self.e0, n - self.n0

    def local_to_wgs(self, x, y):
        lon, lat = _tf(self.epsg, 4326).transform(x + self.e0, y + self.n0)
        return lat, lon

    def utm_to_local(self, e, n, epsg: int | None = None):
        if epsg and epsg != self.epsg:
            e, n = _tf(epsg, self.epsg).transform(e, n)
        return e - self.e0, n - self.n0


def grid_convergence(epsg: int, lat: float, lon: float) -> float:
    """Angle from true north to grid north (degrees, clockwise positive), measured numerically."""
    tf = _tf(4326, epsg)
    e1, n1 = tf.transform(lon, lat)
    e2, n2 = tf.transform(lon, lat + 0.001)
    return math.degrees(math.atan2(e2 - e1, n2 - n1))


def polygon_area(pts) -> float:
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        a += x1 * y2 - x2 * y1
    return abs(a) / 2


def aoi_centroid(aoi_latlon) -> tuple[float, float]:
    lat = sum(p[0] for p in aoi_latlon) / len(aoi_latlon)
    lon = sum(p[1] for p in aoi_latlon) / len(aoi_latlon)
    return lat, lon
