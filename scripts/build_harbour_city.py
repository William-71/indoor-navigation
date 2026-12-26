#!/usr/bin/env python3
"""Build a Harbour City walk graph from the Lands 3D Pedestrian Network.

Shop points come from OpenStreetMap only when the point names one mapped floor
and sits within 12 m of a mapped path. Outdoor 廣東道 and 海防道 segments from
the same network are added on 地下 when the whole segment stays within 40 m of
the mall outline.
Named path aliases from the pedestrian network are kept as places. The
official floor-plan PDF is a drawing, not a coordinate path network, and is
not traced into this graph.
"""

import json
import math
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

from pyproj import Transformer

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "data" / "harbour-city.json"
UA = {"User-Agent": "indoor-nav-research/1.0", "Accept": "application/json"}
PED = "https://pgrst.open-data.hk/pedestrianroute"
SCHEMA = "csdi_landsd_rcd_1637222018065_52265"
OSM_WAY = 1445402642
SNAP_M = 12
JOIN_M = 1.8
OUTDOOR_M = 40
OUTDOOR_WALK = {1, 5, 6, 15, 30, 32}
OUTDOOR_STREETS = ("廣東道", "海防道")

TO_HK = Transformer.from_crs(4326, 2326, always_xy=True)
TO_WGS = Transformer.from_crs(2326, 4326, always_xy=True)

FLOORS = [
    {"id": "G", "labelZh": "地下", "labelEn": "G/F", "ordinal": 0},
    {"id": "1", "labelZh": "1樓", "labelEn": "1/F", "ordinal": 1},
    {"id": "2", "labelZh": "2樓", "labelEn": "2/F", "ordinal": 2},
    {"id": "3", "labelZh": "3樓", "labelEn": "3/F", "ordinal": 3},
]
FLOOR_BY_ZH = {"地下": "G", "一樓": "1", "1樓": "1", "二樓": "2", "2樓": "2", "三樓": "3", "3樓": "3"}
KIND = {1: "walk", 8: "escalator", 10: "lift", 11: "ramp", 12: "stairs", 15: "walk", 16: "escalator", 18: "lift", 19: "ramp", 20: "stairs"}
KIND_ZH = {"walk": "通道", "escalator": "扶手電梯", "lift": "升降機", "stairs": "樓梯", "ramp": "斜道"}
KIND_PREFIX = {"lift": "L", "escalator": "E", "stairs": "S", "ramp": "R"}
GENERIC_PATH_ALIAS = {"", "行人道", "扶手電梯", "樓梯", "斜道", "升降機", "地下", "一樓", "1樓", "二樓", "2樓", "三樓", "3樓", "G/F", "1/F", "2/F", "3/F", "Footway", "Escalator", "Staircase", "Ramp", "Lift"}


def get_json(url, headers=None):
    req = urllib.request.Request(url, headers=headers or UA)
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read())


def fetch_route_pages(bbox, location, select):
    """Download every matching pedestrian segment. Offset pages are unordered unless asked."""
    headers = {**UA, "Accept-Profile": SCHEMA, "Prefer": "count=exact"}
    rows = []
    expected = None
    offset = 0
    while True:
        query = urllib.parse.urlencode(
            {
                "shape": f"ov.{bbox}",
                "location": location,
                "order": "pedestrianrouteid.asc",
                "limit": "100",
                "offset": str(offset),
                "select": select,
            }
        )
        req = urllib.request.Request(f"{PED}?{query}", headers=headers)
        with urllib.request.urlopen(req, timeout=60) as resp:
            batch = json.loads(resp.read())
            content_range = resp.headers.get("Content-Range") or ""
        if "/" in content_range and content_range.rsplit("/", 1)[1].isdigit():
            expected = int(content_range.rsplit("/", 1)[1])
        rows.extend(batch)
        if len(batch) < 100:
            break
        offset += 100
    unique = {}
    for row in rows:
        unique[row["pedestrianrouteid"]] = row
    if expected is not None and len(unique) != expected:
        raise RuntimeError(f"pedestrian fetch location={location} got {len(unique)} of {expected} segments")
    return list(unique.values())


def harbour_polygon():
    data = get_json(f"https://api.openstreetmap.org/api/0.6/way/{OSM_WAY}/full.json")
    nodes = {el["id"]: (el["lon"], el["lat"]) for el in data["elements"] if el["type"] == "node"}
    way = next(el for el in data["elements"] if el["type"] == "way" and el["id"] == OSM_WAY)
    return [TO_HK.transform(*nodes[nid]) for nid in way["nodes"] if nid in nodes]


def inside(x, y, poly):
    hit = False
    j = len(poly) - 1
    for i, (xi, yi) in enumerate(poly):
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 1e-18) + xi):
            hit = not hit
        j = i
    return hit


def fetch_indoor(poly):
    minx = min(p[0] for p in poly) - 20
    maxx = max(p[0] for p in poly) + 20
    miny = min(p[1] for p in poly) - 20
    maxy = max(p[1] for p in poly) + 20
    bbox = f"POLYGON(({minx} {miny},{maxx} {miny},{maxx} {maxy},{minx} {maxy},{minx} {miny}))"
    rows = fetch_route_pages(bbox, "eq.2", "pedestrianrouteid,aliasnameen,aliasnametc,floorid,buildingid_1,featuretype,shape,enabled")
    kept = []
    for row in rows:
        pts = [p for line in row["shape"]["coordinates"] for p in line]
        if not pts:
            continue
        mx = sum(p[0] for p in pts) / len(pts)
        my = sum(p[1] for p in pts) / len(pts)
        if inside(mx, my, poly) and row.get("enabled", 1) == 1:
            kept.append(row)
    return kept


def dist_to_poly(x, y, poly):
    if inside(x, y, poly):
        return 0
    best = float("inf")
    for i, (ax, ay) in enumerate(poly):
        bx, by = poly[(i + 1) % len(poly)]
        gap, _ = dist_point_seg(x, y, ax, ay, bx, by)
        best = min(best, gap)
    return best


def fetch_outdoor(poly):
    minx = min(p[0] for p in poly) - OUTDOOR_M
    maxx = max(p[0] for p in poly) + OUTDOOR_M
    miny = min(p[1] for p in poly) - OUTDOOR_M
    maxy = max(p[1] for p in poly) + OUTDOOR_M
    bbox = f"POLYGON(({minx} {miny},{maxx} {miny},{maxx} {maxy},{minx} {maxy},{minx} {miny}))"
    rows = fetch_route_pages(bbox, "eq.1", "pedestrianrouteid,aliasnameen,aliasnametc,floorid,buildingid_1,featuretype,shape,enabled")
    kept = []
    for row in rows:
        if row.get("enabled", 1) != 1 or row.get("featuretype") not in OUTDOOR_WALK:
            continue
        alias = (row.get("aliasnametc") or "").strip()
        if not any(street in alias for street in OUTDOOR_STREETS):
            continue
        pts = [p for line in row["shape"]["coordinates"] for p in line]
        if len(pts) < 2:
            continue
        # Keep the source segment only when every point stays near the mall.
        if max(dist_to_poly(p[0], p[1], poly) for p in pts) <= OUTDOOR_M:
            kept.append(row)
    return kept


def lookup_table(table, key, ids, select):
    if not ids:
        return {}
    headers = {**UA, "Accept-Profile": SCHEMA}
    out = {}
    ids = list(ids)
    for i in range(0, len(ids), 40):
        chunk = ids[i : i + 40]
        query = urllib.parse.urlencode({key: f"in.({','.join(str(v) for v in chunk)})", "select": select})
        for row in get_json(f"https://pgrst.open-data.hk/{table}?{query}", headers):
            out[row[key]] = row
    return out


def floor_from_text(text):
    text = text or ""
    for zh, floor_id in FLOOR_BY_ZH.items():
        if zh in text:
            return floor_id
    return None


def median(values):
    values = sorted(values)
    return values[len(values) // 2]


def dist_point_seg(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    if dx == 0 and dy == 0:
        return math.hypot(px - ax, py - ay), (ax, ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    qx, qy = ax + t * dx, ay + t * dy
    return math.hypot(px - qx, py - qy), (qx, qy)


def buffer_line(points, width=1.7):
    if len(points) < 2:
        return None
    left, right = [], []
    for i, (x, y) in enumerate(points):
        if i == 0:
            dx, dy = points[1][0] - x, points[1][1] - y
        elif i == len(points) - 1:
            dx, dy = x - points[i - 1][0], y - points[i - 1][1]
        else:
            dx, dy = points[i + 1][0] - points[i - 1][0], points[i + 1][1] - points[i - 1][1]
        length = math.hypot(dx, dy) or 1
        nx, ny = -dy / length * width, dx / length * width
        left.append([round(x + nx, 2), round(y + ny, 2)])
        right.append([round(x - nx, 2), round(y - ny, 2)])
    ring = left + list(reversed(right))
    return {"exterior": ring, "holes": []}


def convex_hull(points):
    pts = sorted(set((round(x, 2), round(y, 2)) for x, y in points))
    if len(pts) < 3:
        return pts

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def osm_floor(tags):
    ref = (tags.get("level:ref") or "").strip().upper()
    level = (tags.get("level") or "").strip().upper()
    raw = ref or level
    if not raw or any(sep in raw for sep in (";", "-", ",")):
        return None
    if raw in ("G", "GF", "G/F", "0"):
        return "G"
    if raw in ("1", "1/F", "L1"):
        return "1"
    if raw in ("2", "2/F", "L2"):
        return "2"
    if raw in ("3", "3/F", "L3"):
        return "3"
    return None


def osm_shops(poly_hk):
    bbox = "114.164,22.294,114.170,22.300"
    req = urllib.request.Request(
        f"https://api.openstreetmap.org/api/0.6/map?bbox={bbox}",
        headers={"User-Agent": "indoor-nav-research/1.0"},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        root = ET.fromstring(resp.read())
    shops = []
    for el in root:
        if el.tag != "node":
            continue
        tags = {t.get("k"): t.get("v") for t in el.findall("tag")}
        if not tags.get("name"):
            continue
        if not (tags.get("shop") or tags.get("amenity") or tags.get("level") or tags.get("level:ref")):
            continue
        floor_id = osm_floor(tags)
        if not floor_id:
            continue
        lon, lat = float(el.get("lon")), float(el.get("lat"))
        x, y = TO_HK.transform(lon, lat)
        if not inside(x, y, poly_hk):
            continue
        shops.append(
            {
                "osmId": el.get("id"),
                "name": tags.get("name"),
                "nameZh": tags.get("name:zh") or "",
                "nameEn": tags.get("name:en") or tags.get("name"),
                "floorId": floor_id,
                "lon": lon,
                "lat": lat,
                "hk": (x, y),
            }
        )
    return shops


def main():
    poly = harbour_polygon()
    rows = fetch_indoor(poly)
    outdoor_rows = fetch_outdoor(poly)
    floor_ids = {row["floorid"] for row in rows if row.get("floorid")}
    building_ids = {row["buildingid_1"] for row in rows if row.get("buildingid_1")}
    floors = lookup_table("pedrouterelfloorpoly", "floorid", floor_ids, "floorid,buildingid,chinesename,englishname")
    buildings = lookup_table("pedrouterelbldgpoly", "buildingid", building_ids, "buildingid,chinesename,englishname")
    for floor in floors.values():
        if floor.get("buildingid"):
            building_ids.add(floor["buildingid"])
    buildings.update(lookup_table("pedrouterelbldgpoly", "buildingid", building_ids, "buildingid,chinesename,englishname"))

    origin_x = sum(p[0] for p in poly) / len(poly)
    origin_y = sum(p[1] for p in poly) / len(poly)

    def local(x, y):
        return round(x - origin_x, 2), round(y - origin_y, 2)

    # Floor height from segments that already name a floor.
    heights = {floor["id"]: [] for floor in FLOORS}
    prepared = []
    for row in rows:
        floor_meta = floors.get(row.get("floorid")) or {}
        floor_id = FLOOR_BY_ZH.get(floor_meta.get("chinesename") or "") or floor_from_text(row.get("aliasnametc"))
        coords = []
        for line in row["shape"]["coordinates"]:
            for p in line:
                coords.append((p[0], p[1], p[2] if len(p) > 2 else 0))
        if len(coords) < 2:
            continue
        building_id = row.get("buildingid_1") or floor_meta.get("buildingid")
        building = buildings.get(building_id) or {}
        building_zh = (building.get("chinesename") or "").strip()
        if not building_zh and "星光行" in (row.get("aliasnametc") or ""):
            building_zh = "星光行"
        item = {
            "id": row["pedestrianrouteid"],
            "kind": KIND.get(row.get("featuretype"), "walk"),
            "alias": (row.get("aliasnametc") or "").strip(),
            "aliasEn": (row.get("aliasnameen") or "").strip(),
            "floorId": floor_id,
            "buildingZh": building_zh,
            "coords": coords,
            "outdoor": False,
        }
        prepared.append(item)
        if floor_id:
            heights[floor_id].append(sum(p[2] for p in coords) / len(coords))

    for row in outdoor_rows:
        coords = []
        for line in row["shape"]["coordinates"]:
            for p in line:
                coords.append((p[0], p[1], p[2] if len(p) > 2 else 0))
        if len(coords) < 2:
            continue
        prepared.append(
            {
                "id": row["pedestrianrouteid"],
                "kind": "walk",
                "alias": (row.get("aliasnametc") or "").strip() or "室外行人道",
                "aliasEn": (row.get("aliasnameen") or "").strip(),
                "floorId": "G",
                "buildingZh": "",
                "coords": coords,
                "outdoor": True,
            }
        )

    floor_z = {fid: median(vals) for fid, vals in heights.items() if vals}

    def nearest_floor(z):
        return min(floor_z, key=lambda fid: abs(floor_z[fid] - z))

    nodes = []
    edges = []
    units = []
    node_index = {}

    def node_id(floor_id, x, y):
        key = (floor_id, round(x, 1), round(y, 1))
        if key in node_index:
            return node_index[key]
        nid = f"n-{floor_id}-{len(nodes)}"
        node_index[key] = nid
        nodes.append({"id": nid, "floorId": floor_id, "x": x, "y": y, "label": "通道", "category": "walkway", "unitId": None})
        return nid

    connectors = []
    connector_places = []
    code_counts = {"L": 0, "E": 0, "S": 0, "R": 0}

    for item in prepared:
        coords = item["coords"]
        local_pts = [local(x, y) + (z,) for x, y, z in coords]
        start_floor = item["floorId"] or nearest_floor(local_pts[0][2])
        end_floor = item["floorId"] or nearest_floor(local_pts[-1][2])
        if item["kind"] != "walk" and abs(local_pts[0][2] - local_pts[-1][2]) >= 1.5:
            start_floor = nearest_floor(local_pts[0][2])
            end_floor = nearest_floor(local_pts[-1][2])
        floors_touched = []
        prev = None
        for i, (x, y, z) in enumerate(local_pts):
            floor_id = start_floor if i == 0 else end_floor if i == len(local_pts) - 1 else (item["floorId"] or nearest_floor(z))
            if item["kind"] == "walk":
                floor_id = item["floorId"] or nearest_floor(z)
            nid = node_id(floor_id, x, y)
            node = next(n for n in nodes if n["id"] == nid)
            if item.get("outdoor"):
                # A shared indoor node stays indoor so shops still snap to the mall path.
                if node.get("unitId") is None and node.get("label") == "通道":
                    node["outdoor"] = True
            else:
                node["outdoor"] = False
            if prev and prev != nid:
                a = next(n for n in nodes if n["id"] == prev)
                b = node
                meters = round(math.hypot(a["x"] - b["x"], a["y"] - b["y"]), 2)
                kind = "walk" if a["floorId"] == b["floorId"] else item["kind"]
                edge = {"from": prev, "to": nid, "kind": kind, "meters": max(meters, 0.4)}
                if kind != "walk":
                    edge["routeId"] = item["id"]
                edges.append(edge)
            prev = nid
            if floor_id not in floors_touched:
                floors_touched.append(floor_id)
        # Draw the walked line on each floor it stays on.
        by_floor = {}
        for i, (x, y, z) in enumerate(local_pts):
            floor_id = item["floorId"] or nearest_floor(z)
            if item["kind"] != "walk" and abs(local_pts[0][2] - local_pts[-1][2]) >= 1.5:
                floor_id = nearest_floor(z)
            by_floor.setdefault(floor_id, []).append((x, y))
        for floor_id, pts in by_floor.items():
            ring = buffer_line(pts if len(pts) > 1 else [pts[0], (pts[0][0] + 0.8, pts[0][1])])
            if not ring:
                continue
            unit_id = f"u-{item['id']}-{floor_id}"
            units.append(
                {
                    "id": unit_id,
                    "floorId": floor_id,
                    "category": item["kind"] if item["kind"] != "walk" else "walkway",
                    "nameZh": item["alias"] or KIND_ZH.get(item["kind"]),
                    "label": None,
                    "unitNumber": None,
                    "walkable": True,
                    "rings": [ring],
                }
            )
            for node in nodes:
                if node["floorId"] == floor_id and node["unitId"] is None:
                    if any(math.hypot(node["x"] - px, node["y"] - py) < 0.3 for px, py in pts):
                        node["unitId"] = unit_id
                        node["category"] = units[-1]["category"]
                        node["label"] = item["alias"] or KIND_ZH.get(item["kind"], "通道")

        alias = item["alias"]
        if item["kind"] == "walk" and alias and alias not in GENERIC_PATH_ALIAS and not item.get("outdoor"):
            for fid in floors_touched:
                unit_ids = [f"u-{item['id']}-{fid}"]
                landing = next((n for n in nodes if n["floorId"] == fid and n["unitId"] in unit_ids), None)
                if not landing:
                    landing = next((n for n in nodes if n["floorId"] == fid and any(math.hypot(n["x"] - px, n["y"] - py) < 0.4 for px, py in by_floor.get(fid, []))), None)
                if not landing:
                    continue
                floor_label = next(f["labelZh"] for f in FLOORS if f["id"] == fid)
                label = alias if floor_label in alias or alias.endswith("樓") else f"{floor_label} {alias}"
                place_id = f"path-{item['id']}-{fid}"
                if any(place["id"] == place_id for place in connector_places):
                    continue
                connector_places.append(
                    {
                        "id": place_id,
                        "kind": "landmark",
                        "label": label,
                        "floorId": fid,
                        "nodeId": landing["id"],
                        "unitId": landing.get("unitId"),
                        "connectorCode": None,
                        "x": landing["x"],
                        "y": landing["y"],
                        "aliases": [a for a in [alias, item["aliasEn"], label, alias.replace("行人道", "").strip(), alias.replace("二樓", "").replace("三樓", "").replace("一樓", "").strip()] if a],
                        "source": "landsd-pedestrian",
                        "note": "名稱來自地政總署行人道路網的路徑別名，不是現場指示牌，也沒有即時狀態。",
                    }
                )

        if item["kind"] != "walk" and len(floors_touched) >= 1:
            prefix = KIND_PREFIX[item["kind"]]
            code_counts[prefix] += 1
            code = f"{prefix}{code_counts[prefix]}"
            name = item["alias"] or KIND_ZH[item["kind"]]
            cx = sum(p[0] for p in local_pts) / len(local_pts)
            cy = sum(p[1] for p in local_pts) / len(local_pts)
            unit_ids = [f"u-{item['id']}-{fid}" for fid in floors_touched]
            connectors.append(
                {
                    "routeId": item["id"],
                    "id": f"{item['kind']}-{code}",
                    "kind": item["kind"],
                    "nameZh": f"{name} {code}",
                    "code": code,
                    "floors": floors_touched,
                    "x": round(cx, 2),
                    "y": round(cy, 2),
                    "unitIds": unit_ids,
                }
            )
            for fid in floors_touched:
                landing = next((n for n in nodes if n["floorId"] == fid and n["unitId"] in unit_ids), None)
                if not landing:
                    continue
                floor_label = next(f["labelZh"] for f in FLOORS if f["id"] == fid)
                label = f"{floor_label} {name} {code}"
                connector_places.append(
                    {
                        "id": f"connector-{code}-{fid}",
                        "kind": "connector",
                        "label": label,
                        "floorId": fid,
                        "nodeId": landing["id"],
                        "unitId": landing["unitId"],
                        "connectorCode": code,
                        "x": landing["x"],
                        "y": landing["y"],
                        "aliases": [name, code, f"{name} {code}", label, item["aliasEn"]],
                        "source": "landsd-pedestrian",
                        "note": "編號是按路徑位置編的，不是現場指示牌，也沒有即時狀態。",
                    }
                )

    # Join path ends that already meet within the source drawing tolerance.
    by_floor_nodes = {}
    for node in nodes:
        by_floor_nodes.setdefault(node["floorId"], []).append(node)
    for floor_nodes in by_floor_nodes.values():
        for i, a in enumerate(floor_nodes):
            for b in floor_nodes[i + 1 :]:
                gap = math.hypot(a["x"] - b["x"], a["y"] - b["y"])
                if 0 < gap <= JOIN_M:
                    edges.append({"from": a["id"], "to": b["id"], "kind": "walk", "meters": round(gap, 2)})

    deduped = []
    seen_landmarks = set()
    for place in connector_places:
        if place["kind"] == "landmark":
            key = (place["floorId"], place["label"])
            if key in seen_landmarks:
                continue
            seen_landmarks.add(key)
        deduped.append(place)
    connector_by_route = {connector.pop("routeId"): connector["id"] for connector in connectors if connector.get("routeId")}
    for edge in edges:
        route_id = edge.pop("routeId", None)
        if route_id and route_id in connector_by_route:
            edge["connectorId"] = connector_by_route[route_id]
    places = deduped
    shop_notes = []
    for shop in osm_shops(poly):
        floor_nodes = [n for n in nodes if n["floorId"] == shop["floorId"] and not n.get("outdoor")]
        if not floor_nodes:
            continue
        sx, sy = local(*shop["hk"])
        best = min(floor_nodes, key=lambda n: math.hypot(n["x"] - sx, n["y"] - sy))
        gap = math.hypot(best["x"] - sx, best["y"] - sy)
        if gap > SNAP_M:
            continue
        floor_label = next(f["labelZh"] for f in FLOORS if f["id"] == shop["floorId"])
        label = f"{floor_label} {shop['name']}"
        aliases = [shop["name"], shop["nameEn"], shop["nameZh"], label]
        chinese = "".join(ch for ch in shop["name"] if "\u4e00" <= ch <= "\u9fff")
        english = " ".join(part for part in shop["name"].replace("　", " ").split() if not any("\u4e00" <= ch <= "\u9fff" for ch in part))
        for extra in (chinese, english):
            if extra and extra not in aliases:
                aliases.append(extra)
        if "Hermès" in shop["name"] and "Hermes" not in aliases:
            aliases.append("Hermes")
        places.append(
            {
                "id": f"osm-{shop['osmId']}",
                "kind": "shop",
                "label": label,
                "floorId": shop["floorId"],
                "nodeId": best["id"],
                "unitId": best.get("unitId"),
                "x": sx,
                "y": sy,
                "aliases": [a for a in aliases if a],
                "source": "openstreetmap",
                "note": f"位置來自 OpenStreetMap，並接到 {gap:.1f} 米內最近的地政總署行人路徑。這不是現場即時商戶狀態。",
            }
        )
        shop_notes.append(label)

    outlines = []
    all_pts = []
    for floor in FLOORS:
        pts = [(n["x"], n["y"]) for n in nodes if n["floorId"] == floor["id"]]
        all_pts.extend(pts)
        hull = convex_hull(pts)
        if len(hull) >= 3:
            outlines.append({"floorId": floor["id"], "z": floor_z.get(floor["id"]), "rings": [{"exterior": [list(p) for p in hull], "holes": []}]})

    xs = [p[0] for p in all_pts]
    ys = [p[1] for p in all_pts]
    lon0, lat0 = TO_WGS.transform(origin_x, origin_y)
    venue = {
        "venue": {
            "id": "harbour-city",
            "nameZh": "海港城",
            "nameEn": "Harbour City",
            "addressZh": "尖沙咀廣東道 3–27 號",
            "source": "地政總署三維行人道路網的室內線段和商場附近的室外行人道，以及 OpenStreetMap 上有樓層標記的商戶點",
            "sourceUrl": "https://data.gov.hk/tc-data/dataset/hk-landsd-openmap-3d-pedestrian-network",
            "retrieved": "2026-12-26",
            "attribution": "路徑來自地政總署三維行人道路網。商戶點來自 OpenStreetMap。",
            "graphNote": "圖上畫的是公開行人路徑，不是商舖單位輪廓，也不是官方平面圖描出來的舖位。室內路徑只覆蓋地下至3樓已測的線段。地下也畫了商場附近、來源資料裏的室外行人道。沒有即時狀態。",
        },
        "geo": {
            "lon0": lon0,
            "lat0": lat0,
            "metersPerDegLon": 111320 * math.cos(math.radians(lat0)),
            "metersPerDegLat": 110540,
            "snapRadiusM": 18,
        },
        "bounds": {"minX": min(xs) - 12, "minY": min(ys) - 12, "maxX": max(xs) + 12, "maxY": max(ys) + 12},
        "floors": FLOORS,
        "outlines": outlines,
        "units": units,
        "nodes": nodes,
        "edges": edges,
        "connectors": connectors,
        "places": places,
    }
    OUT.write_text(json.dumps(venue, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {OUT} nodes={len(nodes)} edges={len(edges)} places={len(places)} shops={len(shop_notes)}")
    print("shops", ", ".join(shop_notes))


if __name__ == "__main__":
    main()
