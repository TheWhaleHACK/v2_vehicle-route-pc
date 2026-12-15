#!/usr/bin/env python3
"""Prepare the planner's offline OSM/SRTM profiles without replacing lab 1 data."""

from bisect import bisect_right
from datetime import date
import json
import time

from generate_real_data import BOLOGOYE, ROOT, TORZHOK, elevations, fetch_json, haversine, resample, smooth


VYSHNY_VOLOCHYOK = (34.529288, 57.594444)  # M-10, Yamskaya Street
KUZHENKINO = (33.955606, 57.774434)  # 28A-0150
ROUTES = {
    'm10': [TORZHOK, VYSHNY_VOLOCHYOK, KUZHENKINO, BOLOGOYE],
    'mixed': [TORZHOK, VYSHNY_VOLOCHYOK, BOLOGOYE],
    'm11': [TORZHOK, BOLOGOYE],
}


def road_class(step, speed_kmh):
    ref = step.get('ref')
    if ref == 'М-11' and step['name'] == '«Нева»':
        return 'motorway'
    if speed_kmh <= 57:
        return 'town'
    return 'highway' if ref == 'М-10' else 'local'


def prepare_route(key, waypoints):
    coords = ';'.join(f'{lon},{lat}' for lon, lat in waypoints)
    query = (f'https://routing.openstreetmap.de/routed-car/route/v1/driving/{coords}'
             '?overview=full&steps=true&geometries=geojson&annotations=speed')
    response = fetch_json(query)
    route = response['routes'][0]
    line = route['geometry']['coordinates']
    edges = []
    motorway_distance = 0
    for leg in route['legs']:
        speeds = leg['annotation']['speed']
        offset = 0
        for step in leg['steps']:
            geometry = step['geometry']['coordinates']
            if step['distance'] <= 0:
                continue
            for a, b in zip(geometry, geometry[1:]):
                edges.append((a, b, road_class(step, speeds[offset] * 3.6)))
                offset += 1
            if road_class(step, 65) == 'motorway':
                motorway_distance += step['distance']
        if offset != len(speeds):
            raise ValueError(f'OSRM step and speed geometry differ for {key}')

    if len(line) != len(edges) + 1 or any(a != line[i] or b != line[i + 1] for i, (a, b, _) in enumerate(edges)):
        raise ValueError(f'OSRM step and full geometry differ for {key}')
    expected_motorway_min_km, expected_motorway_max_km = {'m10': (0, 0), 'mixed': (15, 25), 'm11': (85, 95)}[key]
    if not expected_motorway_min_km <= motorway_distance / 1000 <= expected_motorway_max_km:
        raise ValueError(f'Unexpected motorway length for {key}: {motorway_distance} m')

    cumulative = [0]
    for a, b, _ in edges:
        cumulative.append(cumulative[-1] + haversine(a, b))
    scale = route['distance'] / cumulative[-1]
    points = resample(line, step=250 / scale)
    raw_heights = elevations(points)
    heights = smooth(raw_heights)
    samples = [[round(p['longitude_deg'], 6), round(p['latitude_deg'], 6), round(h, 2),
                round(p['distance_m'] * scale, 2)] for p, h in zip(points, heights)]
    classes = []
    for a, b in zip(points, points[1:]):
        midpoint = (a['distance_m'] + b['distance_m']) / 2
        classes.append(edges[bisect_right(cumulative, midpoint) - 1][2])
    return {'id': key, 'source': query, 'distanceM': route['distance'],
            'motorwayM': round(motorway_distance, 1), 'points': samples, 'classes': classes}


def main():
    routes = []
    for key, waypoints in ROUTES.items():
        if routes:
            time.sleep(1.15)
        print(f'OSRM/SRTM: {key}', flush=True)
        routes.append(prepare_route(key, waypoints))
    data = {'preparedDate': date.today().isoformat(), 'sampleStepM': 250, 'routes': routes}
    output = ROOT / 'data' / 'planner-data.js'
    output.write_text('globalThis.PLANNER_DATA = ' + json.dumps(data, separators=(',', ':')) + ';\n', encoding='utf-8')


if __name__ == '__main__':
    main()
