import { randomUUID } from 'node:crypto';
import { isAhead, metersBetween } from './geo.js';
import type { RoadDirection } from './roadMatching.js';

export type AutoHazardConfig = {
  cruiseKmh: number;
  stopKmh: number;
  minStopSeconds: number;
  requireRoadMatch: boolean;
  corroborationMeters: number;
};

export function readAutoHazardConfig(env: NodeJS.ProcessEnv = process.env): AutoHazardConfig {
  const num = (key: string, fallback: number) => {
    const v = Number(env[key]);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  };
  return {
    cruiseKmh: num('AUTO_CRUISE_KMH', 50),
    stopKmh: num('AUTO_STOP_KMH', 10),
    minStopSeconds: num('AUTO_MIN_STOP_SECONDS', 5),
    requireRoadMatch: env.AUTO_REQUIRE_ROAD_MATCH !== 'false',
    corroborationMeters: num('AUTO_CORROBORATION_METERS', 300),
  };
}

export type AutoFixInput = {
  vehicleId: string;
  latitude: number;
  longitude: number;
  speedKmh: number | null;
  heading: number | null;
  accuracyMeters: number;
  timestamp: number;
  route: string;
  matched: boolean;
  ambiguous?: boolean;
  segmentId: number | null;
  chainageMeters: number | null;
  offsetMeters: number | null;
  roadDirection: RoadDirection;
};

type BufferedFix = AutoFixInput & { speedKmh: number };

type VehicleHistory = {
  sessionStartedAt: number;
  fixes: BufferedFix[];
  lastTriggerAt: number;
};

export type AutoHazardRecord = {
  id: string;
  type: 'stopped_traffic';
  source: 'auto';
  route: string;
  direction: string;
  segmentId: number | null;
  chainageMeters: number | null;
  latitude: number;
  longitude: number;
  heading: number;
  status: 'candidate' | 'corroborated' | 'cleared';
  reportCount: number;
  createdAt: number;
  expiresAt: number;
  triggeringVehicles: Set<string>;
  passedVehicles: Map<string, number>; // vehicleId -> timestamp
};

export type AutoHazardEvent = {
  action: 'created' | 'corroborated' | 'cleared';
  hazard: AutoHazardRecord;
  reason: string;
  vehicleIdPrefix: string;
  vehicleCount: number;
};

const HISTORY_WINDOW_MS = 60_000;
const SESSION_WARMUP_MS = 60_000;
const COOLDOWN_MS = 60_000;
const CORROBORATION_WINDOW_MS = 120_000;
const STOPPED_TRAFFIC_TTL_MS = 8 * 60_000;

export class AutoStoppedTrafficEngine {
  private readonly config: AutoHazardConfig;
  private readonly vehicles = new Map<string, VehicleHistory>();
  private readonly hazards = new Map<string, AutoHazardRecord>();
  public autoHazardsCreated = 0;
  public autoHazardsCorroborated = 0;

  constructor(config: AutoHazardConfig = readAutoHazardConfig()) {
    this.config = config;
  }

  public removeVehicle(vehicleId: string): void {
    this.vehicles.delete(vehicleId);
  }

  public getVehicleHistory(vehicleId: string): VehicleHistory | undefined {
    return this.vehicles.get(vehicleId);
  }

  public getActiveCorroboratedHazards(now = Date.now()): AutoHazardRecord[] {
    const out: AutoHazardRecord[] = [];
    for (const h of this.hazards.values()) {
      if (h.status === 'corroborated' && h.expiresAt > now) {
        out.push(h);
      }
    }
    return out;
  }

  /**
   * Returns corroborated auto hazards ahead of `own`, never alerting vehicles already past or opposite direction.
   */
  public getHazardsAheadForVehicle(
    own: {
      latitude: number;
      longitude: number;
      heading: number | null;
      route: string;
      matched?: boolean;
      segmentId?: number | null;
      chainageMeters?: number | null;
      roadDirection?: string;
    },
    now = Date.now()
  ): Array<{
    id: string;
    type: 'stopped_traffic';
    distanceMeters: number;
    reportCount: number;
    expiresAt: number;
    status: 'corroborated';
  }> {
    const out: Array<{
      id: string;
      type: 'stopped_traffic';
      distanceMeters: number;
      reportCount: number;
      expiresAt: number;
      status: 'corroborated';
    }> = [];

    for (const h of this.hazards.values()) {
      if (h.status !== 'corroborated' || h.expiresAt <= now) continue;
      if (h.route !== own.route) continue;

      if (own.matched && own.roadDirection && own.roadDirection !== 'unknown') {
        if (h.direction !== 'unknown' && own.roadDirection !== h.direction) {
          continue; // Opposite direction
        }
        if (
          own.segmentId != null &&
          h.segmentId != null &&
          own.segmentId === h.segmentId &&
          own.chainageMeters != null &&
          h.chainageMeters != null
        ) {
          const aheadM = h.chainageMeters - own.chainageMeters;
          if (aheadM < -10 || aheadM > 1000) continue; // Already past or > 1 km away
          out.push({
            id: h.id,
            type: h.type,
            distanceMeters: Math.max(0, Math.round(aheadM)),
            reportCount: h.reportCount,
            expiresAt: h.expiresAt,
            status: 'corroborated',
          });
          continue;
        }
      }

      if (own.heading === null) continue;
      const dist = metersBetween(own, h);
      if (dist <= 1000 && isAhead({ ...own, heading: own.heading }, h)) {
        out.push({
          id: h.id,
          type: h.type,
          distanceMeters: Math.round(dist),
          reportCount: h.reportCount,
          expiresAt: h.expiresAt,
          status: 'corroborated',
        });
      }
    }

    return out.sort((a, b) => a.distanceMeters - b.distanceMeters);
  }

  private passesRoadMatchGate(fix: AutoFixInput): boolean {
    if (!this.config.requireRoadMatch) return true;
    return (
      fix.matched === true &&
      fix.ambiguous !== true &&
      fix.offsetMeters !== null &&
      fix.offsetMeters <= 20
    );
  }

  private hazardDistanceMeters(
    fix: AutoFixInput,
    hazard: AutoHazardRecord
  ): number {
    if (
      fix.matched &&
      fix.segmentId != null &&
      hazard.segmentId != null &&
      fix.segmentId === hazard.segmentId &&
      fix.chainageMeters != null &&
      hazard.chainageMeters != null
    ) {
      return Math.abs(fix.chainageMeters - hazard.chainageMeters);
    }
    return metersBetween(fix, hazard);
  }

  private isSustainedStop(fixes: BufferedFix[], now: number, minSeconds: number): boolean {
    if (!fixes.length) return false;
    const latest = fixes[fixes.length - 1];
    if (latest.speedKmh > this.config.stopKmh) return false;

    let earliestInStop = latest.timestamp;
    for (let i = fixes.length - 1; i >= 0; i--) {
      if (fixes[i].speedKmh <= this.config.stopKmh) {
        earliestInStop = fixes[i].timestamp;
      } else {
        break;
      }
    }
    return now - earliestInStop >= minSeconds * 1000;
  }

  private peakSpeedSince(fixes: BufferedFix[], sinceMs: number): number {
    let peak = -1;
    for (const f of fixes) {
      if (f.timestamp >= sinceMs && f.speedKmh > peak) {
        peak = f.speedKmh;
      }
    }
    return peak;
  }

  public processFix(fix: AutoFixInput, now = fix.timestamp): AutoHazardEvent[] {
    const events: AutoHazardEvent[] = [];

    // Prune expired hazards
    for (const [id, h] of this.hazards.entries()) {
      if (h.expiresAt <= now || h.status === 'cleared') {
        if (h.status === 'cleared' && h.expiresAt <= now) {
          this.hazards.delete(id);
        }
      }
    }

    // 1) Ring buffer validation: accuracy <= 50m, GPS speed present, age <= 5s, monotonic, no >70 m/s teleport
    if (
      !Number.isFinite(fix.accuracyMeters) ||
      fix.accuracyMeters > 50 ||
      fix.speedKmh === null ||
      !Number.isFinite(fix.speedKmh) ||
      now - fix.timestamp > 5000
    ) {
      return events;
    }

    let hist = this.vehicles.get(fix.vehicleId);
    if (!hist) {
      hist = { sessionStartedAt: fix.timestamp, fixes: [], lastTriggerAt: -Infinity };
      this.vehicles.set(fix.vehicleId, hist);
    }

    const prev = hist.fixes[hist.fixes.length - 1];
    if (prev) {
      if (fix.timestamp <= prev.timestamp) return events;
      const dtSec = (fix.timestamp - prev.timestamp) / 1000;
      if (dtSec > 0 && metersBetween(prev, fix) / dtSec > 70) {
        return events; // GPS teleport ignored
      }
    }

    hist.fixes.push(fix as BufferedFix);
    const cutoff = now - HISTORY_WINDOW_MS;
    while (hist.fixes.length > 0 && hist.fixes[0].timestamp < cutoff) {
      hist.fixes.shift();
    }

    // Ignore vehicle during its first 60s after session start
    if (now - hist.sessionStartedAt < SESSION_WARMUP_MS) {
      return events;
    }

    const roadOk = this.passesRoadMatchGate(fix);
    const peak30 = this.peakSpeedSince(hist.fixes, now - 30_000);
    const peak60 = this.peakSpeedSince(hist.fixes, now - 60_000);

    // 2) Sudden-stop detection
    const condA =
      peak30 >= this.config.cruiseKmh &&
      this.isSustainedStop(hist.fixes, now, this.config.minStopSeconds);
    const condB =
      peak60 >= 40 && this.isSustainedStop(hist.fixes, now, 15);
    const isSuddenStop = roadOk && (condA || condB);

    // Secondary corroboration signal: slowed (<= 15 km/h after >= 40 km/h in last 60s)
    const isSlowed = roadOk && peak60 >= 40 && fix.speedKmh <= 15;

    // 3 & 4) Corroborate existing candidate or create new candidate
    let corroboratedExisting = false;
    if (isSuddenStop || isSlowed) {
      for (const h of this.hazards.values()) {
        if (h.status === 'cleared' || h.expiresAt <= now) continue;
        if (h.route !== fix.route) continue;
        if (h.direction !== 'unknown' && fix.roadDirection !== 'unknown' && h.direction !== fix.roadDirection) {
          continue;
        }
        if (now - h.createdAt > CORROBORATION_WINDOW_MS) continue;
        if (h.triggeringVehicles.has(fix.vehicleId)) continue;

        const dist = this.hazardDistanceMeters(fix, h);
        if (dist <= this.config.corroborationMeters) {
          h.triggeringVehicles.add(fix.vehicleId);
          h.reportCount = h.triggeringVehicles.size;
          if (h.status === 'candidate') {
            h.status = 'corroborated';
            this.autoHazardsCorroborated += 1;
            events.push({
              action: 'corroborated',
              hazard: h,
              reason: isSuddenStop ? 'second vehicle sudden stop' : 'second vehicle slowed <=15 km/h',
              vehicleIdPrefix: fix.vehicleId.slice(0, 8),
              vehicleCount: h.triggeringVehicles.size,
            });
          }
          corroboratedExisting = true;
          break;
        }
      }
    }

    if (isSuddenStop && !corroboratedExisting && now - hist.lastTriggerAt >= COOLDOWN_MS) {
      hist.lastTriggerAt = now;
      const hazard: AutoHazardRecord = {
        id: randomUUID(),
        type: 'stopped_traffic',
        source: 'auto',
        route: fix.route,
        direction: fix.roadDirection,
        segmentId: fix.segmentId,
        chainageMeters: fix.chainageMeters,
        latitude: fix.latitude,
        longitude: fix.longitude,
        heading: fix.heading ?? 0,
        status: 'candidate',
        reportCount: 1,
        createdAt: now,
        expiresAt: now + STOPPED_TRAFFIC_TTL_MS,
        triggeringVehicles: new Set([fix.vehicleId]),
        passedVehicles: new Map(),
      };
      this.hazards.set(hazard.id, hazard);
      this.autoHazardsCreated += 1;
      events.push({
        action: 'created',
        hazard,
        reason: condA ? 'sudden stop after cruise' : 'sustained stop >=15s after >=40 km/h',
        vehicleIdPrefix: fix.vehicleId.slice(0, 8),
        vehicleCount: 1,
      });
    }

    // 5) Early clearing of corroborated auto hazards
    for (const h of this.hazards.values()) {
      if (h.status !== 'corroborated' || h.expiresAt <= now) continue;
      if (h.route !== fix.route) continue;
      if (h.direction !== 'unknown' && fix.roadDirection !== 'unknown' && h.direction !== fix.roadDirection) {
        continue;
      }

      // Prune passedVehicles older than 60s
      for (const [vid, ts] of h.passedVehicles.entries()) {
        if (now - ts > 60_000) h.passedVehicles.delete(vid);
      }

      // Check if this vehicle passed the hazard at >= 30 km/h
      if (fix.speedKmh >= 30) {
        let passed = false;
        if (
          fix.matched &&
          fix.segmentId != null &&
          h.segmentId != null &&
          fix.segmentId === h.segmentId &&
          fix.chainageMeters != null &&
          h.chainageMeters != null
        ) {
          const delta = fix.chainageMeters - h.chainageMeters;
          if (delta > 15 && delta <= 500) passed = true;
        } else if (metersBetween(fix, h) <= 200) {
          passed = true;
        }
        if (passed) {
          h.passedVehicles.set(fix.vehicleId, now);
        }
      }

      if (h.passedVehicles.size >= 2) {
        h.status = 'cleared';
        events.push({
          action: 'cleared',
          hazard: h,
          reason: '2+ distinct vehicles passed at >=30 km/h',
          vehicleIdPrefix: fix.vehicleId.slice(0, 8),
          vehicleCount: h.passedVehicles.size,
        });
        continue;
      }

      // Check if all triggering vehicles are moving >= 30 km/h again
      if (h.triggeringVehicles.size > 0) {
        let allMoving = true;
        for (const trigId of h.triggeringVehicles) {
          const trigHist = this.vehicles.get(trigId);
          const latestTrig = trigHist?.fixes[trigHist.fixes.length - 1];
          if (!latestTrig || now - latestTrig.timestamp > 15_000 || latestTrig.speedKmh < 30) {
            allMoving = false;
            break;
          }
        }
        if (allMoving) {
          h.status = 'cleared';
          events.push({
            action: 'cleared',
            hazard: h,
            reason: 'all triggering vehicles resumed >=30 km/h',
            vehicleIdPrefix: fix.vehicleId.slice(0, 8),
            vehicleCount: h.triggeringVehicles.size,
          });
        }
      }
    }

    return events;
  }
}
