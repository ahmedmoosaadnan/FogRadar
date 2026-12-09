import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AutoStoppedTrafficEngine,
  readAutoHazardConfig,
  type AutoFixInput,
  type AutoHazardEvent,
} from './autoStoppedTraffic.js';

const BASE_LAT = 31.5;
const BASE_LON = 74.3;

function latAtChainage(chainageM: number): number {
  return BASE_LAT + chainageM / 111_111;
}

function makeFix(overrides: Partial<AutoFixInput> & { vehicleId: string; timestamp: number }): AutoFixInput {
  const chainage = overrides.chainageMeters ?? 5000;
  return {
    latitude: overrides.latitude ?? latAtChainage(chainage),
    longitude: overrides.longitude ?? BASE_LON,
    speedKmh: 90,
    heading: 0,
    accuracyMeters: 10,
    route: 'M-2',
    matched: true,
    ambiguous: false,
    segmentId: 1,
    chainageMeters: chainage,
    offsetMeters: 2,
    roadDirection: 'forward',
    ...overrides,
  };
}

function feedCruiseAndStop(
  engine: AutoStoppedTrafficEngine,
  vehicleId: string,
  t0: number,
  stopChainage: number,
  cruiseKmh = 90,
  stopKmh = 0,
): AutoHazardEvent[] {
  const events: AutoHazardEvent[] = [];
  // Session start
  events.push(
    ...engine.processFix(
      makeFix({ vehicleId, timestamp: t0, speedKmh: cruiseKmh, chainageMeters: stopChainage - 500 }),
      t0,
    ),
  );
  // Warmup passed (+65s), still cruising
  events.push(
    ...engine.processFix(
      makeFix({ vehicleId, timestamp: t0 + 65_000, speedKmh: cruiseKmh, chainageMeters: stopChainage - 150 }),
      t0 + 65_000,
    ),
  );
  events.push(
    ...engine.processFix(
      makeFix({ vehicleId, timestamp: t0 + 70_000, speedKmh: cruiseKmh, chainageMeters: stopChainage - 25 }),
      t0 + 70_000,
    ),
  );
  // Sudden stop sustained for >= 5s
  for (let dt = 72_000; dt <= 80_000; dt += 2_000) {
    events.push(
      ...engine.processFix(
        makeFix({ vehicleId, timestamp: t0 + dt, speedKmh: stopKmh, chainageMeters: stopChainage }),
        t0 + dt,
      ),
    );
  }
  return events;
}

test('(a) two vehicles cruise at 90 km/h and stop 100 m apart -> corroborated and broadcast only to vehicle behind on same direction', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({}));
  const t0 = 1_700_000_000_000;

  const ev1 = feedCruiseAndStop(engine, 'veh-aaa', t0, 5100);
  assert.equal(ev1.filter((e) => e.action === 'created').length, 1);
  assert.equal(ev1.filter((e) => e.action === 'corroborated').length, 0);
  assert.equal(engine.autoHazardsCreated, 1);
  assert.equal(engine.autoHazardsCorroborated, 0);

  const ev2 = feedCruiseAndStop(engine, 'veh-bbb', t0 + 5_000, 5000);
  assert.equal(ev2.filter((e) => e.action === 'corroborated').length, 1);
  assert.equal(engine.autoHazardsCorroborated, 1);

  const checkNow = t0 + 86_000;
  // Vehicle 1 km behind (chainage 4100 vs hazard 5100) -> receives hazard
  const behind = engine.getHazardsAheadForVehicle(
    {
      latitude: latAtChainage(4100),
      longitude: BASE_LON,
      heading: 0,
      route: 'M-2',
      matched: true,
      segmentId: 1,
      roadDirection: 'forward',
      chainageMeters: 4100,
    },
    checkNow,
  );
  assert.equal(behind.length, 1);
  assert.equal(behind[0].type, 'stopped_traffic');
  assert.equal(behind[0].status, 'corroborated');
  assert.equal(behind[0].distanceMeters, 1000);

  // Vehicle already past it (chainage 5250 > 5100) -> NOT alerted
  const past = engine.getHazardsAheadForVehicle(
    {
      latitude: latAtChainage(5250),
      longitude: BASE_LON,
      heading: 0,
      route: 'M-2',
      matched: true,
      segmentId: 1,
      roadDirection: 'forward',
      chainageMeters: 5250,
    },
    checkNow,
  );
  assert.equal(past.length, 0);

  // Vehicle on opposite direction -> NOT alerted
  const opposite = engine.getHazardsAheadForVehicle(
    {
      latitude: latAtChainage(4500),
      longitude: BASE_LON,
      heading: 180,
      route: 'M-2',
      matched: true,
      segmentId: 1,
      roadDirection: 'backward',
      chainageMeters: 4500,
    },
    checkNow,
  );
  assert.equal(opposite.length, 0);
});

test('(b) only one vehicle stops -> candidate created but never broadcast', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({}));
  const t0 = 1_700_000_000_000;
  const ev = feedCruiseAndStop(engine, 'veh-solo', t0, 5000);
  assert.equal(ev.some((e) => e.action === 'created'), true);
  assert.equal(ev.some((e) => e.action === 'corroborated'), false);

  const behind = engine.getHazardsAheadForVehicle(
    {
      latitude: latAtChainage(4500),
      longitude: BASE_LON,
      heading: 0,
      route: 'M-2',
      matched: true,
      segmentId: 1,
      roadDirection: 'forward',
      chainageMeters: 4500,
    },
    t0 + 82_000,
  );
  assert.equal(behind.length, 0);
});

test('(c) vehicle slows to 30 km/h only -> nothing', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({}));
  const t0 = 1_700_000_000_000;
  const ev = feedCruiseAndStop(engine, 'veh-slow30', t0, 5000, 90, 30);
  assert.equal(ev.length, 0);
  assert.equal(engine.autoHazardsCreated, 0);
});

test('(d) GPS noise around 0 km/h without prior cruising -> nothing', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({}));
  const t0 = 1_700_000_000_000;
  const events: AutoHazardEvent[] = [];
  for (let dt = 0; dt <= 90_000; dt += 2_000) {
    const jitterSpeed = (dt / 2000) % 2 === 0 ? 0 : 4;
    events.push(
      ...engine.processFix(
        makeFix({ vehicleId: 'veh-parked', timestamp: t0 + dt, speedKmh: jitterSpeed, chainageMeters: 5000 }),
        t0 + dt,
      ),
    );
  }
  assert.equal(events.length, 0);
});

test('(e) unmatched vehicle (city road) -> nothing when AUTO_REQUIRE_ROAD_MATCH=true', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({ AUTO_REQUIRE_ROAD_MATCH: 'true' }));
  const t0 = 1_700_000_000_000;
  const events: AutoHazardEvent[] = [];
  events.push(...engine.processFix(makeFix({ vehicleId: 'veh-city', timestamp: t0, speedKmh: 80, matched: false }), t0));
  events.push(...engine.processFix(makeFix({ vehicleId: 'veh-city', timestamp: t0 + 65_000, speedKmh: 80, matched: false }), t0 + 65_000));
  for (let dt = 70_000; dt <= 80_000; dt += 2_000) {
    events.push(...engine.processFix(makeFix({ vehicleId: 'veh-city', timestamp: t0 + dt, speedKmh: 0, matched: false }), t0 + dt));
  }
  assert.equal(events.length, 0);
});

test('(f) vehicle with offset 40 m (rest area) -> nothing', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({}));
  const t0 = 1_700_000_000_000;
  const events: AutoHazardEvent[] = [];
  events.push(...engine.processFix(makeFix({ vehicleId: 'veh-rest', timestamp: t0, speedKmh: 80, offsetMeters: 40 }), t0));
  events.push(...engine.processFix(makeFix({ vehicleId: 'veh-rest', timestamp: t0 + 65_000, speedKmh: 80, offsetMeters: 40 }), t0 + 65_000));
  for (let dt = 70_000; dt <= 80_000; dt += 2_000) {
    events.push(...engine.processFix(makeFix({ vehicleId: 'veh-rest', timestamp: t0 + dt, speedKmh: 0, offsetMeters: 40 }), t0 + dt));
  }
  assert.equal(events.length, 0);
});

test('(g) traffic resumes -> corroborated hazard cleared early', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({}));
  const t0 = 1_700_000_000_000;
  feedCruiseAndStop(engine, 'veh-1', t0, 5100);
  feedCruiseAndStop(engine, 'veh-2', t0 + 5_000, 5000);

  // Both triggering vehicles resume >= 30 km/h
  const r1 = engine.processFix(makeFix({ vehicleId: 'veh-1', timestamp: t0 + 90_000, speedKmh: 45, chainageMeters: 5130 }), t0 + 90_000);
  assert.equal(r1.some((e) => e.action === 'cleared'), false);
  const r2 = engine.processFix(makeFix({ vehicleId: 'veh-2', timestamp: t0 + 92_000, speedKmh: 45, chainageMeters: 5030 }), t0 + 92_000);
  assert.equal(r2.some((e) => e.action === 'cleared'), true);

  const behind = engine.getHazardsAheadForVehicle(
    {
      latitude: latAtChainage(4500),
      longitude: BASE_LON,
      heading: 0,
      route: 'M-2',
      matched: true,
      segmentId: 1,
      roadDirection: 'forward',
      chainageMeters: 4500,
    },
    t0 + 93_000,
  );
  assert.equal(behind.length, 0);
});

test('(h) 60s cooldown prevents duplicate trigger from the same vehicle', () => {
  const engine = new AutoStoppedTrafficEngine(readAutoHazardConfig({}));
  const t0 = 1_700_000_000_000;
  const ev1 = feedCruiseAndStop(engine, 'veh-cool', t0, 5000);
  assert.equal(ev1.filter((e) => e.action === 'created').length, 1);

  // Vehicle moves and stops again within 60s of first trigger (at t0 + 76_000 + 20_000 = t0 + 96_000)
  const evDuringCooldown: AutoHazardEvent[] = [];
  evDuringCooldown.push(...engine.processFix(makeFix({ vehicleId: 'veh-cool', timestamp: t0 + 86_000, speedKmh: 60, chainageMeters: 5050 }), t0 + 86_000));
  for (let dt = 88_000; dt <= 98_000; dt += 2_000) {
    evDuringCooldown.push(...engine.processFix(makeFix({ vehicleId: 'veh-cool', timestamp: t0 + dt, speedKmh: 0, chainageMeters: 5100 }), t0 + dt));
  }
  assert.equal(evDuringCooldown.filter((e) => e.action === 'created').length, 0);
  assert.equal(engine.autoHazardsCreated, 1);
});
