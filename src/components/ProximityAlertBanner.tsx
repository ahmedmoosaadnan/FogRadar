import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ProximityAlertSnapshot } from '../cloud/CloudContext';
import { Icon } from './Icons';

export function ProximityAlertBanner({
  alert,
  active,
}: {
  alert: ProximityAlertSnapshot;
  active: boolean;
}) {
  if (!active) return null;

  if (alert.level === 'WARNING' || alert.level === 'CRITICAL') {
    const isCritical = alert.level === 'CRITICAL';
    const gapText = alert.gapMeters !== null ? `${alert.gapMeters} m` : '—';
    const closingText = alert.closingKmh !== null ? `${alert.closingKmh} km/h` : '—';
    const ttcText = alert.ttcSeconds !== null ? `${alert.ttcSeconds.toFixed(1)} s` : '—';

    return (
      <View style={[s.banner, isCritical ? s.critical : s.warning]}>
        <Icon name="alert" color="#FFFFFF" size={22} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>
            {isCritical ? 'CRITICAL: COLLISION RISK AHEAD' : 'WARNING: VEHICLE CLOSING AHEAD'}
          </Text>
          <Text style={s.metrics}>
            Gap {gapText} · Closing {closingText} · TTC {ttcText}
          </Text>
        </View>
      </View>
    );
  }

  if (alert.gpsWeak) {
    return (
      <View style={[s.banner, s.weak]}>
        <Icon name="alert" color="#FDE68A" size={18} />
        <Text style={s.weakText}>GPS weak, alerts limited</Text>
      </View>
    );
  }

  return null;
}

const s = StyleSheet.create({
  banner: {
    width: '100%',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
  },
  critical: {
    backgroundColor: '#991B1B',
    borderColor: '#EF4444',
  },
  warning: {
    backgroundColor: '#92400E',
    borderColor: '#F59E0B',
  },
  weak: {
    backgroundColor: '#1E293B',
    borderColor: '#F59E0B',
    paddingVertical: 9,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  metrics: {
    color: '#FEF2F2',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
  },
  weakText: {
    color: '#FDE68A',
    fontSize: 12,
    fontWeight: '800',
  },
});
