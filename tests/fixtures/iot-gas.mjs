const identity = (device_id) => ({
  schema_version: 1,
  device_id,
  meter_id: 'meter_1',
  meter_profile: 'gas-turbine',
});

export const gasHeartbeat = (id) => ({ ...identity(id), event_type: 'heartbeat' });
export const gasCheckpoint = (id, scheduled_at, total = '70.000001') => ({
  ...identity(id),
  event_type: 'checkpoint',
  event_id: 'gas_' + scheduled_at.slice(0, 13).replaceAll('-', '') + 'Z',
  scheduled_at,
  started_at: scheduled_at,
  captured_at: scheduled_at.replace(/:00Z$/, ':02Z'),
  quality: 'valid',
  readings: { standard_volume_nm3: total },
});
export const gasLive = (id, captured_at) => ({
  ...identity(id),
  event_type: 'live',
  captured_at,
  quality: 'valid',
  readings: { temperature_c: '-1.25', standard_volume_nm3: '70.000001', pressure_kpa: '0' },
  alarms: ['flow_high', 'link_lost'],
});

export const gasTrend = (id, scheduled_at) => ({
  ...identity(id),
  event_type: 'trend',
  event_id: 'gast_' + scheduled_at.slice(0, 16).replace(/[-:]/g, '') + 'Z',
  scheduled_at,
  captured_at: scheduled_at.replace(/:00Z$/, ':01Z'),
  quality: 'valid',
  readings: { standard_volume_nm3: '70.000001', standard_flow_nm3h: '12.340000' },
});
