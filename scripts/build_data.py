#!/usr/bin/env python3
"""Build the compact data files used by Grid Globe.

Inputs
  - EIA-860M monthly generator inventory (xlsx), Nov 2026 release
  - Location audit CSV (46 plant records whose pin sits >20 km outside the listed county)
  - Census 2023 cartographic county boundaries (cb_2023_us_county_500k shapefile)
  - us-atlas / world-atlas TopoJSON (for border lines)

Outputs (in data/)
  - plants.json   columnar arrays, one record per plant
  - audit.json    the 46 audited records with pin, expected location, distance, error type
  - borders.bin   Int16 line segments (lon, lat pairs, scaled) for coastlines, countries and US states

Usage
  pip install openpyxl pyshp
  python scripts/build_data.py --xlsx eia860m_nov2026.xlsx --audit audit.csv \
      --counties cb_2023_us_county_500k.shp
"""
import argparse, csv, json, math, re, struct, urllib.request, os
from collections import defaultdict

import openpyxl
import shapefile  # pyshp

FUELS = ["solar", "wind", "gas", "coal", "nuclear", "hydro", "battery", "other"]
COAL = {"BIT", "SUB", "LIG", "RC", "ANT", "WC", "SC", "SGC"}
GAS = {"NG", "OG", "BFG", "PG", "SG", "LFG_X"}


def fuel_of(code, tech):
    code = (code or "").strip().upper()
    if code == "SUN": return "solar"
    if code == "WND": return "wind"
    if code in GAS: return "gas"
    if code in COAL: return "coal"
    if code == "NUC": return "nuclear"
    if code == "WAT": return "hydro"
    if code == "MWH": return "battery"
    t = (tech or "").lower()
    if "natural gas" in t: return "gas"
    if "coal" in t: return "coal"
    return "other"


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def read_sheet(wb, name, status):
    ws = wb[name]
    rows = ws.iter_rows(values_only=True)
    header = None
    for r in rows:
        if r and r[0] == "Entity ID":
            header = [str(c).strip() if c is not None else "" for c in r]
            break
    ix = {h: i for i, h in enumerate(header)}
    for r in rows:
        pid = r[ix["Plant ID"]]
        if pid in (None, "") or not isinstance(pid, (int, float)):
            continue
        yield {
            "id": int(pid),
            "name": (r[ix["Plant Name"]] or "").strip(),
            "state": (r[ix["Plant State"]] or "").strip(),
            "county": (r[ix["County"]] or "").strip(),
            "mw": num(r[ix["Nameplate Capacity (MW)"]]) or 0.0,
            "tech": (r[ix["Technology"]] or "").strip(),
            "code": r[ix["Energy Source Code"]],
            "lat": num(r[ix["Latitude"]]),
            "lon": num(r[ix["Longitude"]]),
            "status": status,
        }


def build_plants(xlsx):
    wb = openpyxl.load_workbook(xlsx, read_only=True)
    plants = {}
    for sheet, status in [("Operating", "op"), ("Operating_PR", "op"), ("Planned", "pl"), ("Planned_PR", "pl")]:
        for g in read_sheet(wb, sheet, status):
            p = plants.get(g["id"])
            if p is None:
                p = plants[g["id"]] = {
                    "id": g["id"], "name": g["name"], "state": g["state"], "county": g["county"],
                    "lat": g["lat"], "lon": g["lon"], "op": 0.0, "pl": 0.0,
                    "fuelmw": defaultdict(float), "techmw": defaultdict(float),
                }
            if p["lat"] is None and g["lat"] is not None:
                p["lat"], p["lon"] = g["lat"], g["lon"]
            p[g["status"]] += g["mw"]
            p["fuelmw"][fuel_of(g["code"], g["tech"])] += g["mw"]
            p["techmw"][g["tech"]] += g["mw"]
    out = [p for p in plants.values() if p["lat"] is not None and p["lon"] is not None]
    out.sort(key=lambda p: -(p["op"] + p["pl"]))
    return out, wb


def ring_centroid(pts):
    a = cx = cy = 0.0
    for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
        c = x0 * y1 - x1 * y0
        a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c
    if abs(a) < 1e-12:
        return None, 0
    return (cx / (3 * a), cy / (3 * a)), abs(a) / 2


def norm_county(s):
    s = s.lower().replace(".", "").replace("saint ", "st ").strip()
    for suf in [" county", " parish", " census area", " borough", " municipio", " city and borough"]:
        if s.endswith(suf): s = s[: -len(suf)]
    return re.sub(r"\s+", " ", s)


def county_centroids(shp):
    r = shapefile.Reader(shp)
    fields = [f[0] for f in r.fields[1:]]
    out = {}
    for sr in r.iterShapeRecords():
        rec = dict(zip(fields, sr.record))
        pts, parts = sr.shape.points, list(sr.shape.parts) + [len(sr.shape.points)]
        best, area = None, -1
        for a, b in zip(parts, parts[1:]):
            c, ar = ring_centroid([tuple(p) for p in pts[a:b]])
            if c and ar > area: best, area = c, ar
        if best:
            out[(norm_county(rec["NAME"]), rec["STUSPS"])] = (round(best[1], 4), round(best[0], 4))
    return out


def geodesic_km(lat1, lon1, lat2, lon2):
    """WGS84 ellipsoidal distance (Vincenty inverse), in km."""
    a, f = 6378137.0, 1 / 298.257223563
    b = (1 - f) * a
    L = math.radians(lon2 - lon1)
    U1, U2 = math.atan((1 - f) * math.tan(math.radians(lat1))), math.atan((1 - f) * math.tan(math.radians(lat2)))
    sU1, cU1, sU2, cU2 = math.sin(U1), math.cos(U1), math.sin(U2), math.cos(U2)
    lam = L
    for _ in range(200):
        sl, cl = math.sin(lam), math.cos(lam)
        ss = math.hypot(cU2 * sl, cU1 * sU2 - sU1 * cU2 * cl)
        if ss == 0: return 0.0
        cs = sU1 * sU2 + cU1 * cU2 * cl
        sig = math.atan2(ss, cs)
        sa = cU1 * cU2 * sl / ss
        c2a = 1 - sa * sa
        c2sm = cs - 2 * sU1 * sU2 / c2a if c2a else 0
        C = f / 16 * c2a * (4 + f * (4 - 3 * c2a))
        lp, lam = lam, L + (1 - C) * f * sa * (sig + C * ss * (c2sm + C * cs * (-1 + 2 * c2sm * c2sm)))
        if abs(lam - lp) < 1e-12: break
    u2 = c2a * (a * a - b * b) / (b * b)
    A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)))
    B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)))
    ds = B * ss * (c2sm + B / 4 * (cs * (-1 + 2 * c2sm * c2sm) - B / 6 * c2sm * (-3 + 4 * ss * ss) * (-3 + 4 * c2sm * c2sm)))
    return b * A * (sig - ds) / 1000


COORD_RE = re.compile(r"~?(-?\d{1,2}\.\d{2,6})\s*,\s*(-\d{2,3}\.\d{2,6})")

# Hand-verified site locations that the CSV states in prose rather than as a coordinate pair.
OVERRIDES = {
    70178: {"lat": 33.56734, "lon": -114.83461, "basis": "Sentinel-2 array centroid (RWQCB order R7-2024-0042 site 1.6 km away)"},
}
COUNTY_FIX = {68876: ("chickasaw", "MS")}  # Okolona: listed county does not exist; evidence says Chickasaw Co.


def err_type(s):
    s = s.lower()
    if s.startswith("both"): return "both"
    if s.startswith("pin"): return "pin"
    if s.startswith("county"): return "county"
    return "unresolved"


def build_audit(csv_path, plants_by_id, centroids):
    out = []
    with open(csv_path, newline="") as f:
        for row in csv.DictReader(f):
            pid = int(row["plant_id"])
            p = plants_by_id.get(pid)
            if p is None:
                print("audit plant missing from inventory:", pid); continue
            et = err_type(row["wrong_field"])
            cty, st = [x.strip() for x in row["listed_county"].split("(")[0].rsplit(",", 1)]
            key = COUNTY_FIX.get(pid, (norm_county(cty), st))
            cen = centroids.get(key)
            target, basis = None, None
            m = COORD_RE.search(row["evidence"])
            if pid in OVERRIDES:
                o = OVERRIDES[pid]; target, basis = (o["lat"], o["lon"]), o["basis"]
            elif m and et in ("pin", "both"):
                target, basis = (float(m.group(1)), float(m.group(2))), "site coordinate from public record"
            elif cen and et in ("pin", "both"):
                target, basis = cen, "centroid of listed county (approximate)"
            elif cen and et == "county":
                target, basis = cen, "centroid of the county EIA lists (pin looks right)"
            elif cen:
                target, basis = cen, "centroid of listed county (unverified)"
            dist = round(geodesic_km(p["lat"], p["lon"], *target), 1) if target else None
            km_out = num(row["km_outside_listed"])
            out.append({
                "id": pid, "name": row["name"].strip(), "mw": num(row["mw"]),
                "sheet": row["sheet"], "status": row["status"],
                "listed": row["listed_county"], "pinIn": row["pin_falls_in"],
                "kmOutside": km_out, "type": et, "wrong": row["wrong_field"],
                "evidence": row["evidence"],
                "pin": [round(p["lat"], 5), round(p["lon"], 5)],
                "target": [round(target[0], 5), round(target[1], 5)] if target else None,
                "targetBasis": basis, "distKm": dist,
            })
    out.sort(key=lambda a: -(a["mw"] or 0))
    return out


def topo_lines(path_or_url, objects=None):
    if path_or_url.startswith("http"):
        data = json.loads(urllib.request.urlopen(path_or_url).read())
    else:
        data = json.load(open(path_or_url))
    sx, sy = data["transform"]["scale"]; tx, ty = data["transform"]["translate"]
    lines = []
    for arc in data["arcs"]:
        x = y = 0; pts = []
        for dx, dy in arc:
            x += dx; y += dy
            pts.append((x * sx + tx, y * sy + ty))
        lines.append(pts)
    return lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--xlsx", required=True)
    ap.add_argument("--audit", required=True)
    ap.add_argument("--counties", required=True)
    ap.add_argument("--counties-fallback", default=None, help="older county shapefile (CT counties)")
    ap.add_argument("--states", default="https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json")
    ap.add_argument("--countries", default="https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "data"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)

    plants, _ = build_plants(a.xlsx)
    techs, tech_ix = [], {}
    cols = {k: [] for k in ["id", "name", "state", "county", "lat", "lon", "op", "pl", "fuel", "tech"]}
    for p in plants:
        fuel = max(p["fuelmw"].items(), key=lambda kv: kv[1])[0] if any(p["fuelmw"].values()) else next(iter(p["fuelmw"]))
        tech = max(p["techmw"].items(), key=lambda kv: kv[1])[0]
        if tech not in tech_ix: tech_ix[tech] = len(techs); techs.append(tech)
        cols["id"].append(p["id"]); cols["name"].append(p["name"]); cols["state"].append(p["state"])
        cols["county"].append(p["county"]); cols["lat"].append(round(p["lat"], 4)); cols["lon"].append(round(p["lon"], 4))
        cols["op"].append(round(p["op"], 1)); cols["pl"].append(round(p["pl"], 1))
        cols["fuel"].append(FUELS.index(fuel)); cols["tech"].append(tech_ix[tech])
    meta = {"source": "U.S. EIA Form 860M, November 2026 release (Operating, Planned, Operating_PR, Planned_PR sheets)",
            "fuels": FUELS, "techs": techs, "count": len(plants)}
    with open(os.path.join(a.out, "plants.json"), "w") as f:
        json.dump({"meta": meta, **cols}, f, separators=(",", ":"))

    centroids = county_centroids(a.counties)
    if a.counties_fallback:  # e.g. 2020 vintage, which still has Connecticut's old counties
        for k, v in county_centroids(a.counties_fallback).items():
            centroids.setdefault(k, v)
    audit = build_audit(a.audit, {p["id"]: p for p in plants}, centroids)
    with open(os.path.join(a.out, "audit.json"), "w") as f:
        json.dump({"meta": {"records": len(audit), "mw": round(sum(x["mw"] or 0 for x in audit), 1),
                            "threshold_km": 20}, "records": audit}, f, indent=1)

    # Border lines: world countries + US states, as Int16 segment endpoints (lon/180, lat/90 scaled to 32767).
    segs = []
    for pts in topo_lines(a.countries) + topo_lines(a.states):
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            if abs(x1 - x0) > 180: continue
            q = [round(x0 / 180 * 32767), round(y0 / 90 * 32767), round(x1 / 180 * 32767), round(y1 / 90 * 32767)]
            if q[:2] != q[2:]: segs += q
    with open(os.path.join(a.out, "borders.bin"), "wb") as f:
        f.write(struct.pack("<%dh" % len(segs), *segs))

    print(f"plants: {len(plants)}  op GW {sum(cols['op'])/1000:.1f}  planned GW {sum(cols['pl'])/1000:.1f}")
    print(f"audit: {len(audit)} records, {sum(x['mw'] or 0 for x in audit):.1f} MW; no target: {[x['id'] for x in audit if not x['target']]}")
    print(f"border segments: {len(segs)//4}")


if __name__ == "__main__":
    main()
