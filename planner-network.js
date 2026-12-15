(() => {
  const builtInPlaces = [
    {name: 'Торжок', point: [34.962111, 57.043441]},
    {name: 'Вышний Волочёк', point: [34.529288, 57.594444]},
    {name: 'Куженкино', point: [33.955606, 57.774434]},
    {name: 'Бологое', point: [34.078677, 57.878857]},
  ];
  const routeInfo = {
    m10: {name: 'М‑10', color: '#6bdbcf', path: 'Через Вышний Волочёк и Куженкино по М‑10 и 28А‑0150'},
    mixed: {name: 'Смешанный', color: '#ffc786', path: 'М‑10 через Вышний Волочёк, затем М‑11 от ПВП 330 до ПВП 348'},
    m11: {name: 'М‑11', color: '#c9fa68', path: 'М‑10 до въезда на М‑11, затем М‑11 от ПВП 258 до ПВП 348'},
  };
  const roadNames = {
    highway: 'Трасса',
    motorway: 'Автомагистраль',
    local: 'Местная дорога',
    town: 'Городские участки',
  };
  const manualColors = ['#9ec3ff', '#f4a8d1', '#cab9ff', '#f4dc87'];
  const storagePrefix = 'vehicle-route-planner.manual-route.v1:';
  const cleanName = name => name.trim().replace(/\s+/g, ' ');
  const placeKey = name => cleanName(name).toLocaleLowerCase('ru-RU').replaceAll('ё', 'е');
  const defaultFrom = placeKey(builtInPlaces[0].name);
  const defaultTo = placeKey(builtInPlaces.at(-1).name);

  function places(manualRoutes, offline) {
    const list = new Map(builtInPlaces.map(place => [placeKey(place.name), place]));
    for (const place of offline?.places ?? []) {
      if (!list.has(placeKey(place.name))) list.set(placeKey(place.name), place);
    }
    for (const {from, to} of manualRoutes) {
      for (const name of [from, to]) {
        const key = placeKey(name);
        if (!list.has(key)) list.set(key, {name});
      }
    }
    return list;
  }

  function offlineProfiles(bundle) {
    if (bundle?.version !== 1 || !bundle.routes?.length || !bundle.from?.name || !bundle.to?.name) {
      throw new Error('В локальном файле нет готовых маршрутов OpenStreetMap.');
    }
    const sameName = placeKey(bundle.from.name) === placeKey(bundle.to.name);
    const ends = [bundle.from, bundle.to].map(place => ({
      name: sameName ? `${place.name} (${place.id})` : place.name,
      point: [place.lon, place.lat],
    }));
    const routes = bundle.routes.map((route, index) => ({
      ...route, id: `osm-${index}`, color: ['#9ec3ff', '#f4a8d1', '#cab9ff'][index % 3],
      offline: true, via: [], toll: 0, path: 'OpenStreetMap · офлайн-маршрут для грузовика',
      segments: PlannerModel.segmentsFromRoute(route),
    }));
    return {from: placeKey(ends[0].name), to: placeKey(ends[1].name), places: ends, routes,
      scenarios: PlannerModel.offlineScenarios(routes)};
  }

  function savedProfiles(source) {
    return source.map(route => {
      const positions = new Map(builtInPlaces.map(place =>
        [placeKey(place.name), PlannerModel.nearestPoint(route.points, place.point)]));
      return {...route, ...routeInfo[route.id], positions};
    });
  }

  function sliceProfile(route, from, to) {
    const start = route.positions.get(from);
    const end = route.positions.get(to);
    if (start === undefined || end === undefined || start < 0 || end < 0 || start === end) return null;
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    const points = route.points.slice(low, high + 1);
    const classes = route.classes.slice(low, high);
    if (start > end) {
      points.reverse();
      classes.reverse();
    }
    const full = low === 0 && high === route.points.length - 1;
    const originM = points[0][3];
    const profile = points.map(([lon, lat, height, distance]) => [lon, lat, height, Math.abs(distance - originM)]);
    const motorwayM = full ? route.motorwayM : classes.reduce((total, road, index) =>
      total + (road === 'motorway' ? profile[index + 1][3] - profile[index][3] : 0), 0);
    const via = builtInPlaces.filter(({name}) => {
      const index = route.positions.get(placeKey(name));
      return index > low && index < high;
    });
    const path = full && start < end ? route.path : `Участок сохранённого маршрута «${route.name}»`;
    return {id: route.id, name: route.name, color: route.color, path, via, points: profile,
      distanceM: profile.at(-1)[3], motorwayM, tollKey: motorwayM > 0 ? route.id : null,
      segments: PlannerModel.segmentsFromRoute({points: profile, classes})};
  }

  function sameGeometry(a, b) {
    return a.points.length === b.points.length && a.points.every(([lon, lat], index) =>
      Math.abs(lon - b.points[index][0]) < 0.0005 && Math.abs(lat - b.points[index][1]) < 0.0005);
  }

  function routesBetween(profiles, manualRoutes, from, to, offline) {
    if (from === to) return [];
    const routes = [];
    for (const profile of profiles) {
      const route = sliceProfile(profile, from, to);
      if (route && !routes.some(existing => sameGeometry(existing, route))) routes.push(route);
    }
    if (offline?.from === from && offline.to === to) routes.push(...offline.routes);
    for (const [index, entry] of manualRoutes.entries()) {
      const a = placeKey(entry.from);
      const b = placeKey(entry.to);
      if (!((a === from && b === to) || (a === to && b === from))) continue;
      const distance = entry.distanceKm * 1000;
      routes.push({id: `manual-${index}`, name: entry.name, color: manualColors[index % manualColors.length],
        manual: true, distanceM: distance, toll: entry.toll, path: `Ручной профиль · ${roadNames[entry.road]}`,
        segments: [{distance, grade: 0, road: entry.road}]});
    }
    return routes;
  }

  function manualRoute(input, manualRoutes) {
    const catalog = places(manualRoutes);
    const from = cleanName(input.from);
    const to = cleanName(input.to);
    const a = placeKey(from);
    const b = placeKey(to);
    const name = cleanName(input.name);
    if (!from || !to || from.length > 60 || to.length > 60) throw new Error('Введите названия обоих пунктов, до 60 символов каждое.');
    if (a === b) throw new Error('Пункты отправления и прибытия должны различаться.');
    if (!name || name.length > 60) throw new Error('Укажите название маршрута длиной до 60 символов.');
    if (!Number.isFinite(input.distanceKm) || input.distanceKm < 0.01 || input.distanceKm > 50000) {
      throw new Error('Введите расстояние по дороге от 0,01 до 50 000 км.');
    }
    if (!Object.hasOwn(roadNames, input.road) || !Number.isFinite(input.toll) || input.toll < 0 || input.toll > 1000000) {
      throw new Error('Проверьте тип дороги и стоимость проезда.');
    }
    const duplicate = manualRoutes.some(entry => placeKey(entry.name) === placeKey(name) &&
      ((placeKey(entry.from) === a && placeKey(entry.to) === b) || (placeKey(entry.from) === b && placeKey(entry.to) === a)));
    if (duplicate) throw new Error('Маршрут с таким названием уже есть для этой пары. Укажите другое название.');
    return {from: catalog.get(a)?.name ?? from, to: catalog.get(b)?.name ?? to, name,
      distanceKm: input.distanceKm, road: input.road, toll: input.toll};
  }

  function loadRoutes() {
    const routes = [];
    try {
      for (const key of Object.keys(localStorage).filter(key => key.startsWith(storagePrefix)).sort()) {
        try {
          routes.push(manualRoute(JSON.parse(localStorage.getItem(key)), routes));
        } catch {
          // Keep the usable entries if an old or edited record is invalid.
        }
      }
    } catch {
      // Route creation remains available when the browser denies storage access.
    }
    return routes;
  }

  function saveRoute(route) {
    const pair = [placeKey(route.from), placeKey(route.to)].sort();
    const identity = JSON.stringify([...pair, placeKey(route.name)]);
    const key = storagePrefix + identity;
    const stored = localStorage.getItem(key);
    if (stored !== null) return {route: manualRoute(JSON.parse(stored), []), existing: true};
    localStorage.setItem(key, JSON.stringify(route));
    return {route, existing: false};
  }

  globalThis.PlannerNetwork = Object.freeze({defaultFrom, defaultTo, placeKey, places, savedProfiles,
    offlineProfiles, routesBetween, roadNames, manualRoute, loadRoutes, saveRoute});
})();
