(() => {
  const byId = id => document.getElementById(id);
  const form = byId('trip-form');
  const field = name => form.elements.namedItem(name);
  const manualForm = byId('manual-form');
  const manualField = name => manualForm.elements.namedItem(name);
  const eventList = byId('event-list');
  const eventStatus = byId('event-status');
  const randomButton = byId('random-events');
  const decimalFormat = new Intl.NumberFormat('ru-RU', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const wholeFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0});
  const massFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 3});
  const minutesFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
  const signedMinutes = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1, signDisplay: 'exceptZero'});
  const signedRubles = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0, signDisplay: 'exceptZero'});
  const criteriaLabels = {fuel: 'Минимум топлива', cost: 'Минимум прямых затрат', arrival: 'Самое раннее прибытие'};
  const disadvantages = {
    fuel: ['litres', difference => `Расход выше на ${decimalFormat.format(difference)} л.`],
    cost: ['cost', difference => `Дороже на ${wholeFormat.format(difference)} ₽.`],
    arrival: ['arrival', difference => `Прибытие позже на ${minutesFormat.format(difference / 60)} мин.`],
  };
  const metrics = {
    litres: {scale: 1, unit: 'л', format: value => decimalFormat.format(value)},
    seconds: {scale: 1 / 60, unit: 'мин', format: value => decimalFormat.format(value)},
    cost: {scale: 1, unit: '₽', format: value => wholeFormat.format(value)},
  };
  const {defaultFrom, defaultTo} = PlannerNetwork;
  const defaults = {start: 360, end: 600, deadline: null, fuelPrice: 75, tolls: {m10: 0, mixed: 220, m11: 990},
    from: defaultFrom, to: defaultTo};
  let profiles;
  let offline;
  let manualRoutes;
  let places;
  let direction;
  let routes;
  let mass;
  let projection;
  let evaluation;
  let eventCatalog = PlannerModel.scenarios;

  function svg(tag, attributes, container, value) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, attr] of Object.entries(attributes)) node.setAttribute(key, attr);
    if (value !== undefined) node.textContent = value;
    container.append(node);
    return node;
  }

  function html(tag, value, container, className) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (className) node.className = className;
    container.append(node);
    return node;
  }

  function clock(seconds, withSeconds = false) {
    const total = Math.round(seconds);
    const days = Math.floor(total / 86400);
    const parts = [Math.floor(total / 3600) % 24, Math.floor(total / 60) % 60];
    if (withSeconds) parts.push(total % 60);
    return parts.map(value => String(value).padStart(2, '0')).join(':') + (days ? ` (+${days} д.)` : '');
  }

  function duration(seconds) {
    const minutes = Math.round(seconds / 60);
    return `${Math.floor(minutes / 60)} ч ${String(minutes % 60).padStart(2, '0')} мин`;
  }

  function timeInMinutes(input) {
    if (!input) return null;
    const [hours, minutes] = input.split(':').map(Number);
    return hours * 60 + minutes;
  }

  function fitMap(geographicRoutes) {
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    for (const {points} of geographicRoutes) {
      for (const [lon, lat] of points) {
        minLon = Math.min(minLon, lon);
        minLat = Math.min(minLat, lat);
        maxLon = Math.max(maxLon, lon);
        maxLat = Math.max(maxLat, lat);
      }
    }
    const cos = Math.cos((minLat + maxLat) / 2 * Math.PI / 180);
    const scale = Math.min(460 / ((maxLon - minLon) * cos), 295 / (maxLat - minLat));
    const centreLon = (minLon + maxLon) / 2;
    const centreLat = (minLat + maxLat) / 2;
    return ([lon, lat]) => [325 + (lon - centreLon) * cos * scale, 180 - (lat - centreLat) * scale];
  }

  function showRoute(id) {
    const map = byId('route-map');
    map.replaceChildren();
    const active = routes.find(route => route.id === id);
    map.setAttribute('aria-label', `Схема маршрута ${direction.from} — ${direction.to}`);
    byId('map-sources').hidden = active.manual === true;
    byId('srtm-source').hidden = active.offline === true;
    for (const button of byId('route-switcher').children) button.setAttribute('aria-pressed', button.dataset.route === id);
    const distance = `${decimalFormat.format(active.distanceM / 1000)} км`;
    if (active.manual) {
      svg('line', {x1: 90, x2: 560, y1: 180, y2: 180, stroke: active.color, 'stroke-width': 4,
        'stroke-dasharray': '9 6'}, map);
      for (const [x, y, label, align] of [[90, 150, direction.from, 'start'], [560, 220, direction.to, 'end']]) {
        svg('circle', {cx: x, cy: 180, r: 7, fill: active.color, stroke: '#142835', 'stroke-width': 2}, map);
        const caption = label.length > 34 ? `${label.slice(0, 33)}…` : label;
        svg('text', {x, y, class: 'map-place', 'text-anchor': align}, map, caption);
      }
      svg('text', {x: 325, y: 223, class: 'map-place secondary-place', 'text-anchor': 'middle'}, map, distance);
      byId('route-caption').textContent = `${active.path} · условная схема по заданному расстоянию`;
      return;
    }

    for (let x = 25; x < 650; x += 50) svg('line', {x1: x, x2: x, y1: 0, y2: 360, class: 'map-grid'}, map);
    for (let y = 30; y < 360; y += 50) svg('line', {x1: 0, x2: 650, y1: y, y2: y, class: 'map-grid'}, map);
    svg('text', {x: 619, y: 33, class: 'map-north', 'text-anchor': 'middle'}, map, '▲ С');

    const geographicRoutes = routes.filter(route => !route.manual);
    for (const route of [...geographicRoutes.filter(route => route !== active), active]) {
      const on = route === active;
      const attrs = {points: route.points.map(point => projection(point).map(value => value.toFixed(2)).join(',')).join(' '),
        fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round'};
      if (on) svg('polyline', {...attrs, stroke: '#0b1b25', 'stroke-width': 7}, map);
      svg('polyline', {...attrs, stroke: route.color, 'stroke-width': on ? 4 : 2.5, opacity: on ? 1 : 0.58}, map);
    }

    const via = new Set(geographicRoutes.flatMap(route => route.via));
    const marks = [[active.points[0], direction.from, true], [active.points.at(-1), direction.to, true],
      ...Array.from(via, ({name, point}) => [point, name, false])];
    for (const [point, name, endpoint] of marks) {
      const [x, y] = projection(point);
      const dx = x > 500 || name === 'Куженкино' ? -13 : 13;
      svg('circle', {cx: x, cy: y, r: endpoint ? 5 : 3.5, fill: '#e3ecef', stroke: '#142835', 'stroke-width': 2}, map);
      svg('text', {x: x + dx, y: y + (endpoint ? -5 : 5), class: endpoint ? 'map-place' : 'map-place secondary-place',
        'text-anchor': dx > 0 ? 'start' : 'end'}, map, name);
    }

    const activeResult = evaluation.results.find(result => result.route === active);
    const eventMarks = new Map();
    for (const {route, events} of [activeResult, ...evaluation.results]) {
      for (const event of events) {
        if (!eventMarks.has(event.scenario)) eventMarks.set(event.scenario, {...event, route});
      }
    }
    for (const {scenario, route, startIndex, endIndex} of eventMarks.values()) {
      const points = route.points.slice(startIndex, endIndex + 1).map(projection);
      const details = evaluation.events.filter(event => event.scenario === scenario)
        .map(event => `№${event.number} ${event.outcome.label}`).join(', ');
      const caption = `${scenario.place} · ${details}`;
      const marker = svg('g', {class: 'map-event', role: 'img', 'aria-label': caption}, map);
      if (points.length > 1) svg('polyline', {points: points.map(point => point.join(',')).join(' '),
        class: 'map-event-section'}, marker);
      const [x, y] = points[0];
      svg('path', {d: `M${x},${y - 7} l7,7 -7,7 -7,-7 Z`, class: 'map-event-mark'}, marker);
      svg('title', {}, marker, caption);
    }

    const motorway = active.motorwayM ? ` · ${decimalFormat.format(active.motorwayM / 1000)} км по основному ходу М‑11` : '';
    const mark = eventMarks.size ? ' · ◈ Места событий' : '';
    const toll = active.hasToll ? ' · платные участки по данным OSM' : '';
    const estimated = active.classSource === 'maneuvers' ? ' · типы участков оценены по расчётной скорости' : '';
    byId('route-caption').textContent = `${active.path} · ${distance}${motorway}${mark}${toll}${estimated}`;
  }

  function eventLocations(route, events) {
    const km = index => massFormat.format(route.points[index][3] / 1000);
    return events.map(({number, startIndex, endIndex}) => {
      const location = startIndex === endIndex ? km(startIndex) : `${km(startIndex)}–${km(endIndex)}`;
      return `№${number} на ${location} км`;
    }).join(' · ');
  }

  function renderEventAnalysis(options) {
    const {results, events, baselineWinner, winner} = evaluation;
    byId('event-analysis').hidden = !events.length;
    if (!events.length) return;

    const summary = byId('event-summary');
    summary.replaceChildren();
    for (const {scenario, outcome} of events) {
      html('li', `${scenario.label} · ${scenario.place} · ${outcome.label}`, summary);
    }
    byId('event-baseline').textContent = baselineWinner
      ? `Без событий по тому же критерию выбран маршрут «${baselineWinner.route.name}» с выездом в ${clock(baselineWinner.departure * 60)}.`
      : 'Даже без дополнительных событий ни один выезд не укладывался в срок.';
    const cards = byId('event-cards');
    cards.replaceChildren();
    for (const {route, events: routeEvents, best} of results) {
      const card = html('article', undefined, cards, 'event-card');
      card.style.setProperty('--route-color', route.color);
      const heading = html('h4', undefined, card);
      html('i', undefined, heading, 'dot');
      heading.append(route.name);
      if (best.blocked) {
        const closures = routeEvents.filter(event => event.outcome.blocked);
        html('p', `Проезд закрыт для ТС массой ${massFormat.format(mass.totalKg / 1000)} т. ${eventLocations(route, closures)} от старта.`, card, 'muted late');
        continue;
      }

      const baseline = best.baseline ?? best;
      if (routeEvents.length) {
        const delta = best.seconds - baseline.seconds;
        const costDelta = best.cost - baseline.cost;
        html('p', `${eventLocations(route, routeEvents)} от старта · выезд ${clock(best.departure * 60)}.`, card, 'muted');
        html('p', `Разница с обычной поездкой — ${signedMinutes.format(delta / 60)} мин и ${signedRubles.format(costDelta)} ₽.`, card, 'muted');
      } else {
        const note = route.manual ? 'Дорожные события привязаны к сохранённой геометрии.'
          : 'События происходят на других участках.';
        html('p', note, card, 'muted');
      }
      if (options.deadline !== null) {
        const reserve = options.deadline * 60 - best.arrival;
        const minutes = Math.abs(reserve) / 60;
        const span = minutes < 0.1 ? 'менее 0,1 мин' : `${minutesFormat.format(minutes)} мин`;
        const status = best.feasible ? `Запас до срока — ${span}.` : `Опоздание на ${span}.`;
        const change = !best.feasible && baseline.feasible ? ' Без событий этот выезд укладывался в срок.' : '';
        html('p', status + change, card, best.feasible ? 'muted on-time' : 'muted late');
      }
      if (best.feasible && winner && best !== winner) {
        const [key, description] = disadvantages[options.criterion];
        const difference = best[key] - winner[key];
        const displayStep = key === 'litres' ? 0.005 : key === 'cost' ? 0.5 : 3;
        if (difference >= displayStep) html('p', description(difference), card, 'muted');
      }
    }
  }

  function renderResults(options) {
    const {results, winner, earliest, count} = evaluation;
    const selected = winner ?? earliest;
    byId('result').classList.toggle('is-late', !winner);
    byId('result-label').textContent = winner ? criteriaLabels[options.criterion] : earliest ? 'Срок доставки' : 'Доступность проезда';
    byId('result-title').textContent = winner ? `${winner.route.name} · выезд в ${clock(winner.departure * 60)}`
      : earliest ? 'Прибыть в срок невозможно' : 'Все маршруты закрыты';
    byId('result-description').textContent = winner
      ? `${winner.route.path}. Прибытие в ${clock(winner.arrival, true)}.`
      : earliest ? `Самое раннее прибытие в ${clock(earliest.arrival, true)} по маршруту «${earliest.route.name}» при выезде в ${clock(earliest.departure * 60)}.`
        : 'Проезд по каждому из маршрутов закрыт.';

    const values = byId('result-values');
    values.replaceChildren();
    if (winner) {
      for (const [label, value] of [['В пути', duration(winner.seconds)], ['Топливо', `${decimalFormat.format(winner.litres)} л`],
        ['Затраты', `${wholeFormat.format(winner.cost)} ₽`]]) {
        const item = html('div', undefined, values);
        html('dt', label, item);
        html('dd', value, item);
      }
    }

    const table = byId('comparison-rows');
    table.replaceChildren();
    for (const {best} of results) {
      const row = html('tr', undefined, table, best === winner ? 'winner' : undefined);
      const heading = html('th', undefined, row);
      heading.scope = 'row';
      heading.style.setProperty('--route-color', best.route.color);
      const name = html('span', undefined, heading, 'row-title');
      html('i', undefined, name, 'dot');
      name.append(best.route.name);
      if (best === winner) html('span', 'Рекомендация', heading, 'row-note');
      if (best.route.hasToll) html('span', 'Есть платные участки по данным OSM', heading, 'row-note');
      if (!best.feasible) html('span', best.blocked ? 'Проезд закрыт' : 'Прибытие позже срока', heading, 'row-note late');
      const cells = [decimalFormat.format(best.route.distanceM / 1000), ...(best.blocked ? Array(6).fill('—') :
        [clock(best.departure * 60), clock(best.arrival, true), duration(best.seconds), decimalFormat.format(best.litres),
          best.route.hasToll ? '—' : wholeFormat.format(best.toll), wholeFormat.format(best.cost)])];
      for (const value of cells) html('td', value, row);
    }
    byId('comparison-summary').textContent = `Проверено вариантов — ${count}. Для каждой доступной дороги показан лучший допустимый выезд. Если срок недостижим, показано самое раннее прибытие.`;
    renderEventAnalysis(options);
    showRoute((selected?.route ?? results[0].route).id);
    const slider = byId('plot-time');
    slider.max = results[0].candidates.length - 1;
    slider.value = selected ? results[0].candidates.findIndex(candidate => candidate.departure === selected.departure) : 0;
    slider.disabled = Number(slider.max) === 0;
    renderPlot();
    byId('export').disabled = false;
  }

  function renderPlot() {
    if (!evaluation) return;
    const selected = byId('plot-metric').value;
    const metric = metrics[selected];
    const {results} = evaluation;
    const index = Number(byId('plot-time').value);
    const departures = results[0].candidates.map(candidate => candidate.departure);
    const time = clock(departures[index] * 60);
    byId('plot-time-label').value = time;
    byId('plot-time').setAttribute('aria-valuetext', time);
    byId('plot-detail').textContent = results.map(({route, candidates}) => {
      const candidate = candidates[index];
      if (candidate.blocked) return `${route.name} — проезд закрыт`;
      return `${route.name} — ${metric.format(candidate[selected] * metric.scale)} ${metric.unit}${candidate.feasible ? '' : ' (опоздание)'}`;
    }).join(' · ');
    const first = departures[0];
    const last = departures.at(-1);
    const drawable = results.filter(result => !result.best.blocked);
    const values = drawable.flatMap(result => result.candidates.map(candidate => candidate[selected] * metric.scale));
    const plot = byId('trip-plot');
    plot.replaceChildren();
    plot.style.display = values.length ? '' : 'none';
    if (!values.length) return;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const padding = Math.max((max - min) * 0.12, selected === 'cost' ? 2 : 0.05);
    const width = Math.min(800, plot.clientWidth || 800);
    const left = 68;
    const right = width - 29;
    const x = departure => last === first ? (left + right) / 2 : left + (right - left) * (departure - first) / (last - first);
    const y = value => 202 - 182 * (value - min + padding) / (max - min + 2 * padding);
    plot.setAttribute('viewBox', `0 0 ${width} 240`);
    plot.setAttribute('aria-label', `${byId('plot-metric').selectedOptions[0].text} в зависимости от времени выезда`);
    for (let i = 0; i <= 4; i++) {
      const value = min - padding + i * (max - min + 2 * padding) / 4;
      svg('line', {x1: left, x2: right, y1: y(value), y2: y(value), class: 'plot-grid'}, plot);
      svg('text', {x: left - 9, y: y(value) + 4, class: 'plot-label', 'text-anchor': 'end'}, plot, metric.format(value));
    }
    const tickFractions = width < 500 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
    const axisTicks = new Set(tickFractions.map(part => Math.round((departures.length - 1) * part)));
    for (const position of axisTicks) {
      const departure = departures[position];
      svg('text', {x: x(departure), y: 225, class: 'plot-label', 'text-anchor': 'middle'}, plot, clock(departure * 60));
    }
    svg('line', {x1: x(departures[index]), x2: x(departures[index]), y1: 20, y2: 202, class: 'plot-probe'}, plot);

    for (const {route, candidates} of drawable) {
      svg('polyline', {points: candidates.map(c => `${x(c.departure)},${y(c[selected] * metric.scale)}`).join(' '),
        fill: 'none', stroke: route.color, 'stroke-width': 2.4}, plot);
      for (const [i, candidate] of candidates.entries()) {
        svg('circle', {cx: x(candidate.departure), cy: y(candidate[selected] * metric.scale), r: i === index ? 4.5 : 2.5,
          fill: candidate.feasible ? route.color : '#132230', stroke: route.color, 'stroke-width': 1.2}, plot);
      }
    }
  }

  function addEvent(selection = {}) {
    const row = byId('event-template').content.firstElementChild.cloneNode(true);
    const scenarioSelect = row.querySelector('.event-type');
    const outcomeSelect = row.querySelector('.event-outcome');
    for (const [id, scenario] of Object.entries(eventCatalog)) {
      const label = scenario.edge ? `${scenario.label} · ${scenario.place}` : scenario.label;
      html('option', label, scenarioSelect).value = id;
    }
    if (selection.scenario) scenarioSelect.value = selection.scenario;

    function renderOutcomes(preferred) {
      const {place, outcomes} = eventCatalog[scenarioSelect.value];
      row.querySelector('.event-place').textContent = place;
      outcomeSelect.replaceChildren();
      for (const [id, outcome] of Object.entries(outcomes)) html('option', outcome.label, outcomeSelect).value = id;
      if (preferred) outcomeSelect.value = preferred;
    }

    renderOutcomes(selection.outcome);
    scenarioSelect.addEventListener('change', () => renderOutcomes());
    row.querySelector('.remove-event').addEventListener('click', () => {
      const next = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      (next?.querySelector('.remove-event') ?? byId('add-event')).focus();
      markEventsChanged();
    });
    eventList.append(row);
    return scenarioSelect;
  }

  function setEvents(events) {
    eventList.replaceChildren();
    for (const event of events) addEvent(event);
  }

  function markEventsChanged() {
    eventStatus.textContent = 'Список изменён. Нажмите «Сравнить маршруты».';
    eventStatus.hidden = false;
  }

  function renderCityChoices(from = defaultFrom, to = defaultTo) {
    places = PlannerNetwork.places(manualRoutes, offline);
    const origin = field('origin');
    const destination = field('destination');
    const suggestions = byId('known-cities');
    origin.replaceChildren();
    destination.replaceChildren();
    suggestions.replaceChildren();
    for (const [id, {name}] of places) {
      html('option', name, origin).value = id;
      html('option', name, destination).value = id;
      html('option', undefined, suggestions).value = name;
    }
    origin.value = from;
    destination.value = to;
  }

  function renderRouteChoices() {
    const switcher = byId('route-switcher');
    switcher.replaceChildren();
    for (const route of routes) {
      const button = html('button', undefined, switcher);
      button.dataset.route = route.id;
      button.type = 'button';
      button.style.setProperty('--route-color', route.color);
      html('i', undefined, button, 'dot');
      button.append(route.name);
      button.addEventListener('click', () => showRoute(route.id));
    }
  }

  function renderEmptyDirection(samePlace) {
    evaluation = null;
    byId('export').disabled = true;
    byId('result').classList.add('is-late');
    byId('result-label').textContent = 'Направление';
    byId('result-title').textContent = samePlace ? 'Выберите разные пункты' : 'Маршрут для этой пары ещё не добавлен';
    byId('result-description').textContent = samePlace ? 'Измените пункт отправления или прибытия.'
      : 'Рассчитайте эту пару в «Офлайн-маршрутах OpenStreetMap» или добавьте ручной маршрут.';
    byId('result-values').replaceChildren();
    const map = byId('route-map');
    map.replaceChildren();
    map.setAttribute('aria-label', 'Схема маршрута пока недоступна');
    svg('text', {x: 325, y: 180, class: 'map-place', 'text-anchor': 'middle'}, map, byId('result-title').textContent);
    byId('map-sources').hidden = true;
    byId('route-caption').textContent = '';
  }

  function evaluate(available, options, catalog) {
    const tolls = Object.fromEntries(available.map(route => [route.id, route.toll ?? options.tolls[route.tollKey] ?? 0]));
    return PlannerModel.evaluate(available, {...options, tolls, massKg: mass.totalKg}, catalog);
  }

  function run(options) {
    const {from, to} = options;
    direction = {from: places.get(from).name, to: places.get(to).name, original: from === defaultFrom && to === defaultTo};
    byId('heading-from').textContent = direction.from;
    byId('heading-to').textContent = direction.to;
    document.title = `Планировщик поездки · ${direction.from} — ${direction.to}`;
    routes = PlannerNetwork.routesBetween(profiles, manualRoutes, from, to, offline);
    const geographicRoutes = routes.filter(route => !route.manual);
    const ready = routes.length > 0;
    byId('offline-note').hidden = !routes.some(route => route.offline);
    const hasToll = routes.some(route => route.tollKey);
    byId('toll-settings').hidden = !hasToll;
    byId('direction-help').textContent = ready
      ? `Маршрутов с сохранённой геометрией — ${geographicRoutes.length}. Ручных вариантов — ${routes.length - geographicRoutes.length}.`
      : from === to ? 'Выберите разные пункты отправления и прибытия.' : 'Для этой пары можно добавить ручной маршрут.';
    byId('comparison-panel').hidden = !ready;
    byId('plot-panel').hidden = !ready;
    eventStatus.hidden = true;
    renderRouteChoices();
    if (!ready) {
      renderEmptyDirection(from === to);
      return;
    }
    projection = geographicRoutes.length ? fitMap(geographicRoutes) : null;
    evaluation = evaluate(routes, options, eventCatalog);
    renderResults(options);
  }

  function selectDirection(presetEvents) {
    const from = field('origin').value;
    const to = field('destination').value;
    const available = PlannerNetwork.routesBetween(profiles, manualRoutes, from, to, offline);
    const hasOfflineRoutes = available.some(route => route.offline);
    const hasOfflineEvents = eventCatalog !== PlannerModel.scenarios;
    if (hasOfflineRoutes !== hasOfflineEvents || presetEvents) {
      const hasSavedRoutes = available.some(route => !route.offline && !route.manual);
      eventCatalog = PlannerModel.scenarios;
      if (hasOfflineRoutes) {
        eventCatalog = hasSavedRoutes ? {...offline.scenarios, ...PlannerModel.scenarios} : offline.scenarios;
      }
      setEvents(presetEvents ?? []);
    }
    byId('event-help').textContent = hasOfflineRoutes
      ? 'Случайный набор может быть пустым. Заторы чаще, если окно выезда начинается в 07:00–10:00 или 16:00–19:00 МСК. Проверка ДПС редкая.'
      : 'Случайный набор содержит от 1 до 3 событий. Допускаются повторы.';
    for (const [id, name] of [['mixed', 'mixedToll'], ['m11', 'm11Toll']]) {
      const fieldActive = available.some(route => route.tollKey === id);
      field(name).disabled = !fieldActive;
      field(name).closest('label').hidden = !fieldActive;
    }
    byId('toll-settings').hidden = !available.some(route => route.tollKey);
    form.requestSubmit();
  }

  function saveManualRoute(event) {
    event.preventDefault();
    const error = byId('manual-error');
    error.hidden = true;
    let entry;
    try {
      entry = PlannerNetwork.manualRoute({from: manualField('from').value, to: manualField('to').value,
        name: manualField('name').value, distanceKm: manualField('distance').valueAsNumber,
        road: manualField('road').value, toll: manualField('toll').valueAsNumber}, manualRoutes);
    } catch (issue) {
      error.textContent = issue.message;
      error.hidden = false;
      return;
    }

    const status = byId('manual-status');
    try {
      const saved = PlannerNetwork.saveRoute(entry);
      entry = saved.route;
      status.textContent = saved.existing ? `Маршрут «${entry.name}» уже сохранён. Загружены параметры из браузера.`
        : `Маршрут «${entry.name}» сохранён в этом браузере.`;
    } catch {
      status.textContent = `Маршрут «${entry.name}» добавлен до закрытия страницы. Браузер заблокировал сохранение.`;
    }
    manualRoutes.push(entry);
    status.hidden = false;
    manualForm.reset();
    byId('manual-editor').open = false;
    renderCityChoices(PlannerNetwork.placeKey(entry.from), PlannerNetwork.placeKey(entry.to));
    renderMethodology();
    selectDirection();
    field('origin').focus();
  }

  function compareTrips(randomize = false) {
    const error = byId('form-error');
    error.hidden = true;
    const options = {start: timeInMinutes(field('start').value), end: timeInMinutes(field('end').value),
      deadline: timeInMinutes(field('deadline').value), criterion: field('criterion').value,
      fuelPrice: field('fuelPrice').valueAsNumber, tolls: {m10: 0, mixed: field('mixedToll').valueAsNumber, m11: field('m11Toll').valueAsNumber},
      from: field('origin').value, to: field('destination').value};
    if (options.end < options.start) {
      error.textContent = 'Конец окна должен быть не раньше начала в пределах одного дня.';
      error.hidden = false;
      field('end').focus();
      return;
    }
    if (randomize) {
      options.events = eventCatalog === PlannerModel.scenarios ? PlannerModel.randomEvents()
        : PlannerModel.randomOfflineEvents(offline.scenarios, options.start);
      setEvents(options.events);
    } else {
      options.events = Array.from(eventList.children, row => ({
        scenario: row.querySelector('.event-type').value, outcome: row.querySelector('.event-outcome').value,
      }));
    }
    run(options);
    if (randomize && !options.events.length) {
      eventStatus.textContent = 'В этот раз дорожных событий не выпало.';
      eventStatus.hidden = false;
    }
  }

  function exportCsv() {
    const rows = [['Маршрут', 'Расстояние (км)', 'Выезд (МСК)', 'Прибытие (МСК)', 'В пути (мин)',
      'Ожидаемые остановки', 'Время стоянок (мин)', 'Топливо (л)', 'Цена дизеля (₽/л)', 'М-11 (₽)', 'Всего (₽)', 'В срок']];
    const {events} = evaluation;
    const eventNames = events.map(({number, scenario}) => `${number}. ${scenario.label}`).join(' | ');
    const outcomes = events.map(({number, outcome}) => `${number}. ${outcome.label}`).join(' | ');
    if (events.length) rows[0].push('События', 'Исходы', 'Участки событий на маршруте', 'Изменение времени (мин)', 'Статус проезда');
    if (!direction.original) rows[0].push('Откуда', 'Куда');
    const spreadsheetText = value => /^[=+@-]/.test(value) ? `'${value}` : value;
    const csvCell = value => /[";\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    const number = value => value.toFixed(2).replace('.', ',');
    for (const {candidates, route, events: routeEvents} of evaluation.results) {
      const locations = routeEvents.map(({number, scenario}) => `${number}. ${scenario.place}`).join(' | ');
      for (const c of candidates) {
        const row = [spreadsheetText(route.name), number(route.distanceM / 1000), clock(c.departure * 60), ...(c.blocked
          ? ['', '', '', '', '', number(c.fuelPrice), '', '', '']
          : [clock(c.arrival, true), number(c.seconds / 60), number(c.stops), number(c.stopSeconds / 60),
            number(c.litres), number(c.fuelPrice), route.hasToll ? '' : number(c.toll), number(c.cost), c.feasible ? 'Да' : 'Нет'])];
        if (events.length) row.push(eventNames, outcomes, locations,
          c.blocked ? '' : number((c.seconds - (c.baseline?.seconds ?? c.seconds)) / 60), c.blocked ? 'Закрыт' : 'Открыт');
        if (!direction.original) row.push(spreadsheetText(direction.from), spreadsheetText(direction.to));
        rows.push(row);
      }
    }
    const url = URL.createObjectURL(new Blob(['\uFEFF', rows.map(row => row.map(csvCell).join(';')).join('\r\n')], {type: 'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${direction.from}-${direction.to}-расчёты.csv`.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderMethodology() {
    const trafficRows = byId('traffic-rows');
    const scenarioList = byId('scenarios');
    trafficRows.replaceChildren();
    scenarioList.replaceChildren();
    const reference = PlannerNetwork.routesBetween(profiles, manualRoutes, defaultFrom, defaultTo);
    for (const [id, traffic] of Object.entries(PlannerModel.traffic)) {
      const row = html('tr', undefined, trafficRows);
      html('th', PlannerNetwork.roadNames[id], row).scope = 'row';
      for (const pair of Object.values(traffic)) html('td', `${pair[0]} / ${String(pair[1]).replace('.', ',')}`, row);
    }
    const scenarios = [
      ['Экономия топлива', {criterion: 'fuel'}],
      ['Минимум затрат', {criterion: 'cost'}],
      ['Раннее прибытие', {criterion: 'arrival'}],
      ['Доставка до 10:15', {criterion: 'cost', start: 420, end: 510, deadline: 615}],
      ['Доставка до 10:00', {criterion: 'cost', start: 420, end: 510, deadline: 600}],
      ['Проезд за 10 000 ₽', {criterion: 'cost', start: 420, end: 510, deadline: 600, tolls: {...defaults.tolls, m11: 10000}}],
      ['Проверка ДПС и срок 10:15', {criterion: 'cost', start: 420, end: 510, deadline: 615,
        events: [{scenario: 'inspection', outcome: 'extra'}]}],
      ['Две проверки и затор', {criterion: 'cost', start: 420, end: 510, deadline: 615,
        events: [{scenario: 'inspection', outcome: 'quick'}, {scenario: 'inspection', outcome: 'quick'},
          {scenario: 'crash', outcome: 'long'}]}],
    ];
    for (const [name, params] of scenarios) {
      const options = {...defaults, ...params};
      const scenario = html('div', undefined, scenarioList, 'scenario');
      const button = html('button', name, scenario, 'scenario-button');
      button.type = 'button';
      const {winner} = evaluate(reference, options);
      const outcome = winner ? `${winner.route.name}, выезд ${clock(winner.departure * 60)}, прибытие ${clock(winner.arrival, true)}, `
        + `${decimalFormat.format(winner.litres)} л, ${wholeFormat.format(winner.cost)} ₽` : 'нет допустимого маршрута';
      html('p', `${clock(options.start * 60)}–${clock(options.end * 60)} · ${outcome}.`, scenario);
      button.addEventListener('click', () => {
        field('criterion').value = options.criterion;
        field('start').value = clock(options.start * 60);
        field('end').value = clock(options.end * 60);
        field('deadline').value = options.deadline === null ? '' : clock(options.deadline * 60);
        field('fuelPrice').value = options.fuelPrice;
        field('mixedToll').value = options.tolls.mixed;
        field('m11Toll').value = options.tolls.m11;
        field('origin').value = defaultFrom;
        field('destination').value = defaultTo;
        selectDirection(options.events ?? []);
        byId('result').scrollIntoView({block: 'start'});
      });
    }
  }

  function loadOfflineRoutes() {
    const key = new URLSearchParams(location.search).get('osm');
    if (key === null) return Promise.resolve(null);
    if (!/^n?\d+-n?\d+$/.test(key)) return Promise.reject(new Error('Откройте расчёт из офлайн-помощника OpenStreetMap.'));
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `data/offline-routes/${key}.js?local=${Date.now()}`;
      script.addEventListener('load', () => resolve(globalThis.OFFLINE_ROUTES), {once: true});
      script.addEventListener('error', () => reject(new Error('Сначала постройте маршруты в офлайн-помощнике OpenStreetMap.')), {once: true});
      document.head.append(script);
    });
  }

  async function initialize() {
    try {
      const bundle = await loadOfflineRoutes();
      if (bundle) offline = PlannerNetwork.offlineProfiles(bundle);
    } catch (error) {
      const message = byId('start-error');
      message.textContent = error.message;
      message.hidden = false;
    }

    mass = PlannerModel.massFromCsv(window.VEHICLE_CSV);
    profiles = PlannerNetwork.savedProfiles(PLANNER_DATA.routes);
    manualRoutes = PlannerNetwork.loadRoutes();
    renderCityChoices(offline?.from ?? defaultFrom, offline?.to ?? defaultTo);
    byId('vehicle-mass').textContent = `${massFormat.format(mass.totalKg / 1000)} т`;
    for (const route of profiles) {
      byId(`source-${route.id}`).href = route.source;
    }
    for (const [id, name] of Object.entries(PlannerNetwork.roadNames)) {
      html('option', name, manualField('road')).value = id;
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      compareTrips();
    });
    field('origin').addEventListener('change', () => selectDirection());
    field('destination').addEventListener('change', () => selectDirection());
    byId('swap-cities').addEventListener('click', () => {
      [field('origin').value, field('destination').value] = [field('destination').value, field('origin').value];
      selectDirection();
    });
    byId('manual-editor').addEventListener('toggle', event => {
      if (!event.currentTarget.open) return;
      if (!manualField('from').value) manualField('from').value = places.get(field('origin').value).name;
      if (!manualField('to').value) manualField('to').value = places.get(field('destination').value).name;
    });
    manualForm.addEventListener('submit', saveManualRoute);
    form.addEventListener('invalid', event => {
      const details = event.target.closest('details');
      if (details) details.open = true;
    }, true);
    byId('export').addEventListener('click', exportCsv);
    byId('add-event').addEventListener('click', () => {
      addEvent().focus();
      markEventsChanged();
    });
    eventList.addEventListener('change', markEventsChanged);
    randomButton.addEventListener('click', () => {
      if (form.reportValidity()) compareTrips(true);
    });
    byId('plot-metric').addEventListener('change', renderPlot);
    byId('plot-time').addEventListener('input', renderPlot);
    window.addEventListener('resize', renderPlot);
    renderMethodology();
    selectDirection();
  }

  initialize().catch(error => {
    const message = byId('start-error');
    message.textContent = 'Расчёт недоступен. Проверьте файлы проекта рядом с planner.html и в папке data.';
    message.hidden = false;
    console.error(error);
  });
})();
