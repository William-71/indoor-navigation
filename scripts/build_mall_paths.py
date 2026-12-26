#!/usr/bin/env python3
"""Build walk graphs from Lands 3D Pedestrian Network indoor segments.

Each mall is the set of pedestrian-network buildings whose source name is that
mall. Shop points come from OpenStreetMap only when the point names one mapped
floor and sits within 12 m of a mapped path on that floor. No floor plan is
traced, and no corridor is added beyond the source segments.
"""

import json
import math
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

from pyproj import Transformer

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "public" / "data"
UA = {"User-Agent": "indoor-nav-research/1.0", "Accept": "application/json"}
PED = "https://pgrst.open-data.hk/pedestrianroute"
SCHEMA = "csdi_landsd_rcd_1637222018065_52265"
SNAP_M = 12
JOIN_M = 1.8

TO_HK = Transformer.from_crs(4326, 2326, always_xy=True)
TO_WGS = Transformer.from_crs(2326, 4326, always_xy=True)

KIND = {1: "walk", 2: "walk", 8: "escalator", 10: "lift", 11: "ramp", 12: "stairs", 15: "walk", 16: "escalator", 18: "lift", 19: "ramp", 20: "stairs"}
KIND_ZH = {"walk": "通道", "escalator": "扶手電梯", "lift": "升降機", "stairs": "樓梯", "ramp": "斜道"}
KIND_PREFIX = {"lift": "L", "escalator": "E", "stairs": "S", "ramp": "R"}
GENERIC_PATH_ALIAS = {
    "", "行人道", "扶手電梯", "樓梯", "斜道", "升降機", "天橋",
    "地下", "一樓", "1樓", "二樓", "2樓", "三樓", "3樓", "四樓", "五樓",
    "G/F", "1/F", "2/F", "3/F", "Footway", "Escalator", "Staircase", "Ramp", "Lift",
}

FLOOR_ALIASES = {
    "地下": ("G", "地下", "G/F", 0),
    "一樓": ("1", "1樓", "1/F", 1),
    "一層": ("1", "1樓", "1/F", 1),
    "1樓": ("1", "1樓", "1/F", 1),
    "圓方(一樓)": ("1", "1樓", "1/F", 1),
    "二樓": ("2", "2樓", "2/F", 2),
    "二層": ("2", "2樓", "2/F", 2),
    "2樓": ("2", "2樓", "2/F", 2),
    "三樓": ("3", "3樓", "3/F", 3),
    "三層": ("3", "3樓", "3/F", 3),
    "3樓": ("3", "3樓", "3/F", 3),
    "四樓": ("4", "4樓", "4/F", 4),
    "五樓": ("5", "5樓", "5/F", 5),
    "地庫": ("B1", "地庫", "B1", -1),
    "地庫一層": ("B1", "地庫一層", "B1", -1),
    "地庫二層": ("B2", "地庫二層", "B2", -2),
    "地庫三層": ("B3", "地庫三層", "B3", -3),
    "高層地下": ("UG", "高層地下", "UG", 0.5),
    "低層地下一樓": ("LG1", "低層地下一樓", "LG1", -1),
    "低層地下二樓": ("LG2", "低層地下二樓", "LG2", -2),
    "港鐵層": ("MTR", "港鐵層", "MTR", -0.5),
    "平台": ("P", "平台", "Podium", 1.5),
}

MALLS = [
    {
        "id": "cityplaza",
        "nameZh": "太古城中心",
        "nameEn": "Cityplaza",
        "addressZh": "太古城道",
        "buildings": [1103117200, 1103117013, 1103121137, 1103121138],
        "connect": True,
        "coverage": "行人道路網裏名稱為太古城中心、太古城中心三座和太古城中心四座的室內線段。太古城天橋和太古灣道天橋接上部分二樓線段。仍有線段沒有接上。",
    },
    {
        "id": "times-square",
        "nameZh": "時代廣場",
        "nameEn": "Times Square",
        "addressZh": "勿地臣街1號",
        "buildings": [1103118087],
        "coverage": "行人道路網裏名稱為時代廣場的室內線段，樓層只有地庫二層、地庫一層和地下。地面以上的樓層沒有室內線段。OpenStreetMap 在時代廣場建築物內沒有帶樓層的可走室內路徑。建築物內有一條沒有樓層標記的行人線，不能放到某一層。附近帶樓層的室內路徑在希慎廣場，不在時代廣場。",
    },
    {
        "id": "new-town-plaza",
        "nameZh": "新城市廣場",
        "nameEn": "New Town Plaza",
        "addressZh": "沙田",
        "buildings": [1102438855],
        "coverage": "行人道路網只有名稱為新城市廣場第三期的室內線段，樓層是1樓至3樓。主樓路徑要另外加入 OpenStreetMap 上有樓層標記的一期室內路徑。",
    },
    {
        "id": "festival-walk",
        "nameZh": "又一城",
        "nameEn": "Festival Walk",
        "addressZh": "達之路80號",
        "buildings": [1108245363, 1108222840],
        "coverage": "行人道路網裏名稱為又一城的室內線段。",
    },
    {
        "id": "elements",
        "nameZh": "圓方",
        "nameEn": "Elements",
        "addressZh": "柯士甸道西1號",
        "buildings": [1108247065],
        "connect": True,
        "coverage": "行人道路網裏名稱為圓方的室內線段。漾日居第一座、第二座和第六座行人道接上部分地下線段。九龍站平台過路處和平台上的漾日居行人道仍然沒有接上。其餘線段也沒有接成一張商場路徑。",
    },
    {
        "id": "olympian-city",
        "nameZh": "奧海城",
        "nameEn": "Olympian City",
        "addressZh": "大角咀",
        "buildings": [1810023542, 1108246225, 1108246439, 1108246602, 1108246486],
        "connect": True,
        "coverage": "行人道路網裏名稱為奧海城一期、奧海城二期和奧海城三期的室內線段。天橋接上奧海城二期和奧海城三期。海庭道天橋接上部分平台線段。奧海城一期平台和旺角（柏景灣）平台過路處仍然沒有接到這些路徑。",
    },
    {
        "id": "whampoa",
        "nameZh": "黃埔",
        "nameEn": "Whampoa",
        "addressZh": "紅磡",
        "buildings": [1108242022, 1108247161],
        "coverage": "行人道路網裏名稱為黃埔天地和黃埔廣場的室內線段。黃埔站本身沒有被當成商場平面圖。地庫和1樓的線段沒有全部相連。",
    },
]


def get_json(url, headers=None):
    req = urllib.request.Request(url, headers=headers or UA)
    with urllib.request.urlopen(req, timeout=90) as resp:
        return json.loads(resp.read()), resp.headers.get("Content-Range")


def fetch_bbox_routes(bbox, location):
    headers = {**UA, "Accept-Profile": SCHEMA, "Prefer": "count=exact"}
    rows = []
    expected = None
    offset = 0
    select = "pedestrianrouteid,aliasnameen,aliasnametc,floorid,buildingid_1,featuretype,shape,enabled,location"
    while True:
        query = urllib.parse.urlencode(
            {
                "shape": f"ov.{bbox}",
                "location": f"eq.{location}",
                "order": "pedestrianrouteid.asc",
                "limit": "100",
                "offset": str(offset),
                "select": select,
            }
        )
        batch, content_range = get_json(f"{PED}?{query}", headers)
        if content_range and "/" in content_range and content_range.rsplit("/", 1)[1].isdigit():
            expected = int(content_range.rsplit("/", 1)[1])
        rows.extend(batch)
        if len(batch) < 100:
            break
        offset += 100
    unique = {row["pedestrianrouteid"]: row for row in rows}
    if expected is not None and len(unique) != expected:
        raise RuntimeError(f"bbox location={location} got {len(unique)} of {expected} segments")
    return [row for row in unique.values() if row.get("enabled", 1) == 1]


def route_ends(row):
    ends = []
    for line in row["shape"]["coordinates"]:
        if line:
            ends.append(line[0])
            ends.append(line[-1])
    return ends


def ends_meet(a, b):
    za = a[2] if len(a) > 2 else 0
    zb = b[2] if len(b) > 2 else 0
    return abs(za - zb) <= 1.6 and math.hypot(a[0] - b[0], a[1] - b[1]) <= JOIN_M


def indoor_component_ids(rows):
    parent = list(range(len(rows)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    ends = [(route_ends(row), i) for i, row in enumerate(rows)]
    for i, (left, _) in enumerate(ends):
        for j in range(i + 1, len(ends)):
            right = ends[j][0]
            if any(ends_meet(a, b) for a in left for b in right):
                parent[find(j)] = find(i)
    return [find(i) for i in range(len(rows))]


def connecting_routes(indoor_rows, building_ids):
    pts = [p for row in indoor_rows for line in row["shape"]["coordinates"] for p in line]
    minx = min(p[0] for p in pts) - 40
    maxx = max(p[0] for p in pts) + 40
    miny = min(p[1] for p in pts) - 40
    maxy = max(p[1] for p in pts) + 40
    bbox = f"POLYGON(({minx} {miny},{maxx} {miny},{maxx} {maxy},{minx} {maxy},{minx} {miny}))"
    nearby = fetch_bbox_routes(bbox, 1) + fetch_bbox_routes(bbox, 2)
    known = set(building_ids)
    indoor_ids = {row["pedestrianrouteid"] for row in indoor_rows}
    components = indoor_component_ids(indoor_rows)
    chosen = []
    aliases = set()
    for row in nearby:
        if row["pedestrianrouteid"] in indoor_ids:
            continue
        if row.get("location") == 2 and row.get("buildingid_1") in known:
            continue
        coords = [p for line in row["shape"]["coordinates"] for p in line]
        if len(coords) < 2:
            continue
        if min(math.hypot(p[0] - q[0], p[1] - q[1]) for p in coords for q in pts) > 12:
            continue
        hit = set()
        for end in route_ends(row):
            for i, indoor in enumerate(indoor_rows):
                if any(ends_meet(end, other) for other in route_ends(indoor)):
                    hit.add(components[i])
        if len(hit) >= 2:
            chosen.append(row)
            alias = (row.get("aliasnametc") or "").strip()
            if alias:
                aliases.add(alias)
    # Keep the rest of a named connecting path when it stays beside the mall paths.
    chosen_ids = {row["pedestrianrouteid"] for row in chosen}
    for row in nearby:
        if row["pedestrianrouteid"] in chosen_ids or row["pedestrianrouteid"] in indoor_ids:
            continue
        alias = (row.get("aliasnametc") or "").strip()
        if not alias or alias not in aliases:
            continue
        coords = [p for line in row["shape"]["coordinates"] for p in line]
        if len(coords) < 2:
            continue
        if max(min(math.hypot(p[0] - q[0], p[1] - q[1]) for q in pts) for p in coords) <= 40:
            chosen.append(row)
    return chosen


def fetch_building_routes(building_id):
    headers = {**UA, "Accept-Profile": SCHEMA, "Prefer": "count=exact"}
    rows = []
    expected = None
    offset = 0
    select = "pedestrianrouteid,aliasnameen,aliasnametc,floorid,buildingid_1,featuretype,shape,enabled,location"
    while True:
        query = urllib.parse.urlencode(
            {
                "buildingid_1": f"eq.{building_id}",
                "location": "eq.2",
                "order": "pedestrianrouteid.asc",
                "limit": "100",
                "offset": str(offset),
                "select": select,
            }
        )
        batch, content_range = get_json(f"{PED}?{query}", headers)
        if content_range and "/" in content_range and content_range.rsplit("/", 1)[1].isdigit():
            expected = int(content_range.rsplit("/", 1)[1])
        rows.extend(batch)
        if len(batch) < 100:
            break
        offset += 100
    unique = {row["pedestrianrouteid"]: row for row in rows}
    if expected is not None and len(unique) != expected:
        raise RuntimeError(f"building {building_id} got {len(unique)} of {expected} segments")
    return [row for row in unique.values() if row.get("enabled", 1) == 1]


def lookup_table(table, key, ids, select):
    if not ids:
        return {}
    headers = {**UA, "Accept-Profile": SCHEMA}
    out = {}
    ids = list(ids)
    for i in range(0, len(ids), 40):
        chunk = ids[i : i + 40]
        query = urllib.parse.urlencode({key: f"in.({','.join(str(v) for v in chunk)})", "select": select})
        rows, _ = get_json(f"https://pgrst.open-data.hk/{table}?{query}", headers)
        for row in rows:
            out[row[key]] = row
    return out


def floor_from_name(text):
    text = (text or "").strip()
    if text in FLOOR_ALIASES:
        return FLOOR_ALIASES[text]
    for name, floor in sorted(FLOOR_ALIASES.items(), key=lambda item: -len(item[0])):
        if name and name in text:
            return floor
    return None


def median(values):
    values = sorted(values)
    return values[len(values) // 2]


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


def osm_level(tags, floors_by_id):
    raw = (tags.get("level:ref") or tags.get("level") or "").strip().upper().replace(" ", "")
    if not raw or any(sep in raw for sep in (";", "-", ",")):
        return None
    wanted = None
    if raw in ("G", "GF", "G/F", "0"):
        wanted = "G"
    elif raw in ("UG", "U/G"):
        wanted = "UG"
    elif raw in ("LG1", "LG", "LG/F"):
        wanted = "LG1"
    elif raw == "LG2":
        wanted = "LG2"
    elif raw in ("B1", "-1"):
        wanted = "B1"
    elif raw in ("B2", "-2"):
        wanted = "B2"
    elif raw in ("B3", "-3"):
        wanted = "B3"
    elif raw in ("MTR",):
        wanted = "MTR"
    elif raw in ("P", "PODIUM"):
        wanted = "P"
    else:
        digits = raw.replace("/F", "").replace("F", "").replace("L", "")
        if digits.isdigit():
            wanted = str(int(digits))
    if wanted and wanted in floors_by_id:
        return wanted
    return None


def osm_shops(bbox, floors_by_id):
    req = urllib.request.Request(
        f"https://api.openstreetmap.org/api/0.6/map?bbox={bbox}",
        headers={"User-Agent": "indoor-nav-research/1.0"},
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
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
        floor_id = osm_level(tags, floors_by_id)
        if not floor_id:
            continue
        lon, lat = float(el.get("lon")), float(el.get("lat"))
        x, y = TO_HK.transform(lon, lat)
        shops.append(
            {
                "osmId": el.get("id"),
                "name": tags.get("name"),
                "nameZh": tags.get("name:zh") or "",
                "nameEn": tags.get("name:en") or tags.get("name"),
                "floorId": floor_id,
                "hk": (x, y),
            }
        )
    return shops


def build_mall(mall):
    rows = []
    for building_id in mall["buildings"]:
        rows.extend(fetch_building_routes(building_id))
    if not rows:
        return None, "行人道路網沒有這些建築物的室內線段。"
    connectors = connecting_routes(rows, mall["buildings"]) if mall.get("connect") else []
    connector_ids = {row["pedestrianrouteid"] for row in connectors}
    connector_names = sorted({(row.get("aliasnametc") or "").strip() for row in connectors if (row.get("aliasnametc") or "").strip()})
    rows.extend(connectors)

    floor_ids = {row["floorid"] for row in rows if row.get("floorid")}
    floors_meta = lookup_table("pedrouterelfloorpoly", "floorid", floor_ids, "floorid,buildingid,chinesename,englishname")

    raw_pts = []
    for row in rows:
        for line in row["shape"]["coordinates"]:
            for p in line:
                raw_pts.append((p[0], p[1]))
    if not raw_pts:
        return None, "室內線段沒有座標。"
    origin_x = sum(p[0] for p in raw_pts) / len(raw_pts)
    origin_y = sum(p[1] for p in raw_pts) / len(raw_pts)

    def local(x, y):
        return round(x - origin_x, 2), round(y - origin_y, 2)

    prepared = []
    heights = {}
    floor_defs = {}
    for row in rows:
        floor_meta = floors_meta.get(row.get("floorid")) or {}
        floor = floor_from_name(floor_meta.get("chinesename")) or floor_from_name(row.get("aliasnametc"))
        coords = []
        for line in row["shape"]["coordinates"]:
            for p in line:
                coords.append((p[0], p[1], p[2] if len(p) > 2 else 0))
        if len(coords) < 2:
            continue
        floor_id = floor[0] if floor else None
        if floor:
            floor_defs[floor[0]] = {"id": floor[0], "labelZh": floor[1], "labelEn": floor[2], "ordinal": floor[3]}
        item = {
            "id": row["pedestrianrouteid"],
            "kind": KIND.get(row.get("featuretype"), "walk"),
            "alias": (row.get("aliasnametc") or "").strip(),
            "aliasEn": (row.get("aliasnameen") or "").strip(),
            "floorId": floor_id,
            "coords": coords,
            "outdoor": row.get("location") == 1,
            "connector": row["pedestrianrouteid"] in connector_ids,
        }
        prepared.append(item)
        if floor_id:
            heights.setdefault(floor_id, []).append(sum(p[2] for p in coords) / len(coords))

    if not floor_defs:
        return None, "室內線段沒有可對上的樓層名稱，所以不能分層畫出路徑。"

    floor_z = {fid: median(vals) for fid, vals in heights.items() if vals}

    def nearest_floor(z):
        return min(floor_z, key=lambda fid: abs(floor_z[fid] - z))

    floors = sorted(floor_defs.values(), key=lambda floor: floor["ordinal"])
    floors_by_id = {floor["id"]: floor for floor in floors}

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
    places = []
    code_counts = {"L": 0, "E": 0, "S": 0, "R": 0}

    for item in prepared:
        local_pts = [local(x, y) + (z,) for x, y, z in item["coords"]]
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
            if floor_id not in floors_by_id:
                floor_id = nearest_floor(z)
            nid = node_id(floor_id, x, y)
            node = next(n for n in nodes if n["id"] == nid)
            if item.get("outdoor"):
                if not node.get("unitId"):
                    node["outdoor"] = True
            else:
                node["outdoor"] = False
            if prev and prev != nid:
                a = next(n for n in nodes if n["id"] == prev)
                b = next(n for n in nodes if n["id"] == nid)
                meters = round(math.hypot(a["x"] - b["x"], a["y"] - b["y"]), 2)
                kind = "walk" if a["floorId"] == b["floorId"] else item["kind"]
                edge = {"from": prev, "to": nid, "kind": kind, "meters": max(meters, 0.4)}
                if kind != "walk":
                    edge["routeId"] = item["id"]
                edges.append(edge)
            prev = nid
            if floor_id not in floors_touched:
                floors_touched.append(floor_id)

        by_floor = {}
        for i, (x, y, z) in enumerate(local_pts):
            floor_id = item["floorId"] or nearest_floor(z)
            if item["kind"] != "walk" and abs(local_pts[0][2] - local_pts[-1][2]) >= 1.5:
                floor_id = nearest_floor(z)
            if floor_id not in floors_by_id:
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
        if item["kind"] == "walk" and alias and alias not in GENERIC_PATH_ALIAS:
            for fid in floors_touched:
                unit_ids = [f"u-{item['id']}-{fid}"]
                landing = next((n for n in nodes if n["floorId"] == fid and n["unitId"] in unit_ids), None)
                if not landing:
                    continue
                floor_label = floors_by_id[fid]["labelZh"]
                label = alias if floor_label in alias or alias.endswith("樓") else f"{floor_label} {alias}"
                places.append(
                    {
                        "id": f"path-{item['id']}-{fid}",
                        "kind": "landmark",
                        "label": label,
                        "floorId": fid,
                        "nodeId": landing["id"],
                        "unitId": landing.get("unitId"),
                        "connectorCode": None,
                        "x": landing["x"],
                        "y": landing["y"],
                        "aliases": [a for a in [alias, item["aliasEn"], label] if a],
                        "source": "landsd-pedestrian",
                        "note": "名稱來自地政總署行人道路網的路徑別名，不是現場指示牌，也沒有即時狀態。",
                    }
                )

        if item["kind"] != "walk" and floors_touched:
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
                floor_label = floors_by_id[fid]["labelZh"]
                label = f"{floor_label} {name} {code}"
                places.append(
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
    seen = set()
    for place in places:
        key = (place["kind"], place["floorId"], place["label"])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(place)
    connector_by_route = {connector.pop("routeId"): connector["id"] for connector in connectors if connector.get("routeId")}
    for edge in edges:
        route_id = edge.pop("routeId", None)
        if route_id and route_id in connector_by_route:
            edge["connectorId"] = connector_by_route[route_id]
    places = deduped

    lons, lats = [], []
    for x, y in raw_pts:
        lon, lat = TO_WGS.transform(x, y)
        lons.append(lon)
        lats.append(lat)
    bbox = f"{min(lons)-0.0015},{min(lats)-0.0015},{max(lons)+0.0015},{max(lats)+0.0015}"
    shop_notes = []
    skipped_far = 0
    snapped = []
    for shop in osm_shops(bbox, floors_by_id):
        floor_nodes = [n for n in nodes if n["floorId"] == shop["floorId"]]
        if not floor_nodes:
            continue
        sx, sy = local(*shop["hk"])
        best = min(floor_nodes, key=lambda n: math.hypot(n["x"] - sx, n["y"] - sy))
        gap = math.hypot(best["x"] - sx, best["y"] - sy)
        if gap > SNAP_M:
            skipped_far += 1
            continue
        snapped.append((shop, best, gap, sx, sy))
    name_counts = {}
    for shop, _best, _gap, _sx, _sy in snapped:
        key = (shop["floorId"], shop["name"])
        name_counts[key] = name_counts.get(key, 0) + 1
    for shop, best, gap, sx, sy in snapped:
        floor_label = floors_by_id[shop["floorId"]]["labelZh"]
        label = f"{floor_label} {shop['name']}"
        if name_counts[(shop["floorId"], shop["name"])] > 1:
            label = f"{label} · OSM {shop['osmId']}"
        aliases = [shop["name"], shop["nameEn"], shop["nameZh"], label]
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
                "note": f"位置來自 OpenStreetMap 節點 {shop['osmId']}，並接到 {gap:.1f} 米內最近的地政總署行人路徑。這不是現場即時商戶狀態。",
            }
        )
        shop_notes.append(label)

    outlines = []
    all_pts = []
    for floor in floors:
        pts = [(n["x"], n["y"]) for n in nodes if n["floorId"] == floor["id"]]
        all_pts.extend(pts)
        hull = convex_hull(pts)
        if len(hull) >= 3:
            outlines.append({"floorId": floor["id"], "z": floor_z.get(floor["id"]), "rings": [{"exterior": [list(p) for p in hull], "holes": []}]})
    if not all_pts:
        return None, "沒有可畫的路徑點。"

    xs = [p[0] for p in all_pts]
    ys = [p[1] for p in all_pts]
    lon0, lat0 = TO_WGS.transform(origin_x, origin_y)
    floor_names = "、".join(floor["labelZh"] for floor in floors)
    if mall.get("connect") and not connector_names:
        mall = {**mall, "coverage": mall["coverage"] + "附近沒有來源步行路徑把斷開的室內線段接上。"}
    venue = {
        "venue": {
            "id": mall["id"],
            "nameZh": mall["nameZh"],
            "nameEn": mall["nameEn"],
            "addressZh": mall["addressZh"],
            "source": "地政總署三維行人道路網的室內線段，以及 OpenStreetMap 上有樓層標記的商戶點",
            "sourceUrl": "https://data.gov.hk/tc-data/dataset/hk-landsd-openmap-3d-pedestrian-network",
            "retrieved": "2026-12-26",
            "attribution": "路徑來自地政總署三維行人道路網。商戶點來自 OpenStreetMap。",
            "graphNote": f"圖上畫的是公開行人路徑，不是商舖單位輪廓，也不是官方平面圖描出來的舖位。{mall['coverage']} 路徑樓層：{floor_names}。沒有即時狀態。",
        },
        "geo": {
            "lon0": lon0,
            "lat0": lat0,
            "metersPerDegLon": 111320 * math.cos(math.radians(lat0)),
            "metersPerDegLat": 110540,
            "snapRadiusM": 18,
        },
        "bounds": {"minX": min(xs) - 12, "minY": min(ys) - 12, "maxX": max(xs) + 12, "maxY": max(ys) + 12},
        "floors": floors,
        "outlines": outlines,
        "units": units,
        "nodes": nodes,
        "edges": edges,
        "connectors": connectors,
        "places": places,
    }
    return venue, f"shops={len(shop_notes)} far={skipped_far} {', '.join(shop_notes[:12])}"


def main():
    summary = []
    for mall in MALLS:
        venue, note = build_mall(mall)
        if not venue:
            print("MISSING", mall["nameZh"], note)
            summary.append((mall["nameZh"], None, note))
            continue
        out = OUT_DIR / f"{mall['id']}.json"
        out.write_text(json.dumps(venue, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(
            "WROTE",
            mall["nameZh"],
            f"floors={','.join(f['labelZh'] for f in venue['floors'])}",
            f"nodes={len(venue['nodes'])}",
            f"edges={len(venue['edges'])}",
            f"places={len(venue['places'])}",
            note,
        )
        summary.append((mall["nameZh"], out.name, note))
    print("done", summary)
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from add_new_town_plaza_osm import main as add_phase1

    add_phase1()


if __name__ == "__main__":
    main()
