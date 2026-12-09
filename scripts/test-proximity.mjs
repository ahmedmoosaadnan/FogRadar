// Node 24+ supports stripping erasable TypeScript types natively.
import assert from 'node:assert/strict';
import { formatVehicleDistance, proximityColor } from '../src/utils/proximity.ts';

assert.equal(proximityColor(40, 5, 5), 'red');
assert.equal(proximityColor(150, 5, 5), 'yellow');
assert.equal(proximityColor(350, 5, 5), 'green');
assert.equal(proximityColor(70, 15, 15), 'uncertain');
assert.equal(proximityColor(45, 40, 10), 'uncertain');
assert.equal(proximityColor(1100, 5, 5), 'uncertain');

// Honest uncertainty-based distance labels
// combined = sqrt(10^2 + 10^2) = 14.14 -> rounded up to next 5m = 15m
assert.equal(formatVehicleDistance(8, 10, 10), '< 15 m');
// combined = sqrt(2^2 + 2^2) = 2.83 -> minimum 5m
assert.equal(formatVehicleDistance(2, 2, 2), '< 5 m');
// distance >= combined -> measured distance
assert.equal(formatVehicleDistance(50, 5, 5), '50 m');
assert.equal(formatVehicleDistance(120, 10, 10), '120 m');

console.log('PASS: 10 proximity display & honest distance checks');
