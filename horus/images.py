"""Drone image metadata: GPS, altitude, gimbal angles (DJI XMP and generic EXIF), camera model, thumbnails."""
from __future__ import annotations
import hashlib, math, re
from datetime import datetime
from pathlib import Path
from PIL import Image, ImageOps

IMAGE_EXT = {".jpg", ".jpeg", ".tif", ".tiff", ".png", ".dng"}
_XMP_KEYS = {
    "RelativeAltitude": "rel_alt", "AbsoluteAltitude": "abs_alt", "GimbalYawDegree": "yaw",
    "GimbalPitchDegree": "pitch", "GimbalRollDegree": "roll", "FlightYawDegree": "flight_yaw",
    "RtkFlag": "rtk_flag", "RtkStdLon": "rtk_std_lon", "RtkStdLat": "rtk_std_lat", "RtkStdHgt": "rtk_std_hgt",
    "CalibratedFocalLength": "cal_focal_px",
}
_XMP_RE = {k: (re.compile(rb'(?:drone-dji|Camera|xmp):%s="([^"]+)"' % k.encode()),
               re.compile(rb'<(?:drone-dji|Camera):%s>([^<]+)<' % k.encode())) for k in _XMP_KEYS}


def _ratio(v) -> float:
    try:
        return float(v)
    except TypeError:
        return float(v[0]) / float(v[1]) if v[1] else 0.0


def _dms(vals, ref) -> float | None:
    if not vals:
        return None
    d = _ratio(vals[0]) + _ratio(vals[1]) / 60 + _ratio(vals[2]) / 3600
    return -d if ref in ("S", "W", b"S", b"W") else d


def read_xmp(path: Path) -> dict:
    out = {}
    try:
        with open(path, "rb") as f:
            head = f.read(256 * 1024)
    except OSError:
        return out
    s = head.find(b"<x:xmpmeta")
    if s < 0:
        return out
    e = head.find(b"</x:xmpmeta>", s)
    blob = head[s:e if e > 0 else s + 65536]
    for k, name in _XMP_KEYS.items():
        for rx in _XMP_RE[k]:
            m = rx.search(blob)
            if m:
                try:
                    out[name] = float(m.group(1).decode().strip().replace("+", ""))
                except ValueError:
                    pass
                break
    return out


def read_meta(path: Path) -> dict:
    """Return metadata dict for one image. Missing GPS yields lat/lon None (image is still listed)."""
    meta = {"name": path.name, "path": str(path), "size": path.stat().st_size}
    try:
        with Image.open(path) as im:
            meta["width"], meta["height"] = im.size
            ex = im.getexif()
            gps = ex.get_ifd(0x8825) if ex else {}
            exif = ex.get_ifd(0x8769) if ex else {}
            meta["make"] = str(ex.get(0x010F, "")).strip("\x00 ").strip()
            meta["model"] = str(ex.get(0x0110, "")).strip("\x00 ").strip()
            dt = exif.get(0x9003) or ex.get(0x0132)
            if dt:
                try:
                    meta["time"] = datetime.strptime(str(dt).strip("\x00"), "%Y:%m:%d %H:%M:%S").isoformat()
                except ValueError:
                    pass
            if exif.get(0x920A):
                meta["focal_mm"] = _ratio(exif[0x920A])
            if exif.get(0xA405):
                meta["focal35"] = float(exif[0xA405])
            if gps:
                meta["lat"] = _dms(gps.get(2), gps.get(1))
                meta["lon"] = _dms(gps.get(4), gps.get(3))
                if gps.get(6) is not None:
                    alt = _ratio(gps[6])
                    meta["gps_alt"] = -alt if gps.get(5) in (1, b"\x01") else alt
    except Exception as exc:  # unreadable file: keep it visible with an error
        meta["error"] = str(exc)
    meta.update(read_xmp(path))
    if meta.get("lat") is not None and abs(meta["lat"]) < 1e-9 and abs(meta.get("lon") or 0) < 1e-9:
        meta["lat"] = meta["lon"] = None
    if "abs_alt" not in meta and "gps_alt" in meta:
        meta["abs_alt"] = meta["gps_alt"]
    return meta


def file_key(path: Path) -> str:
    st = path.stat()
    return hashlib.sha1(f"{path.name}|{st.st_size}|{int(st.st_mtime)}".encode()).hexdigest()[:16]


def make_thumb(src: Path, dst: Path, size: int = 320) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src) as im:
        im.draft("RGB", (size * 2, size * 2))      # fast JPEG DCT downscale
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((size, size))
        im.save(dst, "JPEG", quality=78)


def sensor_fov(meta: dict) -> tuple[float, float]:
    """Horizontal and vertical field of view in degrees. Falls back to a typical mapping drone (84 deg diagonal)."""
    w, h = meta.get("width") or 4000, meta.get("height") or 3000
    f35 = meta.get("focal35") or 24.0
    diag = math.hypot(w, h)
    # 35 mm equivalent: diagonal 43.27 mm
    half_diag = math.atan(43.27 / 2 / f35)
    px = math.tan(half_diag) / (diag / 2)
    return math.degrees(2 * math.atan(px * w / 2)), math.degrees(2 * math.atan(px * h / 2))


def ground_footprint(meta: dict, ground_alt_rel: float = 0.0):
    """Approximate footprint corners (east, north offsets in metres from the camera) for nadir-ish images.
    Returns None for oblique images looking above the horizon."""
    h = (meta.get("rel_alt") or 0) - ground_alt_rel
    if h <= 1:
        return None
    hf, vf = sensor_fov(meta)
    pitch = meta.get("pitch", -90.0)
    yaw = math.radians(meta.get("yaw", meta.get("flight_yaw", 0.0)) or 0.0)
    tilt = math.radians(90 + pitch)  # 0 = nadir
    corners = []
    for sx, sy in ((-1, 1), (1, 1), (1, -1), (-1, -1)):
        ax = math.radians(hf / 2) * sx
        ay = math.radians(vf / 2) * sy
        # ray in camera frame (x right, y forward when tilted), forward component grows with tilt
        a = tilt + ay
        if a >= math.radians(85):
            return None
        fwd = h * math.tan(a)
        right = math.tan(ax) * math.hypot(h, fwd)
        e = right * math.cos(yaw) + fwd * math.sin(yaw)
        n = -right * math.sin(yaw) + fwd * math.cos(yaw)
        corners.append((e, n))
    return corners
