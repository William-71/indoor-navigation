#!/usr/bin/env python3
"""Build the compact apm floor-plan module for the WeChat mini program.

Reads Lands Department 3D Indoor Map layers for apm (Millennium City 5) and
writes indoor-nav-miniprogram/data/apm.js. core/venue.js decodes that module
into the schemaVersion 1 venue format.

Usage:
  python3 tools/build_apm_map.py [--raw DIR] [--out FILE]

Missing layers in DIR are downloaded from the Lands Department WFS.
Requires shapely >= 2.1 and numpy.
"""

import argparse
import json
import math
import re
from collections import defaultdict
from pathlib import Path
from urllib import parse, request

import numpy as np
import shapely
from shapely.geometry import LineString, Point, shape
from shapely.geometry.polygon import orient
from shapely.ops import nearest_points, unary_union
from shapely.strtree import STRtree

ROOT = Path(__file__).resolve().parent.parent
VENUE_ID = "429bac14-d8c8-4c48-a7aa-ae54b65882d7"
WFS = "https://mapapi.hkmapservice.gov.hk/ogc/wfs/indoor/"
LAYERS = ("level_polygon", "unit_polygon", "opening_line", "occupant_point", "amenity_point")

FLOORS = [
    ("LG", "LG", "地下低层", "Lower Ground"),
    ("G", "G", "地面层", "Ground"),
    ("C", "C", "大堂层", "Concourse"),
    ("UC", "UC", "上层大堂", "Upper Concourse"),
    ("1", "L1", "1 楼", "Level 1"),
    ("2", "L2", "2 楼", "Level 2"),
    ("3", "L3", "3 楼", "Level 3"),
    ("4", "L4", "4 楼", "Level 4"),
    ("5", "L5", "5 楼", "Level 5"),
    ("6", "L6", "6 楼", "Level 6"),
]
FLOOR_INDEX = {f[0]: i for i, f in enumerate(FLOORS)}
FLOOR_BY_ID = {f[1]: i for i, f in enumerate(FLOORS)}

CATEGORIES = [
    "walkway", "lobby", "steps", "ramp", "room", "foodservice", "theater", "bank",
    "service", "restroom.female", "restroom.male", "restroom.wheelchair", "mothersroom",
    "elevator", "escalator", "stairs", "parking", "road", "vegetation", "nonpublic",
]
CAT = {c: i for i, c in enumerate(CATEGORIES)}
WALKABLE = {"walkway", "lobby", "steps", "ramp"}
NODE_CATS = ["walkway", "door", "elevator", "escalator", "stairs"]
EDGE_KINDS = ["walk", "steps", "ramp", "stairs", "escalator", "lift"]
ACCESS = ["verified", "assumed", "unknown", "blocked"]
PLACE_KINDS = ["shop", "food", "cinema", "bank", "service", "restroom", "nursery", "transit"]

KIND_OF = {"room": "shop", "foodservice": "food", "theater": "cinema", "bank": "bank"}

GRID = 3.0
SIMPLIFY = 0.12


def load_layers(raw):
    raw.mkdir(parents=True, exist_ok=True)
    out = {}
    for name in LAYERS:
        path = raw / f"{name}.json"
        if not path.exists():
            query = parse.urlencode({
                "service": "WFS", "version": "1.1.0", "request": "GetFeature",
                "outputFormat": "application/json", "cql_filter": f"venue_id='{VENUE_ID}'",
            })
            with request.urlopen(f"{WFS}{name}?{query}", timeout=120) as resp:
                path.write_bytes(resp.read())
        out[name] = json.loads(path.read_text())["features"]
    return out


def polygons(geom):
    if geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    return [g for g in getattr(geom, "geoms", []) if g.geom_type == "Polygon"]


def anchor_of(geom):
    poly = max(polygons(geom), key=lambda g: g.area)
    try:
        line = shapely.maximum_inscribed_circle(poly, 0.1)
        x, y = line.coords[0]
        return x, y, line.length
    except Exception:
        p = poly.representative_point()
        return p.x, p.y, 0.5


def classify(props, occupant):
    cat = props["unit_category"] or ""
    name = (props["unit_name_en"] or "").lower()
    if "escalator" in name:
        return "escalator"
    if occupant:
        oc = occupant["occupant_category"]
        if oc == "restaurant":
            return "foodservice"
        if oc == "cinema":
            return "theater"
        if oc == "bank":
            return "bank"
        if oc == "busstop":
            return "walkway"
        return "room"
    if cat == "walkway":
        return "walkway" if "corridor" in name or not name else "nonpublic"
    if cat in ("lobby", "unenclosedarea", "movingwalkway"):
        return "lobby" if cat == "lobby" else "walkway"
    if cat in ("steps", "ramp", "stairs", "escalator", "parking", "road"):
        return cat
    if cat == "elevator":
        return "nonpublic" if any(k in name for k in ("cargo", "fireman", "stair lift")) else "elevator"
    if cat.startswith("restroom"):
        return cat if cat in CAT else "restroom.wheelchair"
    if cat == "mothersroom":
        return "mothersroom"
    if cat == "foodservice":
        return "foodservice"
    if cat in ("theater", "auditorium"):
        return "theater"
    if cat == "vegetation":
        return "vegetation"
    if cat == "room":
        if "smoke lobby" in name or "waiting" in name:
            return "lobby"
        if any(k in name for k in ("reception", "customer care", "service counter", "shroff")):
            return "service"
    return "nonpublic"


def target_floor(name):
    m = re.search(r"\(To ([A-Z0-9]+)\)", name or "")
    return FLOOR_BY_ID.get(m.group(1)) if m else None


def has_target(name):
    return "(To " in (name or "")


def short_label(zh, en):
    """Pick a compact display label and keep the source names as aliases."""
    zh = (zh or "").strip()
    en = (en or "").strip()
    if re.fullmatch(r"SHOP", en, re.I):
        return None, []
    if re.match(r"F&B", en, re.I):
        return "餐饮", [en]
    if en.upper() == "LIGHT REFRESHMENT":
        return "小食", [en]
    if en.upper().startswith("FOODCOURT"):
        return "美食广场", [en]
    m = re.fullmatch(r"CINEMA (\d+)", en, re.I)
    if m:
        return f"{m.group(1)}号影厅", [en]
    if zh and en and zh.startswith(en):
        rest = zh[len(en):].strip()
        if rest:
            return rest, [zh, en]
    if zh:
        return zh, [en] if en and en != zh else []
    if en:
        return en, []
    return None, []


class Packer:
    """Quantize meters to decimeters and delta-encode rings."""

    def q(self, v):
        return int(round(v * 10))

    def ring(self, coords):
        pts = []
        for x, y in list(coords)[:-1]:
            p = (self.q(x), self.q(y))
            if not pts or pts[-1] != p:
                pts.append(p)
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts.pop()
        if len(pts) < 3:
            return None
        out = [pts[0][0], pts[0][1]]
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            out += [bx - ax, by - ay]
        return out

    def rings(self, geom):
        geom = geom.simplify(SIMPLIFY, preserve_topology=True)
        res = []
        for poly in polygons(geom):
            # Consistent winding lets the canvas fill holes with the default rule.
            poly = orient(poly, 1.0)
            ext = self.ring(poly.exterior.coords)
            if not ext:
                continue
            holes = [h for h in (self.ring(i.coords) for i in poly.interiors if shapely.Polygon(i).area > 0.5) if h]
            res.append([ext] + holes)
        return res


class Graph:
    def __init__(self):
        self.nodes = []  # [floor, x, y, cat]
        self.edges = {}  # (a, b) -> (kind, meters, connector, access)

    def node(self, floor, x, y, cat):
        self.nodes.append((floor, x, y, NODE_CATS.index(cat)))
        return len(self.nodes) - 1

    def edge(self, a, b, kind="walk", connector=-1, access="assumed", meters=None):
        if a == b:
            return
        key = (min(a, b), max(a, b))
        if key in self.edges:
            return
        if meters is None:
            na, nb = self.nodes[a], self.nodes[b]
            meters = math.hypot(na[1] - nb[1], na[2] - nb[2])
        if kind in ("steps", "stairs", "escalator"):
            access = "blocked"
        self.edges[key] = (EDGE_KINDS.index(kind), meters, connector, ACCESS.index(access))


def build_floor_graph(graph, floor, units, openings):
    walk_units = [u for u in units if u["cat"] in WALKABLE]
    surface = unary_union([u["geom"].buffer(0.12, join_style=2) for u in walk_units]).buffer(-0.06, join_style=2)
    shapely.prepare(surface)
    steps = unary_union([u["geom"] for u in units if u["cat"] == "steps"])
    ramps = unary_union([u["geom"] for u in units if u["cat"] == "ramp"])
    shapely.prepare(steps)
    shapely.prepare(ramps)

    def kind_at(a, b):
        seg = LineString([a, b])
        if steps.intersects(seg) and steps.intersection(seg).length > 0.5:
            return "steps"
        if ramps.contains(seg.interpolate(0.5, normalized=True)):
            return "ramp"
        return "walk"

    floor_nodes = []
    for comp in polygons(surface):
        if comp.area < 1.0:
            continue
        shapely.prepare(comp)
        minx, miny, maxx, maxy = comp.bounds
        cells = {}
        inner = comp.buffer(-0.4)
        for i in range(math.floor(minx / GRID), math.ceil(maxx / GRID) + 1):
            for j in range(math.floor(miny / GRID), math.ceil(maxy / GRID) + 1):
                p = Point(i * GRID, j * GRID)
                if inner.contains(p):
                    cells[(i, j)] = graph.node(floor, p.x, p.y, "walkway")
        ids = list(cells.values())
        # Seed every walkable unit so narrow passages still get a node.
        for u in walk_units:
            if u["geom"].area < 1.5 or not comp.intersects(u["geom"]):
                continue
            x, y, _ = u["anchor"]
            if not comp.contains(Point(x, y)):
                continue
            if any(math.hypot(graph.nodes[n][1] - x, graph.nodes[n][2] - y) < GRID * 0.7 for n in ids):
                continue
            ids.append(graph.node(floor, x, y, "walkway"))
        if not ids:
            x, y, _ = anchor_of(comp)
            ids.append(graph.node(floor, x, y, "walkway"))

        pts = [Point(graph.nodes[n][1], graph.nodes[n][2]) for n in ids]
        tree = STRtree(pts)
        parent = {n: n for n in ids}

        def find(n):
            while parent[n] != n:
                parent[n] = parent[parent[n]]
                n = parent[n]
            return n

        def link(a, b, force=False):
            pa = (graph.nodes[a][1], graph.nodes[a][2])
            pb = (graph.nodes[b][1], graph.nodes[b][2])
            if not force and not comp.covers(LineString([pa, pb])):
                return False
            graph.edge(a, b, kind_at(pa, pb), access="unknown" if force else "assumed")
            parent[find(a)] = find(b)
            return True

        for idx, n in enumerate(ids):
            for other in tree.query(pts[idx], predicate="dwithin", distance=GRID * 1.5):
                if other > idx:
                    link(n, ids[other])

        # Join leftover islands inside the same walkable component.
        for radius, force in ((GRID * 3, False), (GRID * 8, False), (math.inf, True)):
            groups = defaultdict(list)
            for n in ids:
                groups[find(n)].append(n)
            if len(groups) == 1:
                break
            ordered = sorted(groups.values(), key=len, reverse=True)
            main = ordered[0]
            for g in ordered[1:]:
                if find(g[0]) == find(main[0]):
                    continue
                cands = sorted(
                    ((math.hypot(graph.nodes[a][1] - graph.nodes[b][1], graph.nodes[a][2] - graph.nodes[b][2]), a, b)
                     for a in g for b in main),
                )
                for d, a, b in cands[:200]:
                    if d > radius:
                        break
                    if link(a, b, force):
                        main = main + g
                        break
        floor_nodes += ids

    pts = [Point(graph.nodes[n][1], graph.nodes[n][2]) for n in floor_nodes]
    tree = STRtree(pts)
    open_tree = STRtree(openings) if openings else None

    def attach(unit, cat="door"):
        geom = unit["geom"]
        best = None
        if open_tree is not None:
            for k in open_tree.query(geom, predicate="dwithin", distance=0.3):
                line = openings[k]
                mid = line.interpolate(0.5, normalized=True)
                gap = surface.distance(mid)
                if gap > 0.8:
                    continue
                score = (gap > 0.4, -line.length)
                if best is None or score < best[0]:
                    best = (score, mid)
        door = best[1] if best else nearest_points(geom, surface)[0]
        if surface.distance(door) > 1.5:
            return -1
        inside = nearest_points(surface, door)[0]
        near = sorted(tree.query(inside, predicate="dwithin", distance=GRID * 4),
                      key=lambda k: pts[k].distance(inside))
        if not near:
            near = [int(tree.nearest(inside))]
        target = None
        for k in near[:8]:
            seg = LineString([inside, pts[k]])
            if surface.covers(seg) or surface.buffer(0.2).covers(seg):
                target = floor_nodes[k]
                break
        access = "assumed"
        if target is None:
            target, access = floor_nodes[near[0]], "unknown"
        n = graph.node(floor, door.x, door.y, cat)
        tn = graph.nodes[target]
        graph.edge(n, target, "steps" if kind_at((door.x, door.y), (tn[1], tn[2])) == "steps" else "walk", access=access)
        return n

    return attach


def cluster(units, gap):
    """Group touching units of one kind on a floor."""
    geoms = [u["geom"] for u in units]
    if not geoms:
        return []
    merged = unary_union([g.buffer(gap) for g in geoms])
    groups = []
    for blob in polygons(merged):
        members = [u for u in units if blob.contains(u["geom"].representative_point())]
        if members:
            groups.append({"units": members, "geom": unary_union([u["geom"] for u in members])})
    return groups


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--raw", type=Path, default=ROOT / "data" / "raw" / "apm")
    ap.add_argument("--out", type=Path, default=ROOT / "indoor-nav-miniprogram" / "data" / "apm.js")
    args = ap.parse_args()
    layers = load_layers(args.raw)

    levels = {f["properties"]["level_short_name_en"]: f for f in layers["level_polygon"]}
    allb = unary_union([shape(levels[f[0]]["geometry"]) for f in FLOORS]).bounds
    lon0, lat0 = round(allb[0], 6), round(allb[1], 6)
    m_lat = 111320.0
    m_lon = 111320.0 * math.cos(math.radians(lat0))

    def proj(g):
        geom = shapely.transform(shape(g), lambda c: np.c_[(c[:, 0] - lon0) * m_lon, (c[:, 1] - lat0) * m_lat])
        if geom.geom_type in ("Polygon", "MultiPolygon") and not geom.is_valid:
            geom = shapely.make_valid(geom)
            geom = unary_union(polygons(geom))
        return geom

    occupants = {}
    for f in layers["occupant_point"]:
        occupants.setdefault(f["properties"]["unit_id"], f["properties"])

    by_floor = defaultdict(list)
    for f in layers["unit_polygon"]:
        p = f["properties"]
        fi = FLOOR_INDEX.get(p["level_short_name_en"])
        if fi is None:
            continue
        geom = proj(f["geometry"])
        if geom.is_empty or geom.area < 0.3:
            continue
        occ = occupants.get(p["unit_id"])
        by_floor[fi].append({
            "src": p["unit_id"], "floor": fi, "cat": classify(p, occ), "geom": geom,
            "en": p["unit_name_en"] or "", "zh": p["unit_name_zh"] or "", "occ": occ,
            "anchor": anchor_of(geom), "src_cat": p["unit_category"],
        })

    openings = defaultdict(list)
    for f in layers["opening_line"]:
        fi = FLOOR_INDEX.get(f["properties"]["level_short_name_en"])
        if fi is not None:
            openings[fi].append(proj(f["geometry"]))

    packer = Packer()
    graph = Graph()
    units_out, places, floors_out = [], [], []
    connectors_in = defaultdict(list)
    floor_geoms = []

    for fi, (src, fid, zh, en) in enumerate(FLOORS):
        lv = levels[src]
        fgeom = proj(lv["geometry"])
        floor_geoms.append(fgeom)
        z = round(lv["properties"]["level_z_value"], 2)
        floors_out.append({"id": fid, "ordinal": fi, "labelZh": zh, "labelEn": en, "z": z,
                           "rings": packer.rings(fgeom)})
        units = sorted(by_floor[fi], key=lambda u: (CAT[u["cat"]], -u["geom"].area))
        attach = build_floor_graph(graph, fi, units, openings[fi])

        # Background service space is drawn as one merged shape per floor.
        bg = [u["geom"] for u in units if u["cat"] == "nonpublic"]
        if bg:
            merged = unary_union([g.buffer(0.05, join_style=2) for g in bg]).buffer(-0.05, join_style=2)
            r = packer.rings(merged)
            if r:
                units_out.append([fi, CAT["nonpublic"], r])

        foodcourt = [u for u in units if u["occ"] and (u["occ"]["occupant_name_en"] or "").upper().startswith("FOODCOURT")]
        foodcourt_main = max(foodcourt, key=lambda u: u["geom"].area) if foodcourt else None

        for u in units:
            if u["cat"] == "nonpublic":
                continue
            r = packer.rings(u["geom"])
            if not r:
                continue
            u["id"] = len(units_out)
            units_out.append([fi, CAT[u["cat"]], r])

        for u in units:
            if "id" not in u:
                continue
            occ = u["occ"]
            kind, label, aliases = None, None, []
            if occ:
                if u in foodcourt and u is not foodcourt_main:
                    continue
                label, aliases = short_label(occ["occupant_name_zh"], occ["occupant_name_en"])
                kind = "transit" if occ["occupant_category"] == "busstop" else KIND_OF[u["cat"]]
                if kind == "transit":
                    aliases = [label] + aliases
                    label = "巴士站"
            elif u["cat"].startswith("restroom"):
                kind = "restroom"
                label = {"restroom.female": "女洗手间", "restroom.male": "男洗手间"}.get(u["src_cat"], "无障碍洗手间")
                aliases = [u["en"]]
            elif u["cat"] == "mothersroom":
                kind, label, aliases = "nursery", "育婴室", [u["en"]]
            elif u["cat"] == "service":
                kind = "service"
                low = u["en"].lower()
                label = ("顾客服务中心" if "customer" in low else "停车场缴费机" if "shroff" in low
                         else "服务台" if "service" in low else "接待处")
                aliases = [u["en"]]
            elif u["src_cat"] == "unenclosedarea" and "taxi" in u["en"].lower():
                kind, label, aliases = "transit", "的士站", [u["en"]]
            if not label:
                continue
            node = attach(u)
            x, y, rad = u["anchor"]
            places.append([fi, PLACE_KINDS.index(kind), label, node, u["id"],
                           packer.q(x), packer.q(y), packer.q(rad), aliases])

        for kind, gap in (("elevator", 0.05), ("escalator", 0.0), ("stairs", 0.4)):
            members = [u for u in units if u["cat"] == kind and "id" in u]
            groups = [{"units": [u], "geom": u["geom"]} for u in members] if gap == 0 else cluster(members, gap)
            for g in groups:
                lead = max(g["units"], key=lambda u: u["geom"].area)
                n = attach({"geom": g["geom"]}, kind)
                if n < 0:
                    continue
                g.update(floor=fi, node=n, name=lead["en"])
                connectors_in[kind].append(g)

    connectors = []
    names = {"elevator": "升降机", "escalator": "扶手电梯", "stairs": "楼梯"}
    kinds = {"elevator": "lift", "escalator": "escalator", "stairs": "stairs"}

    def rise(a, b):
        return abs(floors_out[a["floor"]]["z"] - floors_out[b["floor"]]["z"])

    def connect(kind, chain):
        cid = len(connectors)
        fl = sorted({c["floor"] for c in chain})
        connectors.append([EDGE_KINDS.index(kinds[kind]), names[kind], fl])
        chain = sorted(chain, key=lambda c: c["floor"])
        for a, b in zip(chain, chain[1:]):
            na, nb = graph.nodes[a["node"]], graph.nodes[b["node"]]
            meters = math.hypot(na[1] - nb[1], na[2] - nb[2], rise(a, b))
            graph.edge(a["node"], b["node"], kinds[kind], cid, meters=meters)

    for kind in ("elevator", "stairs"):
        groups = sorted(connectors_in[kind], key=lambda g: g["floor"])
        chains = []
        for g in groups:
            best, score = None, 0.0
            for ch in chains:
                top = ch[-1]
                if top["floor"] != g["floor"] - 1:
                    continue
                ov = top["geom"].intersection(g["geom"]).area / min(top["geom"].area, g["geom"].area)
                if ov > score:
                    best, score = ch, ov
            if best is not None and score > 0.3:
                best.append(g)
            else:
                chains.append([g])
        for ch in chains:
            if len(ch) > 1:
                connect(kind, ch)

    escs = connectors_in["escalator"]
    used = set()
    for e in sorted(escs, key=lambda g: g["floor"]):
        tf = target_floor(e["name"])
        if tf is None or e["node"] in used:
            continue
        cands = [o for o in escs if o["floor"] == tf and o["node"] not in used
                 and (target_floor(o["name"]) in (None, e["floor"])) and not (has_target(o["name"]) and target_floor(o["name"]) is None)]
        cands = [o for o in cands if o["geom"].distance(e["geom"]) < 2.0]
        if not cands:
            continue
        o = min(cands, key=lambda o: (target_floor(o["name"]) != e["floor"], o["geom"].centroid.distance(e["geom"].centroid)))
        used.update((e["node"], o["node"]))
        connect("escalator", [e, o])
    for e in sorted(escs, key=lambda g: g["floor"]):
        if e["node"] in used or has_target(e["name"]):
            continue
        cands = [o for o in escs if o["floor"] == e["floor"] + 1 and o["node"] not in used
                 and not has_target(o["name"]) and o["geom"].distance(e["geom"]) < 1.0]
        if cands:
            o = min(cands, key=lambda o: o["geom"].centroid.distance(e["geom"].centroid))
            used.update((e["node"], o["node"]))
            connect("escalator", [e, o])

    # Drop connector nodes that never reached another floor.
    keep = [True] * len(graph.nodes)
    linked = {n for (a, b), e in graph.edges.items() if e[2] >= 0 for n in (a, b)}
    for i, n in enumerate(graph.nodes):
        if n[3] >= 2 and i not in linked:
            keep[i] = False
    degree = [0] * len(graph.nodes)
    for a, b in graph.edges:
        if keep[a] and keep[b]:
            degree[a] += 1
            degree[b] += 1
    keep = [k and d > 0 for k, d in zip(keep, degree)]
    remap, nodes_out = {}, []
    for i, n in enumerate(graph.nodes):
        if keep[i]:
            remap[i] = len(nodes_out) // 4
            nodes_out += [n[0], packer.q(n[1]), packer.q(n[2]), n[3]]
    edges_out = []
    for (a, b), (k, m, c, acc) in graph.edges.items():
        if a in remap and b in remap:
            edges_out += [remap[a], remap[b], k, packer.q(m), c, acc]
    for p in places:
        p[3] = remap.get(p[3], -1)

    minx, miny, maxx, maxy = unary_union(floor_geoms).bounds
    lv0 = levels["G"]["properties"]
    data = {
        "format": "apm-packed-1",
        "schemaVersion": 1,
        "venue": {
            "id": "apm",
            "sourceId": VENUE_ID,
            "nameZh": lv0["venue_name_zh"],
            "nameEn": lv0["venue_name_en"],
            "source": "地政總署三維室內地圖 / Lands Department 3D Indoor Map",
            "sourceUrl": "https://data.gov.hk/tc-data/dataset/hk-landsd-openmap-3d-indoor-map",
            "attribution": "Map from Lands Department © 香港特別行政區政府",
            "attributionNote": "室內地圖資料來自香港特別行政區政府地政總署，經 DATA.GOV.HK 提供。圖資按「現況」使用，不作準確或完整保證。",
            "graphNote": "地政總署資料沒有附帶室內路徑網。本圖的節點和邊由走廊範圍、門口和上下對齊的升降機、扶手電梯、樓梯推算，未經現場核實。",
            "version": "1",
        },
        "frame": {"unit": "m", "yAxisBearingDeg": 0},
        "geo": {"lon0": lon0, "lat0": lat0, "metersPerDegLon": round(m_lon, 3), "metersPerDegLat": m_lat},
        "bounds": {"minX": round(minx, 1), "minY": round(miny, 1), "maxX": round(maxx, 1), "maxY": round(maxy, 1)},
        "defaultFloor": "C",
        "dict": {"categories": CATEGORIES, "walkable": sorted(WALKABLE), "nodeCategories": NODE_CATS,
                 "edgeKinds": EDGE_KINDS, "access": ACCESS, "placeKinds": PLACE_KINDS},
        "floors": floors_out,
        "units": units_out,
        "nodes": nodes_out,
        "edges": edges_out,
        "connectors": connectors,
        "places": places,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    args.out.write_text("// Generated by tools/build_apm_map.py. Map from Lands Department.\nmodule.exports = " + body + ";\n")

    # Report connectivity of the stored graph.
    n = len(nodes_out) // 4
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(0, len(edges_out), 6):
        parent[find(edges_out[i])] = find(edges_out[i + 1])
    sizes = defaultdict(int)
    for i in range(n):
        sizes[find(i)] += 1
    main_c = max(sizes, key=sizes.get)
    reachable = sum(1 for p in places if p[3] >= 0 and find(p[3]) == main_c)
    floors_in_main = {nodes_out[i * 4] for i in range(n) if find(i) == main_c}
    print(f"wrote {args.out} ({args.out.stat().st_size / 1024:.0f} KiB)")
    print(f"floors {len(floors_out)} units {len(units_out)} places {len(places)} nodes {n} "
          f"edges {len(edges_out) // 6} connectors {len(connectors)}")
    print(f"main component: {sizes[main_c]}/{n} nodes, {len(floors_in_main)} floors, {reachable}/{len(places)} places")
    for p in places:
        if p[3] < 0 or find(p[3]) != main_c:
            print("  unreached", FLOORS[p[0]][1], p[2], p[3])


if __name__ == "__main__":
    main()
