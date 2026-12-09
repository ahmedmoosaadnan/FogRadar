export type ProximityAlertLevel = 'NONE' | 'WARNING' | 'CRITICAL';

export type ProximityAlertVehicleInput = {
  id: string;
  distanceMeters: number;
  bearing: number;
  speedKmh: number | null;
  heading: number | null;
  accuracyMeters: number;
  ageMs: number;
  oncoming?: boolean;
  /** Optional precomputed forward offset in metres (e.g., from road matching). */
  forwardMeters?: number;
};

export type ProximityAlertState = {
  level: ProximityAlertLevel;
  targetId: string | null;
  deescalateSince: number | null;
  closingNonPositiveSince: number | null;
  lastWarningVoiceAt: number;
  lastCriticalVoiceAt: number;
  lastHapticAt: number;
};

export type ProximityAlertEvaluation = {
  state: ProximityAlertState;
  level: ProximityAlertLevel;
  targetId: string | null;
  gapMeters: number | null;
  effectiveGapMeters: number | null;
  closingKmh: number | null;
  ttcSeconds: number | null;
  gpsWeak: boolean;
  suppressedReason: string | null;
  shouldSpeak: boolean;
  shouldVibrate: boolean;
};

export const WARNING_VOICE_COOLDOWN_MS = 10_000;
export const CRITICAL_VOICE_COOLDOWN_MS = 5_000;
export const DEESCALATE_HOLD_MS = 3_000;
export const CLOSING_RESET_HOLD_MS = 5_000;
export const HAPTIC_COOLDOWN_MS = 2_000;
export const MAX_ALERT_ACCURACY_METERS = 35;
export const MIN_OWN_SPEED_KMH = 10;

export const PROXIMITY_VOICE_COPY = {
  WARNING: {
    ur: 'آگے گاڑی قریب ہے، رفتار کم کریں',
    en: 'Vehicle ahead is close. Slow down.',
  },
  CRITICAL: {
    ur: 'خطرہ! آگے گاڑی بہت قریب ہے، فوراً بریک لگائیں',
    en: 'Danger! Vehicle ahead very close. Brake immediately.',
  },
} as const;

export function createProximityAlertState(): ProximityAlertState {
  return {
    level: 'NONE',
    targetId: null,
    deescalateSince: null,
    closingNonPositiveSince: null,
    lastWarningVoiceAt: 0,
    lastCriticalVoiceAt: 0,
    lastHapticAt: 0,
  };
}

function levelRank(level: ProximityAlertLevel): number {
  return level === 'CRITICAL' ? 2 : level === 'WARNING' ? 1 : 0;
}

function signedAngleDelta(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

function computeForwardMeters(v: ProximityAlertVehicleInput, ownHeadingDeg: number | null): number | null {
  if (typeof v.forwardMeters === 'number' && Number.isFinite(v.forwardMeters)) {
    return v.forwardMeters;
  }
  if (ownHeadingDeg === null || !Number.isFinite(ownHeadingDeg)) return null;
  const relRad = ((v.bearing - ownHeadingDeg) * Math.PI) / 180;
  return v.distanceMeters * Math.cos(relRad);
}

function isSameDirection(v: ProximityAlertVehicleInput, ownHeadingDeg: number | null): boolean {
  if (v.oncoming === true) return false;
  if (v.heading !== null && Number.isFinite(v.heading) && ownHeadingDeg !== null && Number.isFinite(ownHeadingDeg)) {
    return Math.abs(signedAngleDelta(ownHeadingDeg, v.heading)) <= 120;
  }
  return true;
}

export function evaluateProximityAlert(
  prevState: ProximityAlertState,
  input: {
    now: number;
    ownSpeedKmh: number | null;
    ownHeadingDeg: number | null;
    ownAccuracyMeters: number | null;
    vehicles: ProximityAlertVehicleInput[];
    enabled?: boolean;
  },
): ProximityAlertEvaluation {
  const { now, ownSpeedKmh, ownHeadingDeg, ownAccuracyMeters, vehicles, enabled = true } = input;

  if (!enabled) {
    return {
      state: { ...createProximityAlertState(), lastWarningVoiceAt: prevState.lastWarningVoiceAt, lastCriticalVoiceAt: prevState.lastCriticalVoiceAt, lastHapticAt: prevState.lastHapticAt },
      level: 'NONE',
      targetId: null,
      gapMeters: null,
      effectiveGapMeters: null,
      closingKmh: null,
      ttcSeconds: null,
      gpsWeak: false,
      suppressedReason: 'disabled',
      shouldSpeak: false,
      shouldVibrate: false,
    };
  }

  const ownAccWeak =
    ownAccuracyMeters === null || !Number.isFinite(ownAccuracyMeters) || ownAccuracyMeters > MAX_ALERT_ACCURACY_METERS;

  if (ownAccWeak) {
    return {
      state: { ...createProximityAlertState(), lastWarningVoiceAt: prevState.lastWarningVoiceAt, lastCriticalVoiceAt: prevState.lastCriticalVoiceAt, lastHapticAt: prevState.lastHapticAt },
      level: 'NONE',
      targetId: null,
      gapMeters: null,
      effectiveGapMeters: null,
      closingKmh: null,
      ttcSeconds: null,
      gpsWeak: true,
      suppressedReason: 'own-gps-weak',
      shouldSpeak: false,
      shouldVibrate: false,
    };
  }

  // Select nearest same-direction vehicle ahead.
  const candidates: Array<{ vehicle: ProximityAlertVehicleInput; forward: number }> = [];
  for (const v of vehicles) {
    if (!Number.isFinite(v.distanceMeters) || v.distanceMeters < 0) continue;
    if (!isSameDirection(v, ownHeadingDeg)) continue;
    const forward = computeForwardMeters(v, ownHeadingDeg);
    if (forward === null || forward <= 0) continue;
    candidates.push({ vehicle: v, forward });
  }
  candidates.sort((a, b) => a.vehicle.distanceMeters - b.vehicle.distanceMeters);

  const best = candidates[0]?.vehicle ?? null;
  if (!best) {
    return {
      state: { ...createProximityAlertState(), lastWarningVoiceAt: prevState.lastWarningVoiceAt, lastCriticalVoiceAt: prevState.lastCriticalVoiceAt, lastHapticAt: prevState.lastHapticAt },
      level: 'NONE',
      targetId: null,
      gapMeters: null,
      effectiveGapMeters: null,
      closingKmh: null,
      ttcSeconds: null,
      gpsWeak: false,
      suppressedReason: 'no-target-ahead',
      shouldSpeak: false,
      shouldVibrate: false,
    };
  }

  if (!Number.isFinite(best.accuracyMeters) || best.accuracyMeters > MAX_ALERT_ACCURACY_METERS) {
    return {
      state: { ...createProximityAlertState(), lastWarningVoiceAt: prevState.lastWarningVoiceAt, lastCriticalVoiceAt: prevState.lastCriticalVoiceAt, lastHapticAt: prevState.lastHapticAt },
      level: 'NONE',
      targetId: best.id,
      gapMeters: Math.round(best.distanceMeters),
      effectiveGapMeters: null,
      closingKmh: null,
      ttcSeconds: null,
      gpsWeak: true,
      suppressedReason: 'target-gps-weak',
      shouldSpeak: false,
      shouldVibrate: false,
    };
  }

  const gap = best.distanceMeters;
  const combinedAcc = Math.hypot(ownAccuracyMeters, best.accuracyMeters);
  const effectiveGap = Math.max(0, gap - combinedAcc);

  if (ownSpeedKmh === null || !Number.isFinite(ownSpeedKmh) || ownSpeedKmh < MIN_OWN_SPEED_KMH) {
    return {
      state: { ...createProximityAlertState(), lastWarningVoiceAt: prevState.lastWarningVoiceAt, lastCriticalVoiceAt: prevState.lastCriticalVoiceAt, lastHapticAt: prevState.lastHapticAt },
      level: 'NONE',
      targetId: best.id,
      gapMeters: Math.round(gap),
      effectiveGapMeters: Math.round(effectiveGap),
      closingKmh: null,
      ttcSeconds: null,
      gpsWeak: false,
      suppressedReason: 'own-speed-low',
      shouldSpeak: false,
      shouldVibrate: false,
    };
  }

  const targetSpeedKmh = best.speedKmh !== null && Number.isFinite(best.speedKmh) ? best.speedKmh : null;
  const closingMps = targetSpeedKmh !== null ? (ownSpeedKmh - targetSpeedKmh) / 3.6 : 0;
  const closingKmh = closingMps * 3.6;
  const ttcSeconds = closingMps > 1 ? effectiveGap / closingMps : Number.POSITIVE_INFINITY;

  // Reset conditions: target > 200m away OR closing <= 0 for 5s.
  let closingNonPositiveSince = prevState.closingNonPositiveSince;
  if (closingMps <= 0) {
    if (closingNonPositiveSince === null) closingNonPositiveSince = now;
  } else {
    closingNonPositiveSince = null;
  }

  if (gap > 200 || (closingNonPositiveSince !== null && now - closingNonPositiveSince >= CLOSING_RESET_HOLD_MS)) {
    return {
      state: {
        ...createProximityAlertState(),
        closingNonPositiveSince,
        lastWarningVoiceAt: prevState.lastWarningVoiceAt,
        lastCriticalVoiceAt: prevState.lastCriticalVoiceAt,
        lastHapticAt: prevState.lastHapticAt,
      },
      level: 'NONE',
      targetId: best.id,
      gapMeters: Math.round(gap),
      effectiveGapMeters: Math.round(effectiveGap),
      closingKmh: Math.round(closingKmh),
      ttcSeconds: Number.isFinite(ttcSeconds) ? Number(ttcSeconds.toFixed(1)) : null,
      gpsWeak: false,
      suppressedReason: gap > 200 ? 'target-beyond-200m' : 'closing-non-positive-5s',
      shouldSpeak: false,
      shouldVibrate: false,
    };
  }

  const isCritical =
    (effectiveGap <= 80 && ttcSeconds <= 4) ||
    (effectiveGap <= 30 && closingKmh >= 10);

  const isWarning =
    (effectiveGap <= 150 && ttcSeconds <= 8) ||
    (gap <= 80 && closingKmh >= 5);

  const rawLevel: ProximityAlertLevel = isCritical ? 'CRITICAL' : isWarning ? 'WARNING' : 'NONE';

  let nextLevel: ProximityAlertLevel = prevState.level;
  let deescalateSince = prevState.deescalateSince;

  if (levelRank(rawLevel) > levelRank(prevState.level)) {
    nextLevel = rawLevel;
    deescalateSince = null;
  } else if (levelRank(rawLevel) < levelRank(prevState.level)) {
    if (deescalateSince === null) {
      deescalateSince = now;
    } else if (now - deescalateSince >= DEESCALATE_HOLD_MS) {
      nextLevel = rawLevel;
      deescalateSince = null;
    }
  } else {
    deescalateSince = null;
  }

  let shouldSpeak = false;
  let shouldVibrate = false;
  let lastWarningVoiceAt = prevState.lastWarningVoiceAt;
  let lastCriticalVoiceAt = prevState.lastCriticalVoiceAt;
  let lastHapticAt = prevState.lastHapticAt;

  if (nextLevel === 'CRITICAL') {
    if (now - lastCriticalVoiceAt >= CRITICAL_VOICE_COOLDOWN_MS) {
      shouldSpeak = true;
      lastCriticalVoiceAt = now;
    }
    if (now - lastHapticAt >= HAPTIC_COOLDOWN_MS || prevState.level !== 'CRITICAL') {
      shouldVibrate = true;
      lastHapticAt = now;
    }
  } else if (nextLevel === 'WARNING') {
    if (now - lastWarningVoiceAt >= WARNING_VOICE_COOLDOWN_MS) {
      shouldSpeak = true;
      lastWarningVoiceAt = now;
    }
    if (prevState.level === 'NONE' || now - lastHapticAt >= HAPTIC_COOLDOWN_MS * 2) {
      shouldVibrate = true;
      lastHapticAt = now;
    }
  }

  return {
    state: {
      level: nextLevel,
      targetId: best.id,
      deescalateSince,
      closingNonPositiveSince,
      lastWarningVoiceAt,
      lastCriticalVoiceAt,
      lastHapticAt,
    },
    level: nextLevel,
    targetId: best.id,
    gapMeters: Math.round(gap),
    effectiveGapMeters: Math.round(effectiveGap),
    closingKmh: Math.round(closingKmh),
    ttcSeconds: Number.isFinite(ttcSeconds) ? Number(ttcSeconds.toFixed(1)) : null,
    gpsWeak: false,
    suppressedReason: null,
    shouldSpeak,
    shouldVibrate,
  };
}
