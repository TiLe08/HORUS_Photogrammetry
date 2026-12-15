"""Orthophoto, DSM and DTM access in project-local coordinates, and a tile pyramid for the 2D view.
Tile scheme: zoom z has metres-per-pixel R0 / 2**z; tile (tx, ty) of 512 px starts at the raster's
top-left corner (x0, y1) and runs right/down."""
from __future__ import annotations
import io, math
from pathlib import Path
import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.windows import from_bounds
from PIL import Image
from .geo import Frame

TILE = 512


def raster_info(path: Path, frame: Frame) -> dict:
    with rasterio.open(path) as ds:
        b = ds.bounds
        epsg = ds.crs.to_epsg() if ds.crs else frame.epsg
        x0, y0 = frame.utm_to_local(b.left, b.bottom, epsg)
        x1, y1 = frame.utm_to_local(b.right, b.top, epsg)
        px = abs(ds.transform.a)
        extent = max(x1 - x0, y1 - y0)
        r0 = 2 ** math.ceil(math.log2(max(extent, 1) / TILE))
        maxz = max(0, math.ceil(math.log2(r0 / px)))
        return {"path": str(path), "epsg": epsg, "bounds": [x0, y0, x1, y1], "px": px, "r0": r0, "maxz": maxz,
                "width": ds.width, "height": ds.height, "count": ds.count}


def tile(info: dict, frame: Frame, z: int, tx: int, ty: int, cache: Path | None = None) -> bytes | None:
    if cache:
        cf = cache / f"{z}_{tx}_{ty}.webp"
        if cf.exists():
            return cf.read_bytes()
    x0, y0, x1, y1 = info["bounds"]
    mpp = info["r0"] / 2 ** z
    lx0 = x0 + tx * TILE * mpp
    ly1 = y1 - ty * TILE * mpp
    lx1, ly0 = lx0 + TILE * mpp, ly1 - TILE * mpp
    if lx0 >= x1 or lx1 <= x0 or ly1 <= y0 or ly0 >= y1:
        return None
    with rasterio.open(info["path"]) as ds:
        e0, n0 = lx0 + frame.e0, ly0 + frame.n0
        e1, n1 = lx1 + frame.e0, ly1 + frame.n0
        win = from_bounds(e0, n0, e1, n1, ds.transform)
        bands = [1, 2, 3, 4] if ds.count >= 4 else [1, 2, 3] if ds.count >= 3 else [1]
        arr = ds.read(bands, window=win, out_shape=(len(bands), TILE, TILE), boundless=True, fill_value=0,
                      resampling=Resampling.bilinear if mpp > info["px"] * 1.5 else Resampling.nearest)
    if arr.dtype != np.uint8:
        arr = np.clip(arr, 0, 255).astype(np.uint8)
    if len(bands) == 1:
        arr = np.repeat(arr, 3, 0)
    if arr.shape[0] == 3:
        alpha = (arr.max(0) > 0).astype(np.uint8) * 255
        arr = np.concatenate([arr, alpha[None]], 0)
    im = Image.fromarray(np.moveaxis(arr, 0, -1), "RGBA")
    b = io.BytesIO()
    im.save(b, "WEBP", quality=85, method=4)
    data = b.getvalue()
    if cache:
        cache.mkdir(parents=True, exist_ok=True)
        (cache / f"{z}_{tx}_{ty}.webp").write_bytes(data)
    return data


def read_local(info: dict, frame: Frame, bounds_local, px: float, bands=None, resampling=Resampling.bilinear):
    """Read a raster region (local bounds x0,y0,x1,y1) at pixel size px. Returns (array, affine local->pixel)."""
    x0, y0, x1, y1 = bounds_local
    w = max(1, int(round((x1 - x0) / px)))
    h = max(1, int(round((y1 - y0) / px)))
    with rasterio.open(info["path"]) as ds:
        win = from_bounds(x0 + frame.e0, y0 + frame.n0, x1 + frame.e0, y1 + frame.n0, ds.transform)
        bands = bands or list(range(1, min(ds.count, 3) + 1))
        arr = ds.read(bands, window=win, out_shape=(len(bands), h, w), boundless=True,
                      fill_value=ds.nodata if ds.nodata is not None else 0, resampling=resampling)
        nodata = ds.nodata
    A = np.array([[1 / px, 0, -x0 / px], [0, -1 / px, y1 / px]])
    return arr, A, nodata


def sample_points(info: dict, frame: Frame, xy: np.ndarray) -> np.ndarray:
    """Sample a single-band raster (DSM/DTM) at local points; NaN where nodata."""
    with rasterio.open(info["path"]) as ds:
        pts = [(x + frame.e0, y + frame.n0) for x, y in xy]
        vals = np.array([v[0] for v in ds.sample(pts)], float)
        if ds.nodata is not None:
            vals[vals == ds.nodata] = np.nan
    return vals


def preview_jpeg(info: dict, frame: Frame, size: int = 480) -> bytes:
    x0, y0, x1, y1 = info["bounds"]
    px = max(x1 - x0, y1 - y0) / size
    arr, _, _ = read_local(info, frame, info["bounds"], px)
    im = Image.fromarray(np.moveaxis(np.clip(arr[:3], 0, 255).astype(np.uint8), 0, -1))
    b = io.BytesIO()
    im.save(b, "JPEG", quality=80)
    return b.getvalue()


def build_basemap(frame: Frame, aoi_local, out: Path, url_tpl: str, mpp_target: float = 0.15,
                  margin: float = 40.0, progress=None, client=None) -> Path:
    """Download web map tiles (XYZ, Web Mercator) around the area and warp them into a UTM GeoTIFF,
    so projects without drone data (or before processing) have a georeferenced background."""
    import httpx
    from rasterio.transform import from_bounds as tf_from_bounds
    from rasterio.warp import reproject
    pts = np.asarray(aoi_local, float)
    lx0, ly0 = pts.min(0) - margin
    lx1, ly1 = pts.max(0) + margin
    lat0, lon0 = frame.local_to_wgs(lx0, ly0)
    lat1, lon1 = frame.local_to_wgs(lx1, ly1)
    z = int(np.clip(round(math.log2(156543.03 * math.cos(math.radians(frame.lat)) / mpp_target)), 10, 20))

    def tilexy(lat, lon):
        n = 2 ** z
        x = (lon + 180) / 360 * n
        y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
        return x, y
    fx0, fy1 = tilexy(min(lat0, lat1), min(lon0, lon1))
    fx1, fy0 = tilexy(max(lat0, lat1), max(lon0, lon1))
    tx0, tx1, ty0, ty1 = int(fx0), int(fx1), int(fy0), int(fy1)
    if (tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 900:
        raise ValueError("area too large for basemap")
    W, H = (tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256
    mosaic = np.zeros((3, H, W), np.uint8)
    own = client is None
    client = client or httpx.Client(timeout=30, headers={"User-Agent": "HORUS-PV-planner"})
    total = (tx1 - tx0 + 1) * (ty1 - ty0 + 1)
    k = 0
    try:
        for ty in range(ty0, ty1 + 1):
            for tx in range(tx0, tx1 + 1):
                r = client.get(url_tpl.format(z=z, x=tx, y=ty))
                if r.status_code == 200:
                    im = Image.open(io.BytesIO(r.content)).convert("RGB")
                    mosaic[:, (ty - ty0) * 256:(ty - ty0 + 1) * 256, (tx - tx0) * 256:(tx - tx0 + 1) * 256] = \
                        np.moveaxis(np.asarray(im), -1, 0)
                k += 1
                if progress:
                    progress(80 * k / total, "download")
    finally:
        if own:
            client.close()
    R = 6378137.0
    def merc(tx, ty):
        n = 2 ** z
        return tx / n * 2 * math.pi * R - math.pi * R, math.pi * R - ty / n * 2 * math.pi * R
    mx0, my1 = merc(tx0, ty0)
    mx1, my0 = merc(tx1 + 1, ty1 + 1)
    src_t = tf_from_bounds(mx0, my0, mx1, my1, W, H)
    dst_w, dst_h = int((lx1 - lx0) / mpp_target), int((ly1 - ly0) / mpp_target)
    dst_t = tf_from_bounds(lx0 + frame.e0, ly0 + frame.n0, lx1 + frame.e0, ly1 + frame.n0, dst_w, dst_h)
    dst = np.zeros((3, dst_h, dst_w), np.uint8)
    reproject(mosaic, dst, src_transform=src_t, src_crs="EPSG:3857", dst_transform=dst_t,
              dst_crs=f"EPSG:{frame.epsg}", resampling=Resampling.bilinear)
    out.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(out, "w", driver="GTiff", width=dst_w, height=dst_h, count=3, dtype="uint8",
                       crs=f"EPSG:{frame.epsg}", transform=dst_t, compress="JPEG", tiled=True,
                       photometric="YCBCR") as ds:
        ds.write(dst)
    return out
