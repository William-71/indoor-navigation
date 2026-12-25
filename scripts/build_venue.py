#!/usr/bin/env python3
"""Build a walkable indoor graph for Amoy Plaza from Lands Department 3D Indoor Map.

The public dataset has floors, units, openings and amenities, but venue_network is
false: it does not ship a routing network. This script derives one from unit
adjacency and vertically aligned lifts, escalators, stairs and ramps.

Shop tenant names, numbered parking bays, classrooms and a teacher directory are
not in the source data. Demo-only overlays are added afterwards and labeled.
"""

from __future__ import annotations

import json
import math
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

from shapely.geometry import LineString, MultiPolygon, Point, Polygon, shape
from shapely.ops import transform, unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "public" / "data" / "amoy-plaza.json"

VENUE_ID = "78eda5e0-ac41-48c5-bd62-22d74e42c189"
FEATURES = ("level_polygon", "unit_polygon", "opening_line", "amenity_point", "occupant_point")
API = (
    "https://mapapi.hkmapservice.gov.hk/ogc/wfs/indoor/{feature}"
    "?service=WFS&version=1.1.0&request=GetFeature&outputFormat=application/json"
    "&cql_filter={filt}"
)

LON0 = 114.2160
LAT0 = 22.3240
M_LAT = 111320.0
M_LON = 111320.0 * math.cos(math.radians(LAT0))

WALK_CATS = {
    "walkway",
    "lobby",
    "elevator",
    "stairs",
    "escalator",
    "ramp",
    "parking",
    "road",
    "steps",
}
DEST_CATS = {
    "room",
    "theater",
    "foodservice",
    "office",
    "parking",
    "restroom.female",
    "restroom.male",
    "restroom.wheelchair",
    "restroom.unisex",
    "mothersroom",
}
BLOCK_CATS = {"nonpublic", "opentobelow", "vegetation", "unspecified", "platform"}
VERT_CATS = {"elevator", "escalator", "stairs", "ramp"}

FLOOR_META = {
    "G/F": {"id": "G", "labelZh": "地下", "labelEn": "G/F", "ordinal": 0},
    "1/F": {"id": "1", "labelZh": "1樓", "labelEn": "1/F", "ordinal": 1},
    "2/F": {"id": "2", "labelZh": "2樓", "labelEn": "2/F", "ordinal": 2},
    "3/F": {"id": "3", "labelZh": "3樓", "labelEn": "3/F", "ordinal": 3},
    "4/F": {"id": "4", "labelZh": "4樓", "labelEn": "4/F", "ordinal": 4},
}

MATCH_DIST = {"elevator": 3.5, "escalator": 8.0, "stairs": 6.0, "ramp": 8.0}
CORRIDOR_STEP = 9.0
LARGE_SPAN = 28.0
KIND = {"elevator": "lift", "escalator": "escalator", "stairs": "stairs", "ramp": "ramp"}


def fetch_raw() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    filt = urllib.parse.quote(f"venue_id='{VENUE_ID}'", safe="")
    for feature in FEATURES:
        dest = RAW / f"{feature}.json"
        if dest.exists() and dest.stat().st_size > 1000:
            continue
        url = API.format(feature=feature, filt=filt)
        print("fetch", feature)
        with urllib.request.urlopen(url, timeout=90) as resp:
            dest.write_bytes(resp.read())


def to_local(geom):
    def _proj(x, y, z=None):
        return ((x - LON0) * M_LON, (y - LAT0) * M_LAT)

    return transform(_proj, geom)


def as_polygonal(geom):
    if geom.is_empty:
        return None
    if not geom.is_valid:
        geom = make_valid(geom)
    if geom.geom_type == "Polygon":
        return geom
    if geom.geom_type == "MultiPolygon":
        return geom
    if geom.geom_type == "GeometryCollection":
        polys = [g for g in geom.geoms if g.geom_type in ("Polygon", "MultiPolygon")]
        if not polys:
            return None
        return unary_union(polys)
    return None


def ring_coords(coords, tol=0.15):
    pts = []
    for x, y in coords:
        pts.append([round(x, 2), round(y, 2)])
    if len(pts) >= 2 and pts[0] == pts[-1]:
        pts = pts[:-1]
    # drop consecutive duplicates after rounding
    cleaned = []
    for p in pts:
        if not cleaned or cleaned[-1] != p:
            cleaned.append(p)
    if len(cleaned) < 3:
        return None
    return cleaned


def polygon_rings(geom, tol=0.35):
    geom = geom.simplify(tol, preserve_topology=True)
    geom = as_polygonal(geom)
    if geom is None or geom.is_empty:
        return []
    polys = list(geom.geoms) if geom.geom_type == "MultiPolygon" else [geom]
    rings = []
    for poly in polys:
        if poly.is_empty or poly.area < 0.4:
            continue
        exterior = ring_coords(poly.exterior.coords)
        if not exterior:
            continue
        holes = []
        for hole in poly.interiors:
            h = ring_coords(hole.coords)
            if h:
                holes.append(h)
        rings.append({"exterior": exterior, "holes": holes})
    return rings


def point_in_or_near(geom, pt, dist=1.6):
    return geom.distance(pt) <= dist


class UnionFind:
    def __init__(self):
        self.parent = {}

    def add(self, x):
        self.parent.setdefault(x, x)

    def find(self, x):
        self.add(x)
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra


def load_features(name):
    return json.loads((RAW / f"{name}.json").read_text())["features"]


def main() -> None:
    fetch_raw()
    raw_units = load_features("unit_polygon")
    raw_openings = load_features("opening_line")
    raw_levels = load_features("level_polygon")

    units = []
    for feat in raw_units:
        props = feat["properties"]
        floor = FLOOR_META.get(props.get("level_name_en") or "")
        if not floor:
            continue
        geom = as_polygonal(to_local(shape(feat["geometry"])))
        if geom is None or geom.is_empty:
            continue
        cat = props.get("unit_category") or "unspecified"
        units.append(
            {
                "id": props["unit_id"],
                "levelId": props["level_id"],
                "floorId": floor["id"],
                "floorName": props["level_name_en"],
                "z": props.get("level_z_value"),
                "ordinal": props.get("level_ordinal"),
                "building": props.get("building_name_zh") or props.get("building_name_en"),
                "category": cat,
                "nameZh": props.get("unit_name_zh"),
                "nameEn": props.get("unit_name_en"),
                "unitNumber": props.get("unit_unitnumbername"),
                "restricted": props.get("level_restriction") == "restricted"
                or props.get("unit_restriction") == "restricted",
                "geom": geom,
            }
        )

    by_level = defaultdict(list)
    for i, unit in enumerate(units):
        by_level[unit["levelId"]].append(i)

    # Horizontal adjacency on each mapped level, plus openings.
    neighbors = defaultdict(set)

    def link(i, j):
        if i == j:
            return
        neighbors[i].add(j)
        neighbors[j].add(i)

    def navigable(unit):
        if unit["restricted"]:
            return False
        return unit["category"] in WALK_CATS or unit["category"] in DEST_CATS

    for level_id, idxs in by_level.items():
        geoms = [units[i]["geom"] for i in idxs]
        tree = STRtree(geoms)
        for local_i, i in enumerate(idxs):
            if not navigable(units[i]):
                continue
            hits = tree.query(units[i]["geom"].buffer(1.3))
            for local_j in hits:
                j = idxs[int(local_j)]
                if j <= i or not navigable(units[j]):
                    continue
                if units[i]["geom"].distance(units[j]["geom"]) <= 0.75:
                    link(i, j)

    # Openings confirm door connections that a strict gap might miss.
    units_by_level_tree = {}
    for level_id, idxs in by_level.items():
        units_by_level_tree[level_id] = (idxs, STRtree([units[i]["geom"] for i in idxs]))

    for feat in raw_openings:
        props = feat["properties"]
        if props.get("opening_category") not in ("pedestrian", "pedestrian.principal"):
            continue
        level_id = props.get("level_id")
        if level_id not in units_by_level_tree:
            continue
        line = to_local(shape(feat["geometry"]))
        mid = line.interpolate(0.5, normalized=True)
        idxs, tree = units_by_level_tree[level_id]
        hits = [idxs[int(h)] for h in tree.query(mid.buffer(1.8))]
        touched = [i for i in hits if navigable(units[i]) and point_in_or_near(units[i]["geom"], mid, 1.4)]
        for a in range(len(touched)):
            for b in range(a + 1, len(touched)):
                link(touched[a], touched[b])

    # Same floor name, different mapped plates: join walkable units that touch.
    by_floor = defaultdict(list)
    for i, unit in enumerate(units):
        by_floor[unit["floorId"]].append(i)
    for floor_id, idxs in by_floor.items():
        geoms = [units[i]["geom"] for i in idxs]
        tree = STRtree(geoms)
        for local_i, i in enumerate(idxs):
            if not navigable(units[i]):
                continue
            hits = tree.query(units[i]["geom"].buffer(1.0))
            for local_j in hits:
                j = idxs[int(local_j)]
                if j <= i or units[i]["levelId"] == units[j]["levelId"]:
                    continue
                if not navigable(units[j]):
                    continue
                if units[i]["geom"].distance(units[j]["geom"]) <= 0.8:
                    link(i, j)

    # Vertical matches.
    vert_idxs = [i for i, u in enumerate(units) if u["category"] in VERT_CATS and navigable(u)]
    uf = UnionFind()
    vertical_pairs = []  # (i, j, kind)

    levels = {}
    for u in units:
        levels[u["levelId"]] = {
            "z": u["z"],
            "ordinal": u["ordinal"],
            "floorId": u["floorId"],
        }
    level_ids = list(levels)

    for cat in VERT_CATS:
        members = [i for i in vert_idxs if units[i]["category"] == cat]
        for a_i, la in enumerate(level_ids):
            for lb in level_ids[a_i + 1 :]:
                za, zb = levels[la]["z"], levels[lb]["z"]
                oa, ob = levels[la]["ordinal"], levels[lb]["ordinal"]
                dz = abs(za - zb)
                if dz < 1.2 or dz > 6.5:
                    continue
                if abs(oa - ob) > 1:
                    continue
                low, high = (la, lb) if za < zb else (lb, la)
                A = [i for i in members if units[i]["levelId"] == low]
                B = [i for i in members if units[i]["levelId"] == high]
                if not A or not B:
                    continue
                cands = []
                maxd = MATCH_DIST[cat]
                for i in A:
                    if units[i]["floorId"] == "":
                        continue
                    ci = units[i]["geom"].centroid
                    for j in B:
                        # Same floor can be split across mapped plates. Those are not a floor change.
                        if units[i]["floorId"] == units[j]["floorId"]:
                            continue
                        cj = units[j]["geom"].centroid
                        centroid_d = math.hypot(ci.x - cj.x, ci.y - cj.y)
                        poly_d = units[i]["geom"].distance(units[j]["geom"])
                        # Long escalators can touch in plan while their centroids sit farther apart
                        # than MATCH_DIST. Prefer a real plan overlap, then a close centroid.
                        if poly_d <= 1.25 or centroid_d <= maxd:
                            cands.append((poly_d, centroid_d, i, j))
                cands.sort()
                used_a, used_b = set(), set()
                for poly_d, centroid_d, i, j in cands:
                    if i in used_a or j in used_b:
                        continue
                    used_a.add(i)
                    used_b.add(j)
                    vertical_pairs.append((i, j, KIND[cat], centroid_d if poly_d > 1.25 else poly_d))
                    uf.union(units[i]["id"], units[j]["id"])

    # Nodes: one representative point per navigable unit.
    nodes = []
    node_of_unit = {}
    for i, unit in enumerate(units):
        if not navigable(unit):
            continue
        pt = unit["geom"].representative_point()
        node_id = f"n-{unit['id']}"
        node_of_unit[i] = node_id
        label = unit_label(unit)
        nodes.append(
            {
                "id": node_id,
                "unitId": unit["id"],
                "floorId": unit["floorId"],
                "levelId": unit["levelId"],
                "z": unit["z"],
                "x": round(pt.x, 2),
                "y": round(pt.y, 2),
                "category": unit["category"],
                "label": label,
            }
        )

    edges = []
    seen_edges = set()

    def add_edge(a, b, kind, meters, connector_id=None):
        key = tuple(sorted((a, b)) + [kind])
        if key in seen_edges:
            return
        seen_edges.add(key)
        edge = {
            "from": a,
            "to": b,
            "kind": kind,
            "meters": round(max(meters, 0.5), 2),
        }
        if connector_id:
            edge["connectorId"] = connector_id
        edges.append(edge)

    samples = densify_large_units(units, nodes, node_of_unit)
    nodes_by_id = {node["id"]: node for node in nodes}

    def connect_units(i, j):
        best = None
        for a in samples[i]:
            na = nodes_by_id[a]
            for b in samples[j]:
                nb = nodes_by_id[b]
                dist = math.hypot(na["x"] - nb["x"], na["y"] - nb["y"])
                if best is None or dist < best[0]:
                    best = (dist, a, b)
        if not best:
            return
        kind = "walk"
        if units[i]["category"] == "road" or units[j]["category"] == "road":
            kind = "driveway"
        add_edge(best[1], best[2], kind, best[0])

    for i, nbrs in neighbors.items():
        if i not in node_of_unit:
            continue
        for j in nbrs:
            if j not in node_of_unit or j < i:
                continue
            connect_units(i, j)

    for i, ids in samples.items():
        if len(ids) < 2:
            continue
        geom = units[i]["geom"].buffer(0.45)
        kind = "driveway" if units[i]["category"] == "road" else "walk"
        for a_i, a in enumerate(ids):
            na = nodes_by_id[a]
            for b in ids[a_i + 1 :]:
                nb = nodes_by_id[b]
                dist = math.hypot(na["x"] - nb["x"], na["y"] - nb["y"])
                if dist > CORRIDOR_STEP * 1.55:
                    continue
                line = LineString([(na["x"], na["y"]), (nb["x"], nb["y"])])
                if geom.covers(line):
                    add_edge(a, b, kind, dist)

    # Connector ids from vertical chains.
    chains = defaultdict(list)
    for i in vert_idxs:
        chains[uf.find(units[i]["id"])].append(i)

    connectors = []
    connector_of_unit = {}
    counters = Counterish()
    for root, members in chains.items():
        cats = {units[i]["category"] for i in members}
        if len(cats) != 1:
            # keep the majority category
            cat = max(cats, key=lambda c: sum(1 for i in members if units[i]["category"] == c))
        else:
            cat = next(iter(cats))
        kind = KIND[cat]
        floors = sorted({units[i]["floorId"] for i in members}, key=lambda f: FLOOR_META_BY_ID[f]["ordinal"])
        if len(floors) < 2 and kind != "ramp":
            # isolated vertical unit: still name it, but it cannot change floor
            pass
        cx = sum(units[i]["geom"].centroid.x for i in members) / len(members)
        cy = sum(units[i]["geom"].centroid.y for i in members) / len(members)
        prefix = {"lift": "L", "escalator": "E", "stairs": "S", "ramp": "R"}[kind]
        counters[kind] += 1
        cid = f"{kind}-{counters[kind]}"
        name = {
            "lift": f"升降機 {prefix}{counters[kind]}",
            "escalator": f"扶手電梯 {prefix}{counters[kind]}",
            "stairs": f"樓梯 {prefix}{counters[kind]}",
            "ramp": f"斜道 {prefix}{counters[kind]}",
        }[kind]
        connectors.append(
            {
                "id": cid,
                "kind": kind,
                "nameZh": name,
                "floors": floors,
                "x": round(cx, 2),
                "y": round(cy, 2),
                "unitIds": [units[i]["id"] for i in members],
            }
        )
        for i in members:
            connector_of_unit[i] = cid

    for i, j, kind, dist in vertical_pairs:
        if i not in node_of_unit or j not in node_of_unit:
            continue
        cid = connector_of_unit.get(i) or connector_of_unit.get(j)
        dz = abs((units[i]["z"] or 0) - (units[j]["z"] or 0))
        add_edge(node_of_unit[i], node_of_unit[j], kind, max(dz, 3.0), cid)

    # Display units (simplified). Keep blocked units as context, marked not walkable.
    display_units = []
    for unit in units:
        rings = polygon_rings(unit["geom"])
        if not rings:
            continue
        display_units.append(
            {
                "id": unit["id"],
                "floorId": unit["floorId"],
                "levelId": unit["levelId"],
                "z": unit["z"],
                "category": unit["category"],
                "nameZh": unit["nameZh"],
                "nameEn": unit["nameEn"],
                "unitNumber": unit["unitNumber"],
                "walkable": navigable(unit),
                "rings": rings,
            }
        )

    places = build_places(units, node_of_unit, display_units)
    attach_parking_bay_nodes(places, nodes, edges, units)

    # Level outlines for floor plate context.
    outlines = []
    for feat in raw_levels:
        props = feat["properties"]
        floor = FLOOR_META.get(props.get("level_name_en") or "")
        if not floor:
            continue
        geom = as_polygonal(to_local(shape(feat["geometry"])))
        if geom is None:
            continue
        outlines.append(
            {
                "levelId": props["level_id"],
                "floorId": floor["id"],
                "z": props.get("level_z_value"),
                "rings": polygon_rings(geom, tol=0.6),
            }
        )

    xs, ys = [], []
    for unit in display_units:
        for ring in unit["rings"]:
            for x, y in ring["exterior"]:
                xs.append(x)
                ys.append(y)

    venue = {
        "venue": {
            "id": VENUE_ID,
            "nameZh": "淘大商場",
            "nameEn": "Amoy Plaza",
            "addressZh": "九龍牛頭角道77號",
            "source": "地政總署三維室內地圖 / Lands Department 3D Indoor Map",
            "sourceUrl": "https://data.gov.hk/tc-data/dataset/hk-landsd-openmap-3d-indoor-map",
            "retrieved": "2026-12-25",
            "attribution": "室內地圖資料來自香港特別行政區政府地政總署，經 DATA.GOV.HK 提供。圖資按「現況」使用，不作準確或完整保證。",
            "graphNote": "地政總署資料的 venue_network 為 false，沒有附帶室內路徑網。本圖的可走路線由單位相鄰關係，以及上下對齊的升降機、扶手電梯、樓梯和斜道推算，並非官方導航網絡。",
        },
        "geo": {
            "lon0": LON0,
            "lat0": LAT0,
            "metersPerDegLon": round(M_LON, 3),
            "metersPerDegLat": M_LAT,
            "snapRadiusM": 180,
        },
        "bounds": {
            "minX": round(min(xs), 2),
            "minY": round(min(ys), 2),
            "maxX": round(max(xs), 2),
            "maxY": round(max(ys), 2),
        },
        "floors": [
            {"id": meta["id"], "labelZh": meta["labelZh"], "labelEn": meta["labelEn"], "ordinal": meta["ordinal"]}
            for meta in sorted(FLOOR_META.values(), key=lambda m: m["ordinal"])
        ],
        "outlines": outlines,
        "units": display_units,
        "nodes": nodes,
        "edges": edges,
        "connectors": connectors,
        "places": places,
    }
    venue["places"].extend(connector_places(venue))
    venue["places"].sort(key=lambda p: (p["floorId"], p["kind"], p["label"]))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(venue, ensure_ascii=False, separators=(",", ":")))
    print(
        f"wrote {OUT} units={len(display_units)} nodes={len(nodes)} edges={len(edges)} "
        f"connectors={len(connectors)} places={len(places)} bytes={OUT.stat().st_size}"
    )
    summarize(venue)


FLOOR_META_BY_ID = {m["id"]: m for m in FLOOR_META.values()}


class Counterish(dict):
    def __missing__(self, key):
        return 0


def unit_label(unit):
    floor = FLOOR_META_BY_ID[unit["floorId"]]["labelZh"]
    if unit["unitNumber"]:
        return f"{floor} {unit['unitNumber']}號舖"
    if unit["category"] == "theater":
        return f"{floor} 電影院"
    if unit["category"] == "office":
        return f"{floor} 辦公室"
    if unit["category"] == "foodservice":
        return f"{floor} 餐廳"
    if unit["category"] == "parking":
        return f"{floor} 停車場"
    if unit["category"] == "elevator":
        return f"{floor} 升降機"
    if unit["category"] == "escalator":
        return f"{floor} 扶手電梯"
    if unit["category"] == "stairs":
        return f"{floor} 樓梯"
    if unit["nameZh"]:
        return f"{floor} {unit['nameZh']}"
    if unit["nameEn"]:
        return f"{floor} {unit['nameEn']}"
    return f"{floor} 通道"


def build_places(units, node_of_unit, display_units):
    places = []
    office_seq = {}
    parking_seq = {}

    def add_place(**kwargs):
        places.append(kwargs)

    for i, unit in enumerate(units):
        if i not in node_of_unit:
            continue
        floor = FLOOR_META_BY_ID[unit["floorId"]]
        node_id = node_of_unit[i]
        if unit["unitNumber"] and unit["category"] == "room":
            label = f"{floor['labelZh']} {unit['unitNumber']}號舖"
            aliases = [
                unit["unitNumber"],
                f"{unit['unitNumber']}號舖",
                f"{unit['unitNumber']}舖",
                f"舖位{unit['unitNumber']}",
                f"shop {unit['unitNumber']}",
                f"{floor['labelEn']} {unit['unitNumber']}",
                f"{floor['labelZh']}{unit['unitNumber']}",
                label,
            ]
            add_place(
                id=f"shop-{unit['id']}",
                kind="shop",
                label=label,
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                unitNumber=unit["unitNumber"],
                aliases=aliases,
                source="landsd",
                note="地政總署單位編號。公開資料沒有商戶名稱。",
            )
        elif unit["category"] == "theater":
            add_place(
                id=f"cinema-{unit['id']}",
                kind="shop",
                label=f"{floor['labelZh']} 電影院",
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                aliases=["電影院", "戲院", "cinema", f"{floor['labelZh']}電影院", f"{floor['labelEn']} cinema"],
                source="landsd",
                note="地政總署標示的電影院範圍。",
            )
        elif unit["category"] == "office":
            office_seq[unit["floorId"]] = office_seq.get(unit["floorId"], 0) + 1
            tag = chr(ord("A") + office_seq[unit["floorId"]] - 1)
            label = f"{floor['labelZh']} 辦公室 {tag}"
            add_place(
                id=f"office-{unit['id']}",
                kind="office",
                label=label,
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                aliases=[
                    "辦公室",
                    "office",
                    f"辦公室{tag}",
                    f"{floor['labelZh']}辦公室",
                    f"{floor['labelZh']}辦公室{tag}",
                    f"{floor['labelEn']} office",
                    label,
                ],
                source="landsd",
                note="地政總署標示為辦公室的單位，沒有機構或教師名稱。字母只為在圖上區分兩個單位。",
            )
        elif str(unit["category"]).startswith("restroom.") or unit["category"] == "mothersroom":
            kind_alias = {
                "restroom.male": ["男廁", "男洗手間", "洗手間", "toilet", "lavatory"],
                "restroom.female": ["女廁", "女洗手間", "洗手間", "toilet", "lavatory"],
                "restroom.unisex": ["洗手間", "toilet", "lavatory"],
                "restroom.wheelchair": ["暢通易達洗手間", "傷殘洗手間", "洗手間", "toilet"],
                "mothersroom": ["育嬰室", "哺乳室", "nursing room"],
            }[unit["category"]]
            label = f"{floor['labelZh']} {unit['nameZh'] or unit['nameEn'] or '洗手間'}"
            add_place(
                id=f"amenity-{unit['id']}",
                kind="amenity",
                label=label,
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                aliases=[*kind_alias, label, unit["nameZh"] or "", unit["nameEn"] or ""],
                source="landsd",
                note="地政總署標示的洗手間或育嬰室。同一層可能有多於一間。",
            )
        elif unit["category"] == "foodservice":
            add_place(
                id=f"food-{unit['id']}",
                kind="shop",
                label=f"{floor['labelZh']} 餐廳",
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                aliases=["餐廳", "restaurant", f"{floor['labelZh']}餐廳"],
                source="landsd",
                note="地政總署標示的餐廳，沒有商戶名稱。",
            )
        elif (unit["nameEn"] or "").upper().startswith("LOADING") or (unit["nameZh"] or "") == "上落客貨處":
            add_place(
                id="pickup-loading",
                kind="pickup",
                label="地下 上落客貨處（示範上車點）",
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                x=round(unit["geom"].representative_point().x, 2),
                y=round(unit["geom"].representative_point().y, 2),
                aliases=[
                    "上車點",
                    "網約車上車點",
                    "打車點",
                    "的士站",
                    "上落客貨處",
                    "pickup",
                    "pick-up",
                ],
                source="demo-overlay",
                note="位置對應地政總署圖上的上落客貨處。把它當作網約車上車點是示範用途，不是營運資料。",
            )
        elif unit["category"] == "parking" and unit["geom"].area > 200:
            parking_seq[unit["floorId"]] = parking_seq.get(unit["floorId"], 0) + 1
            n = parking_seq[unit["floorId"]]
            label = f"{floor['labelZh']} 停車場 {n}"
            add_place(
                id=f"parking-{unit['id']}",
                kind="parking-area",
                label=label,
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                aliases=["停車場", "car park", "parking", f"{floor['labelZh']}停車場", label],
                source="landsd",
                note="地政總署停車場範圍。公開資料沒有逐個車位編號。",
            )

    # Demo parking bays: numbered points inside mapped car-park polygons.
    # These bay numbers are not Lands Department data.
    bay_n = 0
    for unit in units:
        if unit["category"] != "parking" or unit["geom"].area < 800:
            continue
        floor = FLOOR_META_BY_ID[unit["floorId"]]
        # sample a few interior points along the polygon
        minx, miny, maxx, maxy = unit["geom"].bounds
        candidates = []
        steps = 6
        for ix in range(steps):
            for iy in range(steps):
                x = minx + (ix + 0.5) * (maxx - minx) / steps
                y = miny + (iy + 0.5) * (maxy - miny) / steps
                from shapely.geometry import Point

                pt = Point(x, y)
                if unit["geom"].contains(pt):
                    candidates.append(pt)
        # pick up to 4 well spaced points
        chosen = []
        for pt in candidates:
            if all(pt.distance(other) > 12 for other in chosen):
                chosen.append(pt)
            if len(chosen) >= 4:
                break
        # nearest walkable node on same floor, preferably this parking unit or a neighbor
        floor_nodes = [
            (i, units[i])
            for i in node_of_unit
            if units[i]["floorId"] == unit["floorId"]
        ]
        for pt in chosen:
            bay_n += 1
            bay_id = f"P{floor['ordinal']}{bay_n:02d}"
            # snap to nearest navigable unit centroid, prefer the parking unit itself
            best = None
            best_d = 1e9
            for i, other in floor_nodes:
                d = other["geom"].distance(pt)
                if other["id"] == unit["id"]:
                    d -= 0.01
                if d < best_d:
                    best_d = d
                    best = i
            if best is None:
                continue
            add_place(
                id=f"bay-{bay_id}",
                kind="parking-bay",
                label=f"{floor['labelZh']} 示範車位 {bay_id}",
                floorId=unit["floorId"],
                nodeId=node_of_unit[best],
                unitId=unit["id"],
                x=round(pt.x, 2),
                y=round(pt.y, 2),
                bay=bay_id,
                aliases=[
                    bay_id,
                    f"車位{bay_id}",
                    f"車位 {bay_id}",
                    f"parking {bay_id}",
                    bay_id.lower(),
                    "示範車位",
                    f"{floor['labelZh']}示範車位",
                    f"{floor['labelZh']} 示範車位",
                ],
                source="demo-overlay",
                note="示範車位編號，畫在地政總署停車場範圍內。公開室內地圖沒有真實車位編號。",
            )

    add_demo_classrooms(places, units, node_of_unit)

    # Same LandsD name can appear more than once on a floor. Number those labels so a choice is distinct.
    amenity_counts = {}
    for place in places:
        if place["kind"] != "amenity":
            continue
        amenity_counts[place["label"]] = amenity_counts.get(place["label"], 0) + 1
    amenity_seen = {}
    for place in places:
        if place["kind"] != "amenity" or amenity_counts.get(place["label"], 0) < 2:
            continue
        amenity_seen[place["label"]] = amenity_seen.get(place["label"], 0) + 1
        place["label"] = f"{place['label']} {amenity_seen[place['label']]}"
        place["aliases"] = list(dict.fromkeys([*(place.get("aliases") or []), place["label"]]))

    # Stable sort for the UI directory.
    places.sort(key=lambda p: (p["floorId"], p["kind"], p["label"]))
    return places


def attach_parking_bay_nodes(places, nodes, edges, units):
    """Give each demo bay its own graph node, linked to nearby points in the same car park."""
    nodes_by_id = {node["id"]: node for node in nodes}
    nodes_by_unit = defaultdict(list)
    for node in nodes:
        nodes_by_unit[node["unitId"]].append(node)
    unit_by_id = {unit["id"]: unit for unit in units}
    walk_parts = defaultdict(list)
    for unit in units:
        if not unit["restricted"] and (unit["category"] in WALK_CATS or unit["category"] in DEST_CATS):
            walk_parts[unit["floorId"]].append(unit["geom"])
    walk_union = {floor_id: unary_union(geoms) for floor_id, geoms in walk_parts.items()}
    nodes_by_floor = defaultdict(list)
    for node in nodes:
        nodes_by_floor[node["floorId"]].append(node)
    for place in places:
        if place.get("kind") != "parking-bay":
            continue
        host = nodes_by_id.get(place["nodeId"])
        if not host or not place.get("bay"):
            continue
        bay_node_id = f"n-bay-{place['floorId']}-{place['bay']}"
        bay_node = {
            "id": bay_node_id,
            "unitId": place["unitId"],
            "floorId": place["floorId"],
            "levelId": host["levelId"],
            "z": host["z"],
            "x": place["x"],
            "y": place["y"],
            "category": "parking",
            "label": place["label"],
        }
        nodes.append(bay_node)
        nodes_by_id[bay_node_id] = bay_node
        same_unit = nodes_by_unit.get(place["unitId"]) or [host]
        nearest = min(same_unit, key=lambda node: math.hypot(node["x"] - place["x"], node["y"] - place["y"]))
        walkable = walk_union.get(place["floorId"])
        linked = set()
        for node in nodes_by_floor.get(place["floorId"], []):
            meters = math.hypot(node["x"] - place["x"], node["y"] - place["y"])
            if node["id"] != nearest["id"] and meters > 16:
                continue
            if walkable is not None and meters > 0.4:
                line = LineString([(place["x"], place["y"]), (node["x"], node["y"])])
                if not walkable.buffer(0.6).covers(line):
                    continue
            edges.append(
                {
                    "from": bay_node_id,
                    "to": node["id"],
                    "kind": "walk",
                    "meters": round(max(meters, 0.5), 2),
                }
            )
            linked.add(node["id"])
        if nearest["id"] not in linked:
            meters = math.hypot(nearest["x"] - place["x"], nearest["y"] - place["y"])
            edges.append(
                {
                    "from": bay_node_id,
                    "to": nearest["id"],
                    "kind": "walk",
                    "meters": round(max(meters, 0.5), 2),
                }
            )
        place["nodeId"] = bay_node_id


def densify_large_units(units, nodes, node_of_unit):
    """A single point inside a mall-sized corridor makes routes jump to that point and back."""
    nodes_by_id = {node["id"]: node for node in nodes}
    samples = {}
    for i, unit in enumerate(units):
        if i not in node_of_unit:
            continue
        node_id = node_of_unit[i]
        samples[i] = [node_id]
        if unit["category"] not in ("walkway", "lobby", "parking", "road"):
            continue
        minx, miny, maxx, maxy = unit["geom"].bounds
        if max(maxx - minx, maxy - miny) <= LARGE_SPAN:
            continue
        geom = unit["geom"]
        base = nodes_by_id[node_id]
        extra = 0
        x = minx + CORRIDOR_STEP / 2
        while x <= maxx:
            y = miny + CORRIDOR_STEP / 2
            while y <= maxy:
                point = Point(x, y)
                y += CORRIDOR_STEP
                if not geom.covers(point):
                    continue
                if math.hypot(point.x - base["x"], point.y - base["y"]) < CORRIDOR_STEP * 0.45:
                    continue
                extra += 1
                sample_id = f"{node_id}-g{extra}"
                nodes.append(
                    {
                        **base,
                        "id": sample_id,
                        "x": round(point.x, 2),
                        "y": round(point.y, 2),
                    }
                )
                nodes_by_id[sample_id] = nodes[-1]
                samples[i].append(sample_id)
            x += CORRIDOR_STEP
    return samples


def connector_places(venue):
    """Named lift, escalator and stair landings, so a user can ask for 升降機 L45."""
    nodes = {(node["unitId"], node["floorId"]): node for node in venue["nodes"]}
    floors = {floor["id"]: floor for floor in venue["floors"]}
    places = []
    for connector in venue["connectors"]:
        if connector["kind"] not in ("lift", "escalator", "stairs") or len(connector["floors"]) < 2:
            continue
        code = connector["nameZh"].split()[-1]
        for floor_id in connector["floors"]:
            node = next((nodes[(unit_id, floor_id)] for unit_id in connector["unitIds"] if (unit_id, floor_id) in nodes), None)
            if not node:
                continue
            floor = floors[floor_id]
            label = f"{floor['labelZh']} {connector['nameZh']}"
            places.append(
                {
                    "id": f"connector-{connector['id']}-{floor_id}",
                    "kind": "connector",
                    "label": label,
                    "floorId": floor_id,
                    "nodeId": node["id"],
                    "unitId": node["unitId"],
                    "connectorCode": code,
                    "aliases": [
                        connector["nameZh"],
                        code,
                        f"{connector['nameZh']}",
                        f"{floor['labelZh']}{code}",
                        f"{floor['labelZh']} {code}",
                        label,
                    ],
                    "source": "derived-graph",
                    "note": "編號是按樓層圖位置編的，不是現場指示牌，也沒有即時狀態。",
                }
            )
    return places


def add_demo_classrooms(places, units, node_of_unit):
    """Amoy Plaza public data has no classrooms. These records are labeled demo rooms."""
    specs = [("1", "R101"), ("2", "R201"), ("2", "R202"), ("3", "R301")]
    used = []
    for floor_id, code in specs:
        floor = FLOOR_META_BY_ID[floor_id]
        candidates = []
        for i, unit in enumerate(units):
            if i not in node_of_unit or unit["floorId"] != floor_id:
                continue
            if unit["category"] not in ("walkway", "lobby", "room"):
                continue
            pt = unit["geom"].representative_point()
            candidates.append((i, pt))
        chosen = None
        for i, pt in candidates:
            if all(pt.distance(prev) > 18 for prev in used):
                chosen = (i, pt)
                break
        if not chosen and candidates:
            chosen = candidates[len(used) % len(candidates)]
        if not chosen:
            continue
        i, pt = chosen
        used.append(pt)
        label = f"{floor['labelZh']} 示範課室 {code}"
        places.append(
            {
                "id": f"classroom-{code}",
                "kind": "classroom",
                "label": label,
                "floorId": floor_id,
                "nodeId": node_of_unit[i],
                "unitId": units[i]["id"],
                "x": round(pt.x, 2),
                "y": round(pt.y, 2),
                "room": code,
                "aliases": [
                    code,
                    code.lower(),
                    f"課室{code}",
                    f"課室 {code}",
                    f"示範課室{code}",
                    f"示範課室 {code}",
                    f"classroom {code}",
                    label,
                ],
                "source": "demo-overlay",
                "note": "示範課室。淘大商場公開室內圖沒有課室，也沒有真實課室編號。",
            }
        )


def summarize(venue):
    from collections import Counter

    print("edge kinds", Counter(e["kind"] for e in venue["edges"]))
    print("connector kinds", Counter(c["kind"] for c in venue["connectors"]))
    print("place kinds", Counter(p["kind"] for p in venue["places"]))
    multi = [c for c in venue["connectors"] if len(c["floors"]) >= 2]
    print("connectors spanning 2+ floors", len(multi))
    # connectivity sample
    nodes = {n["id"]: n for n in venue["nodes"]}
    adj = defaultdict(list)
    for e in venue["edges"]:
        adj[e["from"]].append(e["to"])
        adj[e["to"]].append(e["from"])
    shops = [p for p in venue["places"] if p["kind"] == "shop" and p.get("unitNumber") == "140"]
    print("shop 140", [(p["label"], p["nodeId"]) for p in shops])
    if shops:
        start = shops[0]["nodeId"]
        seen = {start}
        stack = [start]
        while stack:
            cur = stack.pop()
            for nxt in adj[cur]:
                if nxt not in seen:
                    seen.add(nxt)
                    stack.append(nxt)
        floors = sorted({nodes[n]["floorId"] for n in seen})
        print("reachable from", shops[0]["label"], "nodes", len(seen), "floors", floors)
        for p in shops[1:]:
            print("  can reach", p["label"], p["nodeId"] in seen)


if __name__ == "__main__":
    main()
