"""Build a local Valhalla graph and export route profiles for planner.html."""

import argparse
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid


ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / ".offline-runtime"
PACKAGES = RUNTIME / "python-libs"
DEFAULT_CACHE = RUNTIME / "maps"
OUTPUT_DIR = ROOT / "data" / "offline-routes"
PLACE_TYPES = {"city", "town", "village", "hamlet", "suburb", "municipality"}

if PACKAGES.is_dir():
    sys.path.insert(0, str(PACKAGES))


def json_file(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_atomic(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}")
    try:
        temporary.write_text(text, encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def place_key(text):
    return " ".join(text.casefold().replace("ё", "е").split())


def index_places(paths):
    import osmium

    places = {}
    for path in paths:
        nodes = osmium.FileProcessor(str(path), osmium.osm.NODE)
        nodes.with_filter(osmium.filter.KeyFilter("place"))
        for node in nodes:
            tags = node.tags
            kind = tags.get("place")
            name = tags.get("name:ru") or tags.get("name")
            if kind not in PLACE_TYPES or not name or not node.location.valid():
                continue
            names = [tags.get(key) for key in ("name", "name:en", "official_name", "short_name")]
            places[node.id] = {
                "id": node.id, "name": name, "kind": kind, "lat": node.location.lat,
                "lon": node.location.lon, "aliases": sorted({item for item in names if item and item != name}),
            }
    return sorted(places.values(), key=lambda place: (place_key(place["name"]), place["id"]))


def graph_folder(cache):
    try:
        name = json_file(cache / "active.json")["graph"]
        if not isinstance(name, str) or not name.startswith("map-") or Path(name).name != name:
            raise ValueError("Invalid graph folder")
        graph = cache / name
        if (graph / "places.json").is_file() and (graph / "config.json").is_file() and (graph / "tiles").is_dir():
            return graph
    except (OSError, ValueError, KeyError, TypeError):
        pass
    raise ValueError("Сначала подготовьте дорожную сеть из файлов .osm.pbf.")


def worker(folder, *arguments):
    # Native Windows libraries open relative paths even when the project path contains Cyrillic.
    command = [sys.executable, "-B", str(Path(__file__).resolve()), *arguments]
    return subprocess.run(command, cwd=folder, capture_output=True, encoding="utf-8",
                          env=dict(os.environ, PYTHONIOENCODING="utf-8"))


def run_builder(command, folder, environment, report):
    phases = [
        ("Parsing ways", "Читаю дороги и ограничения проезда."),
        ("Parsing nodes", "Связываю дороги и перекрёстки."),
        (" tiles with ", "Собираю участки дорожного графа."),
        ("Enhancing local graph", "Уточняю свойства дорог."),
        ("HierarchyBuilder", "Строю уровни графа для дальних маршрутов."),
        ("Validating, finishing", "Проверяю готовую дорожную сеть."),
    ]
    log_path = folder / "build.log"
    latest = -1
    with log_path.open("wb") as output:
        with subprocess.Popen(command, cwd=folder, env=environment, stdout=output, stderr=subprocess.STDOUT) as process:
            with log_path.open(encoding="utf-8", errors="replace") as log:
                while True:
                    lines = log.read()
                    reached = [index for index, (tag, _) in enumerate(phases) if tag in lines]
                    phase = max(reached, default=latest)
                    if phase > latest:
                        latest = phase
                        report(phases[phase][1])
                    try:
                        return process.wait(timeout=2)
                    except subprocess.TimeoutExpired:
                        continue


def build_graph(cache, inputs, report):
    import valhalla

    paths = list(dict.fromkeys(Path(path).resolve(strict=True) for path in inputs))
    for path in paths:
        if not path.name.lower().endswith(".osm.pbf") or not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"Нужен непустой файл .osm.pbf — {path.name}")
    if not paths:
        raise ValueError("Выберите хотя бы один файл .osm.pbf.")

    sources = [{"path": str(path), "size": path.stat().st_size, "modified": path.stat().st_mtime_ns} for path in paths]
    try:
        previous = graph_folder(cache)
        old_sources = json_file(previous / "sources.json")
        if sorted(old_sources, key=lambda source: source["path"]) == sorted(sources, key=lambda source: source["path"]):
            report("Открываю уже подготовленную сеть.")
            return previous
    except (OSError, ValueError):
        pass

    cache.mkdir(parents=True, exist_ok=True)
    folder = cache / f"map-{uuid.uuid4().hex[:12]}"
    folder.mkdir()
    staged = []
    try:
        for index, path in enumerate(paths):
            local = folder / f"source-{index}.osm.pbf"
            staged.append(local)
            try:
                os.link(path, local)
            except OSError:
                report(f"Копирую {path.name} для подготовки сети.")
                shutil.copyfile(path, local)

        report("Читаю названия населённых пунктов из OpenStreetMap.")
        indexed = worker(folder, "_index", *(path.name for path in staged))
        if indexed.returncode:
            raise RuntimeError(indexed.stderr.strip() or "Не удалось прочитать файл OpenStreetMap.")

        config = valhalla.get_config(tile_dir="", tile_extract="", verbose=False)
        mjolnir = config["mjolnir"]
        mjolnir.pop("tile_extract", None)
        mjolnir["tile_dir"] = "tiles"
        config["logging"]["type"] = "std_out"
        mjolnir["concurrency"] = max(1, min(4, os.cpu_count() or 1))
        mjolnir.setdefault("data_processing", {})["use_admin_db"] = False
        limits = config["service_limits"]
        limits["truck"]["max_distance"] = 8_000_000
        write_atomic(folder / "config.json", json.dumps(config, ensure_ascii=False))

        report("Строю дорожную сеть. Крупные выгрузки обрабатываются несколько минут.")
        package = Path(valhalla.__file__).resolve().parent
        engine = package / "bin" / ("valhalla_build_tiles.exe" if os.name == "nt" else "valhalla_build_tiles")
        environment = dict(os.environ, PATH=str(package.parent / "pyvalhalla.libs") + os.pathsep + os.environ.get("PATH", ""))
        command = [str(engine), "-c", "config.json", *(path.name for path in staged)]
        if run_builder(command, folder, environment, report):
            raise RuntimeError(f"Valhalla не смогла построить сеть. Журнал — {folder / 'build.log'}")
        if not any((folder / "tiles").rglob("*.gph")):
            raise RuntimeError(f"В выбранной выгрузке не найдено дорог для расчёта. Журнал — {folder / 'build.log'}")
        config["logging"]["type"] = ""
        write_atomic(folder / "config.json", json.dumps(config, ensure_ascii=False))
        write_atomic(folder / "sources.json", json.dumps(sources, ensure_ascii=False))
        write_atomic(cache / "active.json", json.dumps({"graph": folder.name}))
        return folder
    finally:
        for path in staged:
            path.unlink(missing_ok=True)


def resolve_place(places, query):
    if query.isdecimal():
        match = next((place for place in places if place["id"] == int(query)), None)
        if match:
            return match
    key = place_key(query)
    candidates = [place for place in places if key in {place_key(name) for name in [place["name"], *place["aliases"]]}]
    if len(candidates) == 1:
        return candidates[0]
    if not candidates:
        raise ValueError(f"«{query}» не найден в выбранных файлах.")
    city = [place for place in candidates if place["kind"] == "city"]
    if len(city) == 1:
        return city[0]
    choices = ", ".join(f"{p['name']} ({p['id']}, {p['lat']:.3f}, {p['lon']:.3f})" for p in candidates[:8])
    raise ValueError(f"Уточните населённый пункт «{query}» по координатам или ID — {choices}")


def decode_shape(encoded):
    longitude = latitude = value = shift = 0
    deltas = []
    points = []
    for char in encoded:
        byte = ord(char) - 63
        value |= (byte & 31) << shift
        if byte & 32:
            shift += 5
            continue
        deltas.append(~(value >> 1) if value & 1 else value >> 1)
        if len(deltas) == 2:
            latitude += deltas[0]
            longitude += deltas[1]
            points.append((longitude / 1e6, latitude / 1e6))
            deltas.clear()
        value = shift = 0
    if len(points) < 2 or deltas or shift:
        raise ValueError("Valhalla вернула неполную геометрию маршрута.")
    return points


def distance_m(a, b):
    lon_a, lat_a = map(math.radians, a)
    lon_b, lat_b = map(math.radians, b)
    h = math.sin((lat_b - lat_a) / 2) ** 2 + math.cos(lat_a) * math.cos(lat_b) * math.sin((lon_b - lon_a) / 2) ** 2
    return 12_742_000 * math.asin(math.sqrt(min(1, h)))


def sampled_profile(geometry, classes, length_m):
    points = [[*geometry[0], 0, 0]]
    road_classes = []
    distance = 0
    for index, (a, b) in enumerate(zip(geometry, geometry[1:])):
        increment = distance_m(a, b)
        if increment > 0:
            distance += increment
            points.append([*b, 0, distance])
            road_classes.append(classes[index])
    if not distance:
        raise ValueError("Длина найденной дороги равна нулю.")
    # Keep the engine's total length while retaining every bend of the trace.
    for point in points:
        point[3] *= length_m / distance
    points[-1][3] = length_m
    return points, road_classes


def classify_maneuvers(leg, count):
    classes = ["local"] * count
    for step in leg["maneuvers"]:
        start = step["begin_shape_index"]
        end = step["end_shape_index"]
        speed = 3600 * step["length"] / max(1, step["time"])
        if step.get("highway"):
            road = "motorway"
        elif speed >= 58:
            road = "highway"
        else:
            road = "local" if speed >= 45 else "town"
        classes[start:end] = [road] * (end - start)
    return classes


def profile_from_trip(trip):
    leg = trip["legs"][0]
    summary = trip["summary"]
    length = summary["length"] * 1000
    if length <= 0:
        raise ValueError("Valhalla не вернула длину маршрута.")
    geometry = decode_shape(leg["shape"])
    classes = classify_maneuvers(leg, len(geometry) - 1)
    points, classes = sampled_profile(geometry, classes, length)
    return {
        "points": points, "classes": classes, "distanceM": length,
        "hasToll": bool(summary.get("has_toll")), "classSource": "maneuvers",
    }


def distinct_route(profile, existing):
    # Ignore tiny detours near the endpoints, using coarse points spread along the road.
    def cells(route):
        points = route["points"]
        step = max(1, len(points) // 4000)
        return {(round(lon, 2), round(lat, 2)) for lon, lat, _, _ in points[::step]}

    candidate = cells(profile)
    for other in existing:
        a = cells(other)
        if len(candidate & a) / max(1, len(candidate | a)) >= 0.96:
            return False
    return True


def find_routes(actor, origin, destination):
    locations = [{key: place[key] for key in ("lat", "lon")} for place in (origin, destination)]
    base = {"costing": "truck", "costing_options": {"truck": {"weight": 14}}}
    profiles = []
    primary = actor.route({"locations": locations, "units": "kilometers", "alternates": 2, **base})
    trips = [primary["trip"], *(item["trip"] for item in primary.get("alternates", []))]
    for trip in trips:
        profile = profile_from_trip(trip)
        if not profiles or distinct_route(profile, profiles):
            profile["name"] = "Основной маршрут" if not profiles else f"Альтернатива {len(profiles)}"
            profiles.append(profile)

    for label, preference in [("С приоритетом бесплатных дорог", {"use_tolls": 0}),
                              ("С приоритетом расстояния", {"use_distance": 0.65}),
                              ("С меньшим приоритетом автомагистралей", {"use_highways": 0.2})]:
        if len(profiles) >= 3:
            break
        costing = {"costing": "truck", "costing_options": {"truck": {"weight": 14, **preference}}}
        try:
            response = actor.route({"locations": locations, "units": "kilometers", **costing})
            candidate = profile_from_trip(response["trip"])
        except (ValueError, RuntimeError, KeyError):
            continue
        if distinct_route(candidate, profiles):
            candidate["name"] = label
            profiles.append(candidate)
    return profiles


def local_route(origin, destination):
    from valhalla import Actor

    places = json_file(Path("places.json"))
    start = resolve_place(places, origin)
    end = resolve_place(places, destination)
    if start["id"] == end["id"]:
        raise ValueError("Выберите разные пункты отправления и прибытия.")
    actor = Actor("config.json")
    try:
        routes = find_routes(actor, start, end)
    except RuntimeError as error:
        raise RuntimeError(f"Маршрут по загруженной сети не найден — {error}") from error
    return {"version": 1, "from": start, "to": end, "routes": routes}


def route_from_graph(graph, origin, destination):
    result = worker(graph, "_route", origin, destination)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or f"Локальный движок завершился с кодом {result.returncode}.")
    return json.loads(result.stdout)


def export_routes(path, bundle):
    write_atomic(path, "globalThis.OFFLINE_ROUTES = " + json.dumps(bundle, ensure_ascii=True, separators=(",", ":")) + ";\n")


def route_path(bundle):
    pair = "-".join(str(bundle[side]["id"]).replace("-", "n") for side in ("from", "to"))
    return OUTPUT_DIR / f"{pair}.js"


def main():
    if len(sys.argv) > 1 and sys.argv[1] in {"_index", "_route"}:
        try:
            if sys.argv[1] == "_index":
                places = index_places([Path(name) for name in sys.argv[2:]])
                if not places:
                    raise ValueError("В выбранных файлах не найдено населённых пунктов с названиями.")
                write_atomic(Path("places.json"), json.dumps(places, ensure_ascii=False))
            else:
                print(json.dumps(local_route(*sys.argv[2:]), ensure_ascii=True))
        except (ImportError, OSError, RuntimeError, ValueError) as error:
            print(str(error), file=sys.stderr)
            return 1
        return 0

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    commands = parser.add_subparsers(dest="command", required=True)
    build = commands.add_parser("build")
    build.add_argument("files", nargs="+", type=Path)
    route = commands.add_parser("route")
    route.add_argument("origin")
    route.add_argument("destination")
    route.add_argument("--output", type=Path)
    commands.add_parser("desktop")
    args = parser.parse_args()
    try:
        if args.command == "build":
            graph = build_graph(args.cache.resolve(), args.files, lambda text: print(text, flush=True))
            print(graph)
        elif args.command == "route":
            bundle = route_from_graph(graph_folder(args.cache.resolve()), args.origin, args.destination)
            path = args.output or route_path(bundle)
            export_routes(path, bundle)
            for item in bundle["routes"]:
                print(f"{item['name']} · {item['distanceM'] / 1000:.1f} км")
            print(path.resolve())
        else:
            from offline_desktop import start
            start(args.cache.resolve())
    except (ImportError, OSError, RuntimeError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
