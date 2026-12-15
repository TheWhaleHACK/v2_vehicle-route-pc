(() => {
  const gravity = 9.81;
  const usableEnergyPerLitre = 0.36 * 35.8e6;

  function idleFuel(seconds) {
    return 1.1 * seconds / 3600;
  }

  function movingSegment(distanceM, grade, speedKmh, massKg) {
    const speed = speedKmh / 3.6;
    const seconds = distanceM / speed;
    const force = Math.max(0, 0.012 * massKg * gravity + 0.5 * 1.225 * 5.2 * speed * speed
      + massKg * gravity * grade);
    return {seconds, litres: force * distanceM / usableEnergyPerLitre + idleFuel(seconds)};
  }

  function accelerationFuel(fromKmh, toKmh, massKg) {
    const deltaSpeedSquared = Math.max(0, (toKmh / 3.6) ** 2 - (fromKmh / 3.6) ** 2);
    return massKg * deltaSpeedSquared / (2 * usableEnergyPerLitre);
  }

  globalThis.VehicleModel = Object.freeze({idleFuel, movingSegment, accelerationFuel});
})();
