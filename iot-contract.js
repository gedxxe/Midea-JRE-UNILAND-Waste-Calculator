import { decimalText, scaledReading } from './numbers.js';

// A device RTC that lost power can restart at 2000. Readings before this date are rejected
// instead of being filed into a wrong slot; the firmware also refuses clocks before 2024.
export const IOT_EARLIEST_DEVICE_TIME = Date.UTC(2024, 0, 1);

export const IOT_SCHEDULE_WIB = [
  '06:00',
  '06:30',
  '07:00',
  '07:30',
  '08:00',
  '17:00',
  '17:30',
  '18:00',
  '18:30',
  '19:00',
];
export const IOT_GAS_PROFILES = ['gas-turbine'];
export const isIotGasProfile = (profile) => IOT_GAS_PROFILES.includes(profile);
export const IOT_GAS_HEARTBEAT_SECONDS = 15;
export const IOT_GAS_LIVE_SECONDS = 2;
export const IOT_GAS_RENEW_SECONDS = 20;
export const IOT_GAS_WATCH_SECONDS = 45;
// Contact newer than three gas heartbeats means the node itself is online.
export const IOT_GAS_SILENT_CONTACT_SECONDS = 3 * IOT_GAS_HEARTBEAT_SECONDS;
// A single open view makes roughly 500 requests per 15-minute window.
export const IOT_GAS_WATCH_REQUESTS_PER_WINDOW = 3000;
export const IOT_GAS_HOUR_MS = 3600000;
export const IOT_GAS_TREND_SECONDS = 300;
export const IOT_GAS_TREND_RETENTION_DAYS = 14;
// Firmware 4.2.0-rc.12 stores unacknowledged trend points in flash and resends them later,
// so a late point is accepted for the whole retention period instead of 15 minutes.
export const IOT_GAS_TREND_MAX_AGE_SECONDS = IOT_GAS_TREND_RETENTION_DAYS * 24 * 60 * 60;
// The first fresh sample inside the first two minutes of a slot belongs to that slot.
export const IOT_GAS_TREND_CAPTURE_WINDOW_SECONDS = 120;
export const IOT_GAS_ROLLOVER_NM3 = '100000000';
export const IOT_GAS_METRICS = {
  standard_volume_nm3: ['iotGasTotal', 'Nm³'],
  standard_flow_nm3h: ['iotGasStandard', 'Nm³/h'],
  actual_flow_m3h: ['iotGasActual', 'm³/h'],
  pressure_kpa: ['iotGasPressure', 'kPa'],
  temperature_c: ['iotGasTemperature', '°C'],
};
export const IOT_GAS_ALARMS = ['pressure_low', 'pressure_high', 'flow_high', 'link_lost'];
export const iotIdentifier = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
export const validIotName = (value) =>
  typeof value === 'string' &&
  value === value.trim() &&
  [...value].length <= 80 &&
  !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value);

// Connection details can be downloaded again without retrieving a device secret.
export function iotConnectionConfig(device, endpoint) {
  if (
    !device ||
    !['device_id', 'meter_id', 'meter_profile'].every((key) => iotIdentifier(device[key]))
  )
    return null;
  try {
    if (iotCloudEndpoint(new URL(endpoint).origin, { allowPrivate: true }) !== endpoint)
      return null;
  } catch {
    return null;
  }
  return (
    JSON.stringify(
      {
        schema_version: 1,
        endpoint,
        device_id: device.device_id,
        meter_id: device.meter_id,
        meter_profile: device.meter_profile,
        telemetry_interval_seconds: isIotGasProfile(device.meter_profile)
          ? IOT_GAS_HOUR_MS / 1000
          : IOT_TELEMETRY_INTERVAL_SECONDS,
        heartbeat_interval_seconds: isIotGasProfile(device.meter_profile)
          ? IOT_GAS_HEARTBEAT_SECONDS
          : IOT_HEARTBEAT_INTERVAL_SECONDS,
      },
      null,
      2,
    ) + '\n'
  );
}
export const IOT_CURRENT_FIELDS = ['current_a', 'current_l1_a', 'current_l2_a', 'current_l3_a'];
export const IOT_TELEMETRY_INTERVAL_SECONDS = 600;
export const IOT_DASHBOARD_POLL_MS = 600000;
export const IOT_MANUAL_COOLDOWN_SECONDS = 10;
export const IOT_MANUAL_TIMEOUT_SECONDS = 120;
export const IOT_HEARTBEAT_INTERVAL_SECONDS = 60;
export const IOT_PRESENCE_TIMEOUT_SECONDS = 180;
// Display only: keep exact wire strings and immutable retry hashes unchanged.
export function formatIotReading(value) {
  const scaled = scaledReading(value);
  if (scaled === null) return '-';
  const rounded = (scaled + 500n) / 1000n;
  const fraction = String(rounded % 1000n)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return String(rounded / 1000n) + (fraction ? '.' + fraction : '');
}
// Presence means recent authenticated HTTPS contact, not a working Modbus meter.
export function iotPresence(device, now) {
  if (!device.active) return 'disabled';
  if (!device.last_received_at) return 'unknown';
  const seen = Date.parse(device.last_received_at);
  if (!Number.isFinite(seen) || !Number.isFinite(now) || seen > now) return 'unknown';
  return now - seen < IOT_PRESENCE_TIMEOUT_SECONDS * 1000 ? 'connected' : 'offline';
}
export function validateIotHeartbeat(value) {
  const keys = ['schema_version', 'event_type', 'device_id', 'meter_id', 'meter_profile'];
  if (
    !value ||
    Array.isArray(value) ||
    value.schema_version !== 1 ||
    value.event_type !== 'heartbeat' ||
    Object.keys(value).some((key) => !keys.includes(key)) ||
    !keys.slice(2).every((key) => iotIdentifier(value[key]))
  )
    throw Error('INVALID_IOT_EVENT');
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}
// Currently selectable IDs from the reference node's MeterProfiles.h.
// Legacy IDs remain valid for existing sources, but are not suggested for new provisioning.
export const IOT_NODE_PROFILES = [
  'fort',
  'habuer',
  'acrel-adl400',
  'acrel-acr',
  'acrel-apm',
  'schneider-pm5100-dr',
  ...IOT_GAS_PROFILES,
];
export function iotCloudEndpoint(origin, { allowPrivate = false } = {}) {
  try {
    const url = new URL(origin);
    const host = url.hostname;
    if (url.protocol !== 'https:' || url.origin !== origin || /^localhost\.?$/.test(host))
      return null;
    if (allowPrivate) {
      const labels = host.replace(/\.$/, '').split('.');
      if (
        host.length > 253 ||
        labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      )
        return null;
    } else if (url.port || !host.includes('.') || /\.(local|internal)\.?$|^[\d.]+$/i.test(host)) {
      return null;
    }
    return new URL('/api/iot-ingest', url).href;
  } catch {
    return null;
  }
}
export function iotNodeConfig(device, credential, endpoint) {
  let origin;
  try {
    origin = new URL(endpoint).origin;
  } catch {
    return null;
  }
  if (
    iotCloudEndpoint(origin, { allowPrivate: true }) !== endpoint ||
    !/^[A-Za-z0-9_-]{43}$/.test(credential) ||
    !['device_id', 'meter_id', 'meter_profile'].every((key) => iotIdentifier(device?.[key]))
  )
    return null;
  const define = (key, value) => '#define ' + key + ' ' + JSON.stringify(value);
  return [
    '// Private device provisioning. Do not commit this file.',
    '#pragma once',
    '#define IOT_DEV_ENABLED 1',
    define('IOT_DEV_ENDPOINT', endpoint),
    define('IOT_DEV_DEVICE_ID', device.device_id),
    define('IOT_DEV_METER_ID', device.meter_id),
    define('IOT_DEV_METER_PROFILE', device.meter_profile),
    define('IOT_DEV_BEARER', credential),
    '',
  ].join('\n');
}
export const IOT_MAX_FUTURE_MS = 300000;

export function validateIotEvent(value, now = Date.now()) {
  const invalid = () => {
    throw Error('INVALID_IOT_EVENT');
  };
  const time = (text) => {
    if (typeof text !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(text))
      return invalid();
    const ms = Date.parse(text);
    if (
      !Number.isFinite(ms) ||
      new Date(ms).toISOString() !== text.replace('Z', '.000Z') ||
      ms > now + IOT_MAX_FUTURE_MS ||
      ms < IOT_EARLIEST_DEVICE_TIME
    )
      return invalid();
    return ms;
  };
  const keys = [
    'schema_version',
    'event_id',
    'device_id',
    'meter_id',
    'meter_profile',
    'event_type',
    'captured_at',
    'quality',
    'readings',
    'scheduled_at',
    'started_at',
  ];
  if (
    !value ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k)) ||
    value.schema_version !== 1 ||
    value.quality !== 'valid' ||
    !['telemetry', 'checkpoint'].includes(value.event_type)
  )
    return invalid();
  for (const field of ['event_id', 'device_id', 'meter_id', 'meter_profile'])
    if (!iotIdentifier(value[field])) return invalid();
  const captured = time(value.captured_at);
  const readingKeys = ['active_energy_kwh', ...IOT_CURRENT_FIELDS];
  if (
    !value.readings ||
    Array.isArray(value.readings) ||
    !Object.hasOwn(value.readings, 'active_energy_kwh') ||
    Object.keys(value.readings).some((key) => !readingKeys.includes(key)) ||
    Object.values(value.readings).some(
      (reading) => typeof reading !== 'string' || decimalText(reading) === null,
    ) ||
    (Object.hasOwn(value.readings, 'current_a') &&
      IOT_CURRENT_FIELDS.slice(1).some((key) => Object.hasOwn(value.readings, key)))
  )
    return invalid();
  if (value.event_type === 'checkpoint') {
    const scheduled = time(value.scheduled_at),
      started = time(value.started_at);
    const wib = new Date(scheduled + 7 * 3600000).toISOString().slice(11, 19);
    if (
      !IOT_SCHEDULE_WIB.some((t) => t + ':00' === wib) ||
      started < scheduled ||
      captured < started ||
      captured - scheduled > 5000 ||
      captured - started > 2000
    )
      return invalid();
  } else if (value.scheduled_at !== undefined || value.started_at !== undefined) return invalid();
  // Fixed key ordering makes reordered JSON retries identical; raw decimal text stays exact.
  return Object.fromEntries(
    keys
      .filter((k) => value[k] !== undefined)
      .map((k) => [
        k,
        k === 'readings'
          ? Object.fromEntries(
              readingKeys
                .filter((key) => Object.hasOwn(value.readings, key))
                .map((key) => [key, value.readings[key]]),
            )
          : value[k],
      ]),
  );
}

function invalidGasEvent() {
  throw Error('INVALID_IOT_EVENT');
}

function gasEventTime(value, now) {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value))
    return invalidGasEvent();
  const ms = Date.parse(value);
  if (
    !Number.isFinite(ms) ||
    new Date(ms).toISOString() !== value.replace('Z', '.000Z') ||
    ms > now + IOT_MAX_FUTURE_MS ||
    ms < IOT_EARLIEST_DEVICE_TIME
  )
    return invalidGasEvent();
  return ms;
}

function validGasReadings(readings) {
  return (
    readings &&
    !Array.isArray(readings) &&
    Object.hasOwn(readings, 'standard_volume_nm3') &&
    Object.entries(readings).every(
      ([key, reading]) =>
        Object.hasOwn(IOT_GAS_METRICS, key) &&
        typeof reading === 'string' &&
        (key === 'temperature_c' ? /^-?\d+(?:\.\d{1,6})?$/ : /^\d+(?:\.\d{1,6})?$/).test(reading),
    )
  );
}

function orderedGasEvent(value, keys) {
  return Object.fromEntries(
    keys
      .filter((key) => Object.hasOwn(value, key))
      .map((key) => [
        key,
        key === 'readings'
          ? Object.fromEntries(
              Object.keys(IOT_GAS_METRICS)
                .filter((metric) => Object.hasOwn(value.readings, metric))
                .map((metric) => [metric, value.readings[metric]]),
            )
          : value[key],
      ]),
  );
}

export function validateIotGasTrendEvent(value, now = Date.now()) {
  const keys = [
    'schema_version',
    'device_id',
    'meter_id',
    'meter_profile',
    'event_type',
    'event_id',
    'scheduled_at',
    'captured_at',
    'quality',
    'readings',
  ];
  if (
    !value ||
    Array.isArray(value) ||
    keys.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).length !== keys.length ||
    value.schema_version !== 1 ||
    value.quality !== 'valid' ||
    value.event_type !== 'trend' ||
    !isIotGasProfile(value.meter_profile) ||
    !['device_id', 'meter_id', 'meter_profile'].every((key) => iotIdentifier(value[key])) ||
    !validGasReadings(value.readings) ||
    !Object.hasOwn(value.readings, 'standard_flow_nm3h')
  )
    return invalidGasEvent();
  const scheduled = gasEventTime(value.scheduled_at, now);
  const captured = gasEventTime(value.captured_at, now);
  const eventId = 'gast_' + value.scheduled_at.slice(0, 16).replace(/[-:]/g, '') + 'Z';
  if (
    scheduled % (IOT_GAS_TREND_SECONDS * 1000) ||
    value.event_id !== eventId ||
    captured < scheduled ||
    captured - scheduled > IOT_GAS_TREND_CAPTURE_WINDOW_SECONDS * 1000
  )
    return invalidGasEvent();
  return orderedGasEvent(value, keys);
}

export function validateIotGasEvent(value, now = Date.now()) {
  if (value?.event_type === 'trend') return validateIotGasTrendEvent(value, now);
  const keys = [
    'schema_version',
    'device_id',
    'meter_id',
    'meter_profile',
    'event_type',
    'captured_at',
    'quality',
    'readings',
  ];
  const live = value?.event_type === 'live';
  if (live) keys.push('alarms');
  else keys.push('event_id', 'scheduled_at', 'started_at');
  if (
    !value ||
    Array.isArray(value) ||
    value.schema_version !== 1 ||
    value.quality !== 'valid' ||
    (!live && value.event_type !== 'checkpoint') ||
    !['device_id', 'meter_id', 'meter_profile'].every((key) => iotIdentifier(value[key])) ||
    !isIotGasProfile(value.meter_profile) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    return invalidGasEvent();
  const captured = gasEventTime(value.captured_at, now);
  if (!validGasReadings(value.readings)) return invalidGasEvent();
  if (live) {
    if (
      Object.hasOwn(value, 'alarms') &&
      (!Array.isArray(value.alarms) ||
        value.alarms.some((alarm) => !IOT_GAS_ALARMS.includes(alarm)))
    )
      return invalidGasEvent();
  } else {
    const scheduled = gasEventTime(value.scheduled_at, now),
      started = gasEventTime(value.started_at, now);
    const eventId = 'gas_' + value.scheduled_at.slice(0, 13).replaceAll('-', '') + 'Z';
    if (
      scheduled % IOT_GAS_HOUR_MS ||
      value.event_id !== eventId ||
      started < scheduled ||
      captured < started ||
      captured - scheduled > 5000 ||
      captured - started > 2000
    )
      return invalidGasEvent();
  }
  return orderedGasEvent(value, keys);
}

export function iotGasHourlyConsumption(
  records,
  start,
  modulus = IOT_GAS_ROLLOVER_NM3,
  { hours = 24, asText = false } = {},
) {
  const scale = (text) => {
    if (typeof text !== 'string' || !/^\d+(?:\.\d{1,6})?$/.test(text)) return null;
    const [whole, fraction = ''] = text.split('.');
    return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
  };
  const limit = scale(String(modulus));
  const totals = new Map(
    records.map((record) => [Date.parse(record.hour), scale(record.standard_volume_nm3)]),
  );
  return Array.from({ length: hours }, (_, index) => {
    const hour = start + index * IOT_GAS_HOUR_MS;
    const before = totals.get(hour),
      after = totals.get(hour + IOT_GAS_HOUR_MS);
    if (before == null || after == null) return null;
    const delta =
      after >= before
        ? after - before
        : limit > 0n && before <= limit && before * 10n > limit * 9n && after * 10n < limit
          ? limit - before + after
          : null;
    if (delta === null) return null;
    if (asText) {
      const fraction = String(delta % 1000000n)
        .padStart(6, '0')
        .replace(/0+$/, '');
      return String(delta / 1000000n) + (fraction ? '.' + fraction : '');
    }
    const result = Number(delta) / 1000000;
    return Number.isFinite(result) ? result : null;
  });
}
