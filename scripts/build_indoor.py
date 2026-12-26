#!/usr/bin/env python3
"""Build a walkable indoor graph from a Lands Department 3D Indoor Map venue.

The public dataset does not ship a routing network. Walkable links are derived
from unit adjacency and vertically aligned lifts, escalators, stairs and ramps.
Shop names are used only when an occupant point supplies them.
"""

from __future__ import annotations

import json
import math
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

from shapely.geometry import LineString, Point, Polygon, shape
from shapely.ops import transform, unary_union
from shapely.strtree import STRtree
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parents[1]
FEATURES = ("level_polygon", "unit_polygon", "opening_line", "amenity_point", "occupant_point")
API = (
    "https://mapapi.hkmapservice.gov.hk/ogc/wfs/indoor/{feature}"
    "?service=WFS&version=1.1.0&request=GetFeature&outputFormat=application/json"
    "&cql_filter={filt}"
)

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
    "unenclosedarea",
}
DEST_CATS = {
    "room",
    "theater",
    "foodservice",
    "office",
    "auditorium",
    "classroom",
    "restroom.female",
    "restroom.male",
    "restroom.wheelchair",
    "restroom.unisex",
    "mothersroom",
}
VERT_CATS = {"elevator", "escalator", "stairs", "ramp"}
MATCH_DIST = {"elevator": 4.0, "escalator": 10.0, "stairs": 8.0, "ramp": 10.0}
KIND = {"elevator": "lift", "escalator": "escalator", "stairs": "stairs", "ramp": "ramp"}
KIND_ZH = {"lift": "升降機", "escalator": "扶手電梯", "stairs": "樓梯", "ramp": "斜道"}
KIND_PREFIX = {"lift": "L", "escalator": "E", "stairs": "S", "ramp": "R"}
CATEGORY_ZH = {
    "walkway": "通道",
    "lobby": "大堂",
    "elevator": "升降機",
    "stairs": "樓梯",
    "escalator": "扶手電梯",
    "ramp": "斜道",
    "parking": "停車場",
    "road": "行車道",
    "steps": "梯級",
    "unenclosedarea": "開放範圍",
    "room": "單位",
    "foodservice": "餐飲單位",
}


def fetch_venue(venue_id: str, raw_dir: Path) -> None:
    raw_dir.mkdir(parents=True, exist_ok=True)
    filt = urllib.parse.quote(f"venue_id='{venue_id}'", safe="")
    for feature in FEATURES:
        dest = raw_dir / f"{feature}.json"
        if dest.exists() and dest.stat().st_size > 200:
            continue
        url = API.format(feature=feature, filt=filt)
        print("fetch", feature)
        with urllib.request.urlopen(url, timeout=120) as resp:
            dest.write_bytes(resp.read())


def as_polygonal(geom):
    if geom is None or geom.is_empty:
        return None
    if not geom.is_valid:
        geom = make_valid(geom)
    if geom.geom_type in ("Polygon", "MultiPolygon"):
        return geom
    if geom.geom_type == "GeometryCollection":
        polys = [g for g in geom.geoms if g.geom_type in ("Polygon", "MultiPolygon")]
        return unary_union(polys) if polys else None
    return None


def ring_coords(coords, tol=0.2):
    pts = []
    for x, y in coords:
        pts.append([round(x, 2), round(y, 2)])
    if len(pts) >= 2 and pts[0] == pts[-1]:
        pts = pts[:-1]
    cleaned = []
    for pt in pts:
        if not cleaned or cleaned[-1] != pt:
            cleaned.append(pt)
    return cleaned if len(cleaned) >= 3 else None


def polygon_rings(geom, tol=0.4):
    geom = as_polygonal(geom.simplify(tol, preserve_topology=True))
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


GENERIC_NAMES = {
    "planter",
    "corridor",
    "stairs",
    "step",
    "ramp",
    "open to below",
    "lift",
    "inaccessible space",
    "driveway",
    "water tank",
    "restriced space",
    "restricted space",
    "switch room",
    "kitchen",
    "guard",
    "f.s. inlet",
    "lrt platform",
    "flower bed",
    "escalator",
    "smoke lobby",
    "shop",
    "parking space (general)",
    "covered children playground",
    "corridor",
    "store",
    "store rm",
    "store rm.",
    "dining area",
}


def floor_label(name_en: str, name_zh: str | None, short_en: str | None, ordinal: int) -> tuple[str, str]:
    zh = (name_zh or "").strip()
    en = (name_en or "").strip()
    short = (short_en or "").strip()
    key = en.lower()
    if zh:
        label_zh = (
            zh.replace("一樓", "1樓")
            .replace("二樓", "2樓")
            .replace("三樓", "3樓")
            .replace("四樓", "4樓")
            .replace("五樓", "5樓")
        )
    elif "ground" in key or short.upper() in {"G/F", "GF"}:
        label_zh = "地下"
    elif "mezzanine" in key:
        label_zh = "閣樓"
    elif "upper" in key:
        digits = "".join(ch for ch in key if ch.isdigit())
        label_zh = f"{digits or ordinal}樓上層"
    else:
        digits = "".join(ch for ch in (short or key) if ch.isdigit())
        label_zh = f"{int(digits)}樓" if digits else (en or f"層 {ordinal}")
    return label_zh, short or en or label_zh


def useful_name(name_zh: str | None, name_en: str | None) -> str | None:
    zh = (name_zh or "").strip()
    en = (name_en or "").strip()
    if zh and zh.lower() not in GENERIC_NAMES and zh not in {"走廊", "樓梯", "梯級", "升降機", "扶手電梯", "中空", "非開放區域"}:
        return zh
    if en and en.lower() not in GENERIC_NAMES:
        lowered = en.lower()
        if any(token in lowered for token in ("refuse", "store", "control room", "smoke detect", "cleaner", "chute", "chamber", "inlet")):
            return None
        return en
    return None


def point_of(geom):
    pt = geom.representative_point()
    return pt.x, pt.y


def build(venue_id: str, raw_dir: Path, out_path: Path, retrieved: str) -> dict:
    fetch_venue(venue_id, raw_dir)
    levels = json.loads((raw_dir / "level_polygon.json").read_text())["features"]
    units_raw = json.loads((raw_dir / "unit_polygon.json").read_text())["features"]
    openings = json.loads((raw_dir / "opening_line.json").read_text())["features"]
    occupants = json.loads((raw_dir / "occupant_point.json").read_text())["features"]
    if not levels or not units_raw:
        raise SystemExit("venue has no level or unit polygons")

    sample = levels[0]["properties"]
    lon0 = lat0 = None
    xs = []
    ys = []
    for feat in levels:
        geom = shape(feat["geometry"])
        c = geom.centroid
        xs.append(c.x)
        ys.append(c.y)
    lon0 = sum(xs) / len(xs)
    lat0 = sum(ys) / len(ys)
    m_lat = 111320.0
    m_lon = 111320.0 * math.cos(math.radians(lat0))

    def to_local(geom):
        def _proj(x, y, z=None):
            return ((x - lon0) * m_lon, (y - lat0) * m_lat)

        return transform(_proj, geom)

    floors = []
    floor_by_level = {}
    outlines = []
    for feat in levels:
        props = feat["properties"]
        level_id = props["level_id"]
        if level_id in floor_by_level:
            continue
        ordinal = int(props.get("level_ordinal") or 0)
        label_zh, label_en = floor_label(
            props.get("level_name_en") or "",
            props.get("level_name_zh"),
            props.get("level_short_name_en"),
            ordinal,
        )
        floor_id = f"L{ordinal}-{len(floors)}"
        floor = {"id": floor_id, "labelZh": label_zh, "labelEn": label_en, "ordinal": ordinal, "levelId": level_id}
        floors.append(floor)
        floor_by_level[level_id] = floor
        geom = as_polygonal(to_local(shape(feat["geometry"])))
        rings = polygon_rings(geom, tol=0.6) if geom is not None else []
        if rings:
            outlines.append({"levelId": level_id, "floorId": floor_id, "z": props.get("level_z_value"), "rings": rings})
    floors.sort(key=lambda f: (f["ordinal"], f["labelZh"]))

    units = []
    for feat in units_raw:
        props = feat["properties"]
        floor = floor_by_level.get(props.get("level_id"))
        if not floor:
            continue
        geom = as_polygonal(to_local(shape(feat["geometry"])))
        if geom is None or geom.is_empty:
            continue
        cat = props.get("unit_category") or "unspecified"
        restricted = props.get("unit_restriction") == "restricted" or props.get("level_restriction") == "restricted"
        units.append(
            {
                "id": props["unit_id"],
                "floorId": floor["id"],
                "category": cat,
                "nameZh": props.get("unit_name_zh"),
                "nameEn": props.get("unit_name_en"),
                "displayName": useful_name(props.get("unit_name_zh"), props.get("unit_name_en")),
                "unitNumber": props.get("unit_unitnumbername"),
                "restricted": restricted,
                "geom": geom,
            }
        )

    def navigable(unit):
        return (not unit["restricted"]) and (unit["category"] in WALK_CATS or unit["category"] in DEST_CATS)

    nodes = []
    node_of = {}
    for unit in units:
        if not navigable(unit):
            continue
        x, y = point_of(unit["geom"])
        node_id = f"n-{unit['id']}"
        node_of[unit["id"]] = node_id
        nodes.append(
            {
                "id": node_id,
                "floorId": unit["floorId"],
                "x": round(x, 2),
                "y": round(y, 2),
                "label": unit.get("displayName") or unit["nameZh"] or unit["unitNumber"] or CATEGORY_ZH.get(unit["category"], "通道"),
                "category": unit["category"],
                "unitId": unit["id"],
            }
        )

    edges = []
    edge_keys = set()

    def add_edge(a, b, kind, meters, connector_id=None):
        if a == b:
            return
        key = tuple(sorted((a, b))) + (kind, connector_id or "")
        if key in edge_keys:
            return
        edge_keys.add(key)
        edge = {"from": a, "to": b, "kind": kind, "meters": round(max(0.5, meters), 2)}
        if connector_id:
            edge["connectorId"] = connector_id
        edges.append(edge)

    by_floor = defaultdict(list)
    for i, unit in enumerate(units):
        by_floor[unit["floorId"]].append(i)

    for floor_id, idxs in by_floor.items():
        geoms = [units[i]["geom"] for i in idxs]
        tree = STRtree(geoms)
        for local_i, i in enumerate(idxs):
            if units[i]["id"] not in node_of:
                continue
            hits = tree.query(units[i]["geom"].buffer(1.4))
            for local_j in hits:
                j = idxs[int(local_j)]
                if j <= i or units[j]["id"] not in node_of:
                    continue
                gap = units[i]["geom"].distance(units[j]["geom"])
                walk_pair = units[i]["category"] in WALK_CATS and units[j]["category"] in WALK_CATS
                if gap > (1.8 if walk_pair else 0.9):
                    continue
                # A shop may join a corridor. Two shops join only when they touch and no corridor is required by the later router penalty.
                a = node_of[units[i]["id"]]
                b = node_of[units[j]["id"]]
                na = next(n for n in nodes if n["id"] == a)
                nb = next(n for n in nodes if n["id"] == b)
                add_edge(a, b, "walk", math.hypot(na["x"] - nb["x"], na["y"] - nb["y"]))

    # Openings confirm a door even when the simplified gap is wider.
    units_by_id = {u["id"]: u for u in units}
    floor_units = {}
    for floor_id, idxs in by_floor.items():
        floor_units[floor_id] = (idxs, STRtree([units[i]["geom"] for i in idxs]))
    level_floor = {floor["levelId"]: floor["id"] for floor in floors}
    for feat in openings:
        props = feat["properties"]
        floor_id = level_floor.get(props.get("level_id"))
        if not floor_id or floor_id not in floor_units:
            continue
        geom = to_local(shape(feat["geometry"]))
        mid = geom.interpolate(0.5, normalized=True)
        idxs, tree = floor_units[floor_id]
        hits = []
        for local_j in tree.query(mid.buffer(1.8)):
            unit = units[idxs[int(local_j)]]
            if unit["id"] not in node_of:
                continue
            if unit["geom"].distance(mid) <= 1.6:
                hits.append(unit)
        for i, left in enumerate(hits):
            for right in hits[i + 1 :]:
                a = node_of[left["id"]]
                b = node_of[right["id"]]
                na = next(n for n in nodes if n["id"] == a)
                nb = next(n for n in nodes if n["id"] == b)
                add_edge(a, b, "walk", math.hypot(na["x"] - nb["x"], na["y"] - nb["y"]))

    # Corridor polygons in this venue leave gaps. Join nearby corridor nodes when the
    # straight line stays on the mapped floor and does not cut through a shop.
    outline_by_floor = {}
    for outline in outlines:
        geoms = []
        for ring in outline["rings"]:
            poly = Polygon(ring["exterior"], ring.get("holes") or [])
            if poly.is_valid and not poly.is_empty:
                geoms.append(poly)
        if geoms:
            outline_by_floor[outline["floorId"]] = unary_union(geoms)
    rooms_by_floor = defaultdict(list)
    for unit in units:
        if unit["category"] in DEST_CATS:
            rooms_by_floor[unit["floorId"]].append(unit)
    nodes_by_floor = defaultdict(list)
    node_lookup = {node["id"]: node for node in nodes}
    for node in nodes:
        nodes_by_floor[node["floorId"]].append(node)

    def line_clear(floor_id, a, b, ignore_ids):
        line = LineString([(a["x"], a["y"]), (b["x"], b["y"])])
        outline = outline_by_floor.get(floor_id)
        if outline is not None and not outline.buffer(1.5).covers(line):
            return False
        for room in rooms_by_floor.get(floor_id, []):
            if room["id"] in ignore_ids:
                continue
            if line.intersection(room["geom"]).length > 0.6:
                return False
        return True

    for floor_id, floor_nodes in nodes_by_floor.items():
        corridor = [node for node in floor_nodes if node["category"] in WALK_CATS]
        for i, left in enumerate(corridor):
            for right in corridor[i + 1 :]:
                dist = math.hypot(left["x"] - right["x"], left["y"] - right["y"])
                if dist < 0.4 or dist > 12:
                    continue
                if not line_clear(floor_id, left, right, set()):
                    continue
                add_edge(left["id"], right["id"], "walk", dist)
        corridor_ids = {node["id"] for node in corridor}
        linked_to_corridor = set()
        for edge in edges:
            if edge["kind"] != "walk":
                continue
            if edge["from"] in corridor_ids:
                linked_to_corridor.add(edge["to"])
            if edge["to"] in corridor_ids:
                linked_to_corridor.add(edge["from"])
        for node in floor_nodes:
            needs_link = node["category"] in DEST_CATS and node["id"] not in linked_to_corridor
            isolated_walk = node["category"] in WALK_CATS and node["id"] not in linked_to_corridor and node["id"] not in corridor_ids
            foyer = node["category"] in {"unenclosedarea", "lobby", "steps"} and sum(
                1 for edge in edges if edge["kind"] == "walk" and (edge["from"] == node["id"] or edge["to"] == node["id"])
            ) <= 1
            if not (needs_link or isolated_walk or foyer):
                continue
            nearest = None
            for other in corridor:
                if other["id"] == node["id"]:
                    continue
                dist = math.hypot(node["x"] - other["x"], node["y"] - other["y"])
                if dist < 0.4 or dist > 18:
                    continue
                if nearest is None or dist < nearest[0]:
                    if line_clear(floor_id, node, other, {node.get("unitId")}):
                        nearest = (dist, other)
            if nearest:
                add_edge(node["id"], nearest[1]["id"], "walk", nearest[0])
                linked_to_corridor.add(node["id"])

    connectors = []
    vert_units = [u for u in units if u["category"] in VERT_CATS and u["id"] in node_of]
    used = set()
    seq = defaultdict(int)
    for unit in vert_units:
        if unit["id"] in used:
            continue
        kind = KIND[unit["category"]]
        group = [unit]
        used.add(unit["id"])
        changed = True
        while changed:
            changed = False
            for other in vert_units:
                if other["id"] in used or other["category"] != unit["category"]:
                    continue
                if any(other["geom"].distance(member["geom"]) <= MATCH_DIST[unit["category"]] for member in group):
                    group.append(other)
                    used.add(other["id"])
                    changed = True
        seq[kind] += 1
        code = f"{KIND_PREFIX[kind]}{seq[kind]}"
        floors_here = []
        cx = sum(point_of(member["geom"])[0] for member in group) / len(group)
        cy = sum(point_of(member["geom"])[1] for member in group) / len(group)
        connector_id = f"{kind}-{seq[kind]}"
        ordered = sorted(group, key=lambda member: next(f["ordinal"] for f in floors if f["id"] == member["floorId"]))
        for member in ordered:
            if member["floorId"] not in floors_here:
                floors_here.append(member["floorId"])
        by_member_floor = {}
        for member in ordered:
            by_member_floor.setdefault(member["floorId"], member)
        floor_members = [by_member_floor[floor_id] for floor_id in floors_here]
        for left, right in zip(floor_members, floor_members[1:]):
            add_edge(node_of[left["id"]], node_of[right["id"]], kind, 4.0, connector_id)
        connectors.append(
            {
                "id": connector_id,
                "kind": kind,
                "nameZh": f"{KIND_ZH[kind]} {code}",
                "code": code,
                "floors": floors_here,
                "x": round(cx, 2),
                "y": round(cy, 2),
                "unitIds": [member["id"] for member in group],
            }
        )

    floor_zh = {f["id"]: f["labelZh"] for f in floors}
    places = []
    seen_connectors = set()
    restroom_counts = {}
    connector_by_unit = {}
    for connector in connectors:
        for unit_id in connector["unitIds"]:
            connector_by_unit[unit_id] = connector

    def add_place(**kwargs):
        places.append(kwargs)

    for unit in units:
        node_id = node_of.get(unit["id"])
        if not node_id:
            continue
        floor = floor_zh[unit["floorId"]]
        if unit["id"] in connector_by_unit:
            connector = connector_by_unit[unit["id"]]
            key = (connector["id"], unit["floorId"])
            if key in seen_connectors:
                continue
            seen_connectors.add(key)
            label = f"{floor} {connector['nameZh']}"
            add_place(
                id=f"connector-{connector['id']}-{unit['floorId']}",
                kind="connector",
                label=label,
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                connectorCode=connector["code"],
                aliases=[connector["nameZh"], connector["code"], label, f"{floor}{connector['code']}"],
                source="derived-graph",
                note="編號是按樓層圖位置編的，不是現場指示牌，也沒有即時狀態。",
            )
            continue
        if unit["category"].startswith("restroom.") or unit["category"] == "mothersroom":
            name = unit["nameZh"] or "洗手間"
            restroom_counts[name, unit["floorId"]] = restroom_counts.get((name, unit["floorId"]), 0) + 1
            count = restroom_counts[name, unit["floorId"]]
            if count > 1 or sum(1 for other in units if other["floorId"] == unit["floorId"] and (other["nameZh"] or "洗手間") == name and (other["category"].startswith("restroom.") or other["category"] == "mothersroom")) > 1:
                name = f"{name} {count}"
            label = f"{floor} {name}"
            aliases = [name, label, "洗手間", "toilet"]
            if "female" in unit["category"] or "女" in name:
                aliases += ["女廁", "女洗手間"]
            if "male" in unit["category"] or "男" in name:
                aliases += ["男廁", "男洗手間"]
            if "wheelchair" in unit["category"] or "殘疾" in name or "暢通易達" in name:
                aliases += ["傷殘洗手間", "暢通易達洗手間", "洗手間(殘疾人士)"]
            add_place(
                id=f"amenity-{unit['id']}",
                kind="amenity",
                label=label,
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                aliases=aliases,
                source="landsd",
                note="地政總署標示的洗手間。同一層可能有多於一間。",
            )
            continue
        named = unit.get("displayName")
        if unit["category"] in DEST_CATS or named:
            if unit["category"] not in DEST_CATS and unit["category"] not in WALK_CATS:
                continue
            if not named and not unit["unitNumber"]:
                continue
            base = f"{unit['unitNumber']}號舖" if unit["unitNumber"] else named
            if not base:
                continue
            label = f"{floor} {base}"
            aliases = [base, label]
            if unit.get("nameEn") and unit["nameEn"] != base:
                aliases.append(unit["nameEn"])
            add_place(
                id=f"unit-{unit['id']}",
                kind="shop" if unit["category"] in ("room", "foodservice", "unenclosedarea") else unit["category"],
                label=label,
                floorId=unit["floorId"],
                nodeId=node_id,
                unitId=unit["id"],
                unitNumber=unit["unitNumber"],
                aliases=aliases,
                source="landsd",
                note="名稱來自地政總署室內地圖上的單位或佔用點，不是即時商戶狀態。",
            )

    # Occupant points carry the public shop name and the unit they sit in.
    known_units = {unit["id"]: unit for unit in units}
    for feat in occupants:
        props = feat["properties"]
        name = useful_name(props.get("occupant_name_zh"), props.get("occupant_name_en"))
        unit = known_units.get(props.get("unit_id"))
        if not name or not unit or unit["id"] not in node_of:
            continue
        floor = floor_zh[unit["floorId"]]
        label = f"{floor} {name}"
        aliases = [name, label]
        if props.get("occupant_name_en"):
            aliases.append(props["occupant_name_en"])
        if props.get("occupant_name_zh"):
            aliases.append(props["occupant_name_zh"])
        add_place(
            id=f"occupant-{props.get('occupant_id')}-{unit['id']}",
            kind="shop",
            label=label,
            floorId=unit["floorId"],
            nodeId=node_of[unit["id"]],
            unitId=unit["id"],
            aliases=aliases,
            source="landsd-occupant",
            note="名稱來自地政總署室內地圖的佔用點，不是即時商戶狀態。",
        )

    display_units = []
    for unit in units:
        rings = polygon_rings(unit["geom"])
        if not rings:
            continue
        display_units.append(
            {
                "id": unit["id"],
                "floorId": unit["floorId"],
                "category": unit["category"],
                "nameZh": unit["nameZh"],
                "label": unit.get("displayName"),
                "unitNumber": unit["unitNumber"],
                "walkable": unit["category"] in WALK_CATS or unit["category"] in DEST_CATS,
                "rings": rings,
            }
        )

    xs, ys = [], []
    for unit in display_units:
        for ring in unit["rings"]:
            for x, y in ring["exterior"]:
                xs.append(x)
                ys.append(y)
    if not xs:
        raise SystemExit("no drawable units")

    # Deduplicate places that share a label and node, then number repeated names.
    seen_labels = set()
    unique_places = []
    for place in places:
        key = (place["label"], place["nodeId"])
        if key in seen_labels:
            continue
        seen_labels.add(key)
        unique_places.append(place)
    label_counts = {}
    for place in unique_places:
        label_counts[place["label"]] = label_counts.get(place["label"], 0) + 1
    label_seen = {}
    for place in unique_places:
        if label_counts[place["label"]] < 2:
            continue
        label_seen[place["label"]] = label_seen.get(place["label"], 0) + 1
        numbered = f"{place['label']} {label_seen[place['label']]}"
        place["aliases"] = list(dict.fromkeys([*(place.get("aliases") or []), place["label"], numbered]))
        place["label"] = numbered

    address = " ".join(part for part in (sample.get("address_address"), sample.get("address_locality")) if part)
    venue = {
        "venue": {
            "id": venue_id,
            "nameZh": sample.get("venue_name_zh") or sample.get("venue_name_en"),
            "nameEn": sample.get("venue_name_en"),
            "addressZh": address,
            "source": "地政總署三維室內地圖 / Lands Department 3D Indoor Map",
            "sourceUrl": "https://data.gov.hk/tc-data/dataset/hk-landsd-openmap-3d-indoor-map",
            "retrieved": retrieved,
            "attribution": "室內地圖資料來自香港特別行政區政府地政總署，經 DATA.GOV.HK 提供。圖資按「現況」使用，不作準確或完整保證。",
            "graphNote": "地政總署資料沒有附帶室內路徑網。本圖的可走路線由單位相鄰關係，以及上下對齊的升降機、扶手電梯、樓梯和斜道推算，並非官方導航網絡。",
        },
        "geo": {
            "lon0": round(lon0, 7),
            "lat0": round(lat0, 7),
            "metersPerDegLon": round(m_lon, 3),
            "metersPerDegLat": m_lat,
            "snapRadiusM": 220,
        },
        "bounds": {
            "minX": round(min(xs), 2),
            "minY": round(min(ys), 2),
            "maxX": round(max(xs), 2),
            "maxY": round(max(ys), 2),
        },
        "floors": [{"id": f["id"], "labelZh": f["labelZh"], "labelEn": f["labelEn"], "ordinal": f["ordinal"]} for f in floors],
        "outlines": outlines,
        "units": display_units,
        "nodes": nodes,
        "edges": edges,
        "connectors": connectors,
        "places": unique_places,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(venue, ensure_ascii=False, separators=(",", ":")))
    print(
        f"wrote {out_path} floors={len(floors)} units={len(display_units)} nodes={len(nodes)} "
        f"edges={len(edges)} places={len(unique_places)} connectors={len(connectors)}"
    )
    return venue


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--venue-id", required=True)
    parser.add_argument("--raw", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--retrieved", default="2026-12-26")
    args = parser.parse_args()
    build(args.venue_id, Path(args.raw), Path(args.out), args.retrieved)
