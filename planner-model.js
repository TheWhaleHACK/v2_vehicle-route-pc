(() => {
  const minute = 60;
  const hour = 60 * minute;
  const day = 24 * hour;
  const sampleMinutes = 15;
  const dwellSeconds = 35;
  const criteria = {
    fuel: ['litres', 'cost', 'arrival'],
    cost: ['cost', 'litres', 'arrival'],
    arrival: ['arrival', 'cost', 'litres'],
  };

  // Local time (MSK). The values describe a repeatable experiment with a weekday traffic pattern.
  const periods = [
    {until: 7, level: 'quiet'},
    {until: 10, level: 'peak'},
    {until: 16, level: 'daytime'},
    {until: 19, level: 'peak'},
    {until: 22, level: 'daytime'},
    {until: 24, level: 'quiet'},
  ];
  const periodAt = secondsToday => periods.find(({until}) => secondsToday < until * hour);

  // Each pair is [moving speed in km/h, expected full stops per km].
  const traffic = {
    motorway: {quiet: [82, 0], daytime: [81, 0.005], peak: [78, 0.01]},
    highway: {quiet: [68, 0.02], daytime: [63, 0.05], peak: [54, 0.14]},
    local: {quiet: [59, 0.03], daytime: [54, 0.07], peak: [48, 0.15]},
    town: {quiet: [46, 0.16], daytime: [39, 0.45], peak: [30, 0.85]},
  };

  // Coordinates from the saved profiles. Locations and conditions are hypothetical.
  const scenarios = {
    inspection: {
      label: 'Проверка документов ДПС',
      place: 'Подъезд к Бологому',
      start: [34.054231, 57.867760],
      outcomes: {
        quick: {label: 'Обычная проверка · 5 мин', delaySeconds: 5 * minute},
        extra: {label: 'Дополнительная проверка · 20 мин', delaySeconds: 20 * minute},
      },
    },
    speed: {
      label: 'Временный знак ограничения скорости',
      place: 'М‑10 перед Вышним Волочком',
      start: [34.658027, 57.499886],
      end: [34.597029, 57.542606],
      outcomes: {
        moderate: {label: 'Ограничение до 40 км/ч', speedLimit: 40},
        strict: {label: 'Ограничение до 20 км/ч', speedLimit: 20},
      },
    },
    crash: {
      label: 'Затор после ДТП',
      place: 'М‑11 между ПВП 330 и 348 км',
      start: [34.129618, 57.752426],
      outcomes: {
        short: {label: 'Движение восстановили · 15 мин', delaySeconds: 15 * minute},
        long: {label: 'Долгое ожидание · 45 мин', delaySeconds: 45 * minute},
      },
    },
    access: {
      label: 'Ограничение проезда грузовиков',
      place: 'М‑10 в Вышнем Волочке',
      start: [34.528035, 57.594951],
      outcomes: {
        open: {label: 'Грузовик может проехать'},
        closed: {label: 'Проезд для этого грузовика закрыт', blocked: true},
      },
    },
  };

  // Probabilities per imported scenario, based on the opening of the departure window (MSK).
  const offlineEventRules = {
    crash: {fraction: 0.45, peak: 0.55, offPeak: 0.18},
    inspection: {fraction: 0.75, peak: 0.05, offPeak: 0.05},
  };

  const pick = (values, random) => values[Math.floor(random() * values.length)];

  function randomEvents(random = Math.random) {
    const types = Object.keys(scenarios);
    return Array.from({length: 1 + Math.floor(random() * 3)}, () => {
      const scenario = pick(types, random);
      return {scenario, outcome: pick(Object.keys(scenarios[scenario].outcomes), random)};
    });
  }

  function offlineEventIndex(route, [start, end]) {
    if (!route.offline) return -1;
    // Valhalla profiles retain the original shape vertices. Match a directed edge
    // so a nearby parallel road or a crossing does not inherit the same event.
    return route.segments.findIndex((_, index) => {
      const a = route.points[index];
      const b = route.points[index + 1];
      return a[0] === start[0] && a[1] === start[1] && b[0] === end[0] && b[1] === end[1];
    });
  }

  function offlineScenarios(routes) {
    const catalog = {};
    const kilometres = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
    for (const [type, {fraction}] of Object.entries(offlineEventRules)) {
      const sites = [];
      const {label, outcomes} = scenarios[type];
      for (const route of routes) {
        if (sites.some(edge => offlineEventIndex(route, edge) >= 0)) continue;
        const target = route.distanceM * fraction;
        const index = Math.min(route.points.findIndex(point => point[3] >= target), route.segments.length - 1);
        const edge = route.points.slice(index, index + 2);
        sites.push(edge);
        const distance = kilometres.format(edge[0][3] / 1000);
        catalog[`${type}-${route.id}`] = {type, label, outcomes, edge,
          place: `${distance} км от старта («${route.name}»)`};
      }
    }
    return catalog;
  }

  function randomOfflineEvents(catalog, startMinutes, random = Math.random) {
    const peak = periodAt(startMinutes * minute).level === 'peak';
    const selections = [];
    for (const [type, chance] of Object.entries(offlineEventRules)) {
      if (random() >= (peak ? chance.peak : chance.offPeak)) continue;
      const sites = Object.entries(catalog).filter(([, site]) => site.type === type);
      if (!sites.length) continue;
      const [scenario, site] = pick(sites, random);
      selections.push({scenario, outcome: pick(Object.keys(site.outcomes), random)});
    }
    return selections;
  }

  function nearestPoint(points, [lon, lat]) {
    const metresPerDegree = 111320;
    const lonScale = Math.cos(lat * Math.PI / 180) * metresPerDegree;
    let bestIndex = -1;
    let bestDistance = 300 ** 2;
    for (const [i, point] of points.entries()) {
      const distance = ((point[0] - lon) * lonScale) ** 2 + ((point[1] - lat) * metresPerDegree) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  function eventOnRoute(route, event) {
    if (!route.points) return null;
    const {scenario} = event;
    if (scenario.edge) {
      const index = offlineEventIndex(route, scenario.edge);
      return index < 0 ? null : {...event, startIndex: index, endIndex: index};
    }
    const first = nearestPoint(route.points, scenario.start);
    const last = scenario.end ? nearestPoint(route.points, scenario.end) : first;
    if (first < 0 || last < 0 || (scenario.end && first === last)) return null;
    const startIndex = Math.min(first, last);
    const endIndex = Math.max(first, last);
    if (startIndex >= route.segments.length) return null;
    return {...event, startIndex, endIndex};
  }

  function massFromCsv(csv) {
    const [header, firstRow] = csv.trim().split(/\r?\n/);
    const keys = header.split(',');
    const record = firstRow.split(',');
    const vehicleKg = Number(record[keys.indexOf('vehicle_mass_kg')]);
    const payloadKg = Number(record[keys.indexOf('payload_kg')]);
    if (!Number.isFinite(vehicleKg) || vehicleKg <= 0 || !Number.isFinite(payloadKg) || payloadKg < 0) {
      throw new Error('Проверьте массу и груз в данных первой лабораторной.');
    }
    return {vehicleKg, payloadKg, totalKg: vehicleKg + payloadKg};
  }

  function segmentsFromRoute(route) {
    return route.classes.map((road, i) => {
      const a = route.points[i];
      const b = route.points[i + 1];
      const distance = b[3] - a[3];
      if (!(distance > 0) || !traffic[road]) throw new Error('Некорректный дорожный профиль.');
      return {distance, grade: (b[2] - a[2]) / distance, road};
    });
  }

  function simulate(segments, departureMinutes, massKg, events = []) {
    const start = departureMinutes * minute;
    let now = start;
    let speedBefore = 0;
    let litres = 0;
    let stopSeconds = 0;
    let stops = 0;
    const waits = new Map();
    const limits = new Map();
    const selected = Array.isArray(events) ? events : events ? [events] : [];
    for (const {outcome, startIndex, endIndex} of selected) {
      if (outcome.delaySeconds) {
        const wait = waits.get(startIndex) ?? {seconds: 0, count: 0};
        wait.seconds += outcome.delaySeconds;
        wait.count++;
        waits.set(startIndex, wait);
      }
      if (outcome.speedLimit) {
        for (let index = startIndex; index < endIndex; index++) {
          limits.set(index, Math.min(limits.get(index) ?? Infinity, outcome.speedLimit));
        }
      }
    }

    for (const [index, segment] of segments.entries()) {
      const wait = waits.get(index);
      if (wait) {
        now += wait.seconds;
        stopSeconds += wait.seconds;
        litres += VehicleModel.idleFuel(wait.seconds);
        stops += wait.count;
        speedBefore = 0;
      }
      const speedLimit = limits.get(index) ?? Infinity;
      let remaining = segment.distance;
      while (remaining > 0) {
        const today = Math.floor(now / day) * day;
        const period = periodAt(now - today);
        const nextPeriod = today + period.until * hour;
        const [trafficSpeed, stopsPerKm] = traffic[segment.road][period.level];
        const speed = Math.min(trafficSpeed, speedLimit);
        const secondsPerMetre = 3.6 / speed + stopsPerKm * dwellSeconds / 1000;
        const available = (nextPeriod - now) / secondsPerMetre;
        const distance = Math.min(available, remaining);
        const expectedStops = stopsPerKm * distance / 1000;
        const waiting = expectedStops * dwellSeconds;
        const moving = VehicleModel.movingSegment(distance, segment.grade, speed, massKg);

        litres += moving.litres + VehicleModel.idleFuel(waiting)
          + VehicleModel.accelerationFuel(speedBefore, speed, massKg)
          + expectedStops * VehicleModel.accelerationFuel(0, speed, massKg);
        stopSeconds += waiting;
        stops += expectedStops;
        speedBefore = speed;
        now = available <= remaining ? nextPeriod : now + moving.seconds + waiting;
        remaining -= distance;
      }
    }
    return {arrival: now, seconds: now - start, litres, stopSeconds, stops};
  }

  function compare(a, b, criterion) {
    for (const key of criteria[criterion]) {
      const difference = a[key] - b[key];
      if (Math.abs(difference) > 1e-8) return difference;
    }
    return a.departure - b.departure;
  }

  function bestBy(candidates, criterion) {
    return candidates.reduce((best, candidate) =>
      !best || compare(candidate, best, criterion) < 0 ? candidate : best, undefined);
  }

  function calculateTrip(route, departure, options, events) {
    const toll = options.tolls[route.id];
    const candidate = {route, departure, toll, fuelPrice: options.fuelPrice};
    if (events?.some(event => event.outcome.blocked)) return {...candidate, blocked: true, feasible: false};
    const trip = simulate(route.segments, departure, options.massKg, events);
    return {...candidate, ...trip, cost: trip.litres * options.fuelPrice + toll,
      feasible: options.deadline === null || trip.arrival <= options.deadline * minute};
  }

  function evaluate(routes, options, eventCatalog = scenarios) {
    const departures = [];
    for (let time = options.start; time <= options.end; time += sampleMinutes) departures.push(time);
    if (departures.at(-1) !== options.end) departures.push(options.end);

    const selections = options.events ?? [{scenario: options.scenario, outcome: options.outcome}];
    const events = [];
    for (const selection of selections) {
      const scenario = eventCatalog[selection.scenario];
      const outcome = scenario?.outcomes?.[selection.outcome];
      if (outcome) events.push({scenario, outcome, number: events.length + 1});
    }
    const results = routes.map(route => {
      const routeEvents = events.map(event => eventOnRoute(route, event)).filter(Boolean);
      const baseline = departures.map(departure => calculateTrip(route, departure, options));
      const changesTrip = routeEvents.some(({outcome}) => outcome.blocked || outcome.delaySeconds || outcome.speedLimit);
      const candidates = changesTrip ? baseline.map(base =>
        ({...calculateTrip(route, base.departure, options, routeEvents), baseline: base})) : baseline;
      const earliest = bestBy(candidates.filter(candidate => !candidate.blocked), 'arrival');
      const best = bestBy(candidates.filter(candidate => candidate.feasible), options.criterion) ?? earliest ?? candidates[0];
      return {route, events: routeEvents, candidates, earliest, best,
        baselineBest: bestBy(baseline.filter(candidate => candidate.feasible), options.criterion)};
    });

    const winner = bestBy(results.map(result => result.best).filter(candidate => candidate.feasible), options.criterion);
    const earliest = bestBy(results.map(result => result.earliest).filter(Boolean), 'arrival');
    const baselineWinner = bestBy(results.map(result => result.baselineBest).filter(Boolean), options.criterion);
    return {results, winner, earliest, baselineWinner, events,
      count: departures.length * routes.length};
  }

  globalThis.PlannerModel = Object.freeze({massFromCsv, segmentsFromRoute, nearestPoint, simulate, evaluate,
    traffic, periods, dwellSeconds, scenarios, randomEvents, offlineScenarios, randomOfflineEvents});
})();
