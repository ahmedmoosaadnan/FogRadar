/**
 * DEVELOPER TEST TOOL ONLY (NOT FOR PRODUCTION OR TRAFFIC SAFETY USE).
 * Injects synthetic virtual phones over Socket.IO to verify server transport
 * or (--scenario=stopped-traffic) automatic stopped-traffic detection against
 * a real motorway_segments chain from DATABASE_URL.
 */
import { io } from 'socket.io-client';
import pg from 'pg';

const endpoint = (process.env.EXPO_PUBLIC_API_URL || 'https://fogradar.onrender.com').replace(/\/$/, '');
const scenarioArg = process.argv.find((a) => a.startsWith('--scenario='));
const scenario = scenarioArg ? scenarioArg.split('=')[1] : 'two-phones';

console.log('Testing backend endpoint:', endpoint, 'scenario:', scenario);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const session = async () => {
  const r = await fetch(endpoint + '/v1/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!r.ok) throw Error('Session HTTP ' + r.status);
  return (await r.json()).token;
};

const connect = async (token) => {
  const s = io(endpoint, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 8000 });
  await new Promise((resolve, reject) => {
    s.once('connect', resolve);
    s.once('connect_error', reject);
  });
  return s;
};

const sendFix = async (s, { latitude, longitude, speedKmh = 0, heading = null, route = 'M-2 Motorway' }) => {
  const point = {
    latitude,
    longitude,
    speedKmh,
    heading,
    accuracyMeters: 5,
    timestamp: Date.now(),
    route,
  };
  const ack = await s.timeout(5000).emitWithAck('telemetry:update', point);
  if (!ack?.ok) throw Error('Telemetry was rejected: ' + ack?.error);
};

async function runTwoPhones() {
  let A, B;
  try {
    A = await connect(await session());
    B = await connect(await session());
    await sendFix(A, { latitude: 31.6000, longitude: 74.3000 });
    await sleep(550);
    await sendFix(B, { latitude: 31.6006, longitude: 74.3000 });

    const sees = async (sock) => {
      for (let i = 0; i < 12; i++) {
        const payload = await new Promise((resolve) => {
          let done = false;
          const timer = setTimeout(() => {
            if (!done) {
              done = true;
              resolve(null);
            }
          }, 700);
          sock.once('radar:snapshot', (data) => {
            if (!done) {
              done = true;
              clearTimeout(timer);
              resolve(data);
            }
          });
        });
        if (payload?.vehicles?.length) return payload.vehicles;
      }
      return [];
    };

    const [a, b] = await Promise.all([sees(A), sees(B)]);
    console.log('Client A sees:', a.map((v) => `${v.distanceMeters}m`).join(', ') || 'NONE');
    console.log('Client B sees:', b.map((v) => `${v.distanceMeters}m`).join(', ') || 'NONE');
    if (!a.length || !b.length) throw Error('Real-time snapshots failed. Both virtual phones must see each other.');
    console.log('PASS: 2 simulated connections exchanged real WebSocket/Redis data. Now test 2 ACTUAL phones.');
  } finally {
    A?.disconnect();
    B?.disconnect();
  }
}

async function sampleChainPoints() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw Error('DATABASE_URL is required for --scenario=stopped-traffic');
  const pool = new pg.Pool({
    connectionString: dbUrl,
    ssl: dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
  });
  try {
    const segRes = await pool.query(
      `SELECT id, route, direction, length_m, bearing_deg
       FROM motorway_segments
       WHERE kind = 'main' AND length_m >= 5000
       ORDER BY length_m DESC
       LIMIT 1`,
    );
    if (!segRes.rows.length) throw Error('No motorway_segments main chain >= 5000m found');
    const seg = segRes.rows[0];
    const sampleAt = async (metersAlong) => {
      const frac = Math.min(0.95, Math.max(0.05, metersAlong / Number(seg.length_m)));
      const pt = await pool.query(
        `SELECT
           ST_Y(ST_LineInterpolatePoint(geometry, $2)) AS lat,
           ST_X(ST_LineInterpolatePoint(geometry, $2)) AS lon
         FROM motorway_segments WHERE id = $1`,
        [seg.id, frac],
      );
      return { lat: Number(pt.rows[0].lat), lon: Number(pt.rows[0].lon) };
    };
    return {
      route: seg.route,
      direction: seg.direction,
      bearing: seg.bearing_deg !== null ? Number(seg.bearing_deg) : 0,
      sampleAt,
    };
  } finally {
    await pool.end();
  }
}

async function runStoppedTrafficScenario() {
  const chain = await sampleChainPoints();
  console.log(`Using real motorway chain ${chain.route} (${chain.direction}), bearing ~${Math.round(chain.bearing)} deg`);
  let A, B, C;
  let hazardSeen = null;
  try {
    A = await connect(await session());
    B = await connect(await session());
    C = await connect(await session());
    C.on('hazards:snapshot', (payload) => {
      const hit = payload?.hazards?.find((h) => h.type === 'stopped_traffic' && h.status === 'corroborated');
      if (hit) hazardSeen = hit;
    });

    // Warm up > 60s session age while cruising at 80 km/h (~22 m/s) along the chain.
    console.log('Warming up 3 virtual phones (65s) along real chain...');
    for (let step = 0; step < 14; step++) {
      const offsetA = 2000 + step * 50;
      const offsetB = 1900 + step * 50;
      const offsetC = 1100 + step * 50;
      const [pA, pB, pC] = await Promise.all([
        chain.sampleAt(offsetA),
        chain.sampleAt(offsetB),
        chain.sampleAt(offsetC),
      ]);
      await Promise.all([
        sendFix(A, { latitude: pA.lat, longitude: pA.lon, speedKmh: 80, heading: chain.bearing, route: chain.route }),
        sendFix(B, { latitude: pB.lat, longitude: pB.lon, speedKmh: 80, heading: chain.bearing, route: chain.route }),
        sendFix(C, { latitude: pC.lat, longitude: pC.lon, speedKmh: 80, heading: chain.bearing, route: chain.route }),
      ]);
      await sleep(5000);
    }

    // Now A and B come to a sudden stop 100 m apart for 8 seconds while C approaches from behind.
    console.log('Simulating sudden stop for A and B (~100m apart)...');
    const stopA = await chain.sampleAt(2750);
    const stopB = await chain.sampleAt(2650);
    for (let s = 0; s < 5; s++) {
      const pC = await chain.sampleAt(1850 + s * 40);
      await Promise.all([
        sendFix(A, { latitude: stopA.lat, longitude: stopA.lon, speedKmh: 0, heading: chain.bearing, route: chain.route }),
        sendFix(B, { latitude: stopB.lat, longitude: stopB.lon, speedKmh: 0, heading: chain.bearing, route: chain.route }),
        sendFix(C, { latitude: pC.lat, longitude: pC.lon, speedKmh: 80, heading: chain.bearing, route: chain.route }),
      ]);
      await sleep(2000);
    }

    if (!hazardSeen) throw Error('Expected C to receive corroborated stopped_traffic hazard');
    console.log('PASS: Vehicle C received corroborated stopped_traffic hazard:', hazardSeen);
  } finally {
    A?.disconnect();
    B?.disconnect();
    C?.disconnect();
  }
}

try {
  if (scenario === 'stopped-traffic') {
    await runStoppedTrafficScenario();
  } else {
    await runTwoPhones();
  }
} catch (e) {
  console.error('FAIL:', e);
  process.exitCode = 1;
}
