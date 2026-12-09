import assert from 'node:assert/strict';
import {
  createProximityAlertState,
  evaluateProximityAlert,
} from '../src/utils/proximityAlert.ts';

function run() {
  const t0 = 1_700_000_000_000;

  // 1) Steady following at equal speed (90 km/h vs 90 km/h) -> no alert
  {
    const res = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 90,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 8,
      vehicles: [
        { id: 'v1', distanceMeters: 70, bearing: 0, speedKmh: 90, heading: 0, accuracyMeters: 8, ageMs: 300 },
      ],
    });
    assert.equal(res.level, 'NONE');
    assert.equal(res.shouldSpeak, false);
  }

  // 2) Fast closing from 200 m -> WARNING then CRITICAL
  {
    // At 150 m gap, combinedAcc = hypot(5,5)=7.07 -> effectiveGap ~ 143 m, closing 72 km/h = 20 m/s -> TTC ~ 7.15 s -> WARNING
    const r1 = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 108,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v2', distanceMeters: 150, bearing: 0, speedKmh: 36, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(r1.level, 'WARNING');
    assert.equal(r1.shouldSpeak, true);

    // At 75 m gap, effectiveGap ~ 68 m, closing 20 m/s -> TTC ~ 3.4 s -> immediate escalation to CRITICAL
    const r2 = evaluateProximityAlert(r1.state, {
      now: t0 + 2000,
      ownSpeedKmh: 108,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v2', distanceMeters: 75, bearing: 0, speedKmh: 36, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(r2.level, 'CRITICAL');
    assert.equal(r2.shouldSpeak, true);
  }

  // 3) Red zone (<= 80 m) with slow closing
  {
    const slowClose = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 56,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v3', distanceMeters: 75, bearing: 0, speedKmh: 50, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(slowClose.level, 'WARNING'); // closing = 6 km/h >= 5 km/h

    const verySlowClose = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 53,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v3', distanceMeters: 75, bearing: 0, speedKmh: 50, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(verySlowClose.level, 'NONE'); // closing = 3 km/h < 5 km/h
  }

  // 4) Uncertainty making the gap pessimistic
  {
    // Gap = 100 m, ownAcc = 20 m, otherAcc = 20 m -> combinedAcc = 28.28 m -> effectiveGap ~ 72 m (<= 80 m).
    // Closing = 72 km/h = 20 m/s -> TTC = 71.7 / 20 = 3.59 s (<= 4 s) -> CRITICAL only because of pessimistic gap!
    const res = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 90,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 20,
      vehicles: [
        { id: 'v4', distanceMeters: 100, bearing: 0, speedKmh: 18, heading: 0, accuracyMeters: 20, ageMs: 200 },
      ],
    });
    assert.equal(res.level, 'CRITICAL');
    assert.ok((res.effectiveGapMeters ?? 999) <= 73);
  }

  // 5) Hysteresis (3 s de-escalation, 5 s closing <= 0 reset) and cooldowns (10 s WARNING, 5 s CRITICAL)
  {
    // Trigger WARNING at t0
    const w1 = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 90,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v5', distanceMeters: 140, bearing: 0, speedKmh: 18, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(w1.level, 'WARNING');
    assert.equal(w1.shouldSpeak, true);

    // 4 s later still WARNING -> voice suppressed by 10 s cooldown
    const w2 = evaluateProximityAlert(w1.state, {
      now: t0 + 4_000,
      ownSpeedKmh: 90,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v5', distanceMeters: 140, bearing: 0, speedKmh: 18, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(w2.level, 'WARNING');
    assert.equal(w2.shouldSpeak, false);

    // 10.5 s later -> WARNING voice fires again
    const w3 = evaluateProximityAlert(w2.state, {
      now: t0 + 10_500,
      ownSpeedKmh: 90,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v5', distanceMeters: 140, bearing: 0, speedKmh: 18, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(w3.shouldSpeak, true);

    // Condition becomes false (closing = 2 km/h, gap = 140 m): holds WARNING for < 3 s, de-escalates at >= 3 s
    const hold = evaluateProximityAlert(w3.state, {
      now: t0 + 12_000,
      ownSpeedKmh: 52,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v5', distanceMeters: 140, bearing: 0, speedKmh: 50, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(hold.level, 'WARNING');

    const deesc = evaluateProximityAlert(hold.state, {
      now: t0 + 15_200,
      ownSpeedKmh: 52,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'v5', distanceMeters: 140, bearing: 0, speedKmh: 50, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(deesc.level, 'NONE');
  }

  // 6) Oncoming and behind ignored
  {
    const res = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 100,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 5,
      vehicles: [
        { id: 'oncoming', distanceMeters: 40, bearing: 0, speedKmh: 10, heading: 180, accuracyMeters: 5, ageMs: 200, oncoming: true },
        { id: 'behind', distanceMeters: 30, bearing: 180, speedKmh: 10, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(res.level, 'NONE');
    assert.equal(res.targetId, null);
  }

  // 7) Weak GPS suppression (> 35 m)
  {
    const ownWeak = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 100,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 40,
      vehicles: [
        { id: 'v7', distanceMeters: 40, bearing: 0, speedKmh: 0, heading: 0, accuracyMeters: 5, ageMs: 200 },
      ],
    });
    assert.equal(ownWeak.gpsWeak, true);
    assert.equal(ownWeak.level, 'NONE');

    const targetWeak = evaluateProximityAlert(createProximityAlertState(), {
      now: t0,
      ownSpeedKmh: 100,
      ownHeadingDeg: 0,
      ownAccuracyMeters: 8,
      vehicles: [
        { id: 'v7', distanceMeters: 40, bearing: 0, speedKmh: 0, heading: 0, accuracyMeters: 50, ageMs: 200 },
      ],
    });
    assert.equal(targetWeak.gpsWeak, true);
    assert.equal(targetWeak.level, 'NONE');
  }

  console.log('PASS: all 7 proximityAlert scenarios');
}

run();
