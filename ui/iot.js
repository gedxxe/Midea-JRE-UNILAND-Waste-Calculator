import { $, node, svgNode, panelIcon } from './dom.js';
import { confirmMeterConfigChange } from './step-up-confirm.js';
import { openPageView } from './navigation.js';
import { t, getLanguage } from '../i18n/index.js';
import { createIotGasView, iotGasMetric } from './iot-gas.js';
import {
  IOT_SCHEDULE_WIB,
  IOT_CURRENT_FIELDS,
  IOT_NODE_PROFILES,
  isIotGasProfile,
  iotNodeConfig,
  iotConnectionConfig,
  validIotName,
  iotPresence,
  IOT_DASHBOARD_POLL_MS,
  IOT_MANUAL_COOLDOWN_SECONDS,
  IOT_MANUAL_TIMEOUT_SECONDS,
  formatIotReading,
} from '../iot-contract.js';

export function createIotReading({ request, opened, getUser }) {
  let identity = 0,
    scope = 0,
    managing = false,
    editingId = null,
    cardReady = false,
    purgeReady = false,
    headerReady = false,
    gatewayReady = false,
    editingGateway = null,
    provisioning = null,
    cloudEndpoint = null,
    writeController,
    controller,
    timer,
    presenceTimer,
    buttonTimer,
    statusTimer,
    statusController,
    reloadTimer,
    controls = [],
    checked = false,
    serverMillis = NaN,
    clockStarted = 0,
    manualEnabled = false,
    readNotice = '',
    requestLocks = new Map(),
    manualController,
    manualBusy = false,
    lastReloadAt = -Infinity,
    hasPending = false,
    presenceBadges = [];
  const dialog = $('iot-dialog');
  const gasView = createIotGasView({
    request,
    getUser,
    canRun: () => dialog.open && !document.hidden && !!getUser(),
  });
  const gasOption = node('option');
  gasOption.value = 'gas-turbine';
  const clockNow = () => serverMillis + performance.now() - clockStarted;
  function setClock(time) {
    serverMillis = Date.parse(time);
    clockStarted = performance.now();
  }
  function stopPresence() {
    clearTimeout(presenceTimer);
    presenceBadges = [];
  }
  function paintPresence(now) {
    for (const {
      device,
      badge,
      transport,
      contact,
      heard,
      date,
      capture,
      relative,
      freshness,
      interval,
    } of presenceBadges) {
      const status = iotPresence(device, checked ? now : NaN);
      badge.dataset.state = status;
      badge.textContent = t(
        {
          connected: 'iotConnected',
          gateway: 'iotConnectedGateway',
          offline: 'iotOffline',
          disabled: 'iotDisabled',
          unknown: 'iotUnknown',
        }[status],
      );
      transport.hidden = !gatewayReady || !device.last_transport;
      if (!transport.hidden) {
        const gateway = device.last_gateway_id;
        const hasNode = gateway && gateway === device.lora_gateway_id && device.lora_node_id;
        const label =
          device.last_transport === 'wifi' ? 'iotWifi' : hasNode ? 'iotLoraViaNode' : 'iotLoraVia';
        transport.textContent = t('iotLastTransport', {
          transport: t(label, {
            gateway: device.gateway_display_name || gateway,
            node: device.lora_node_id,
          }),
        });
      }
      if (contact)
        contact.textContent = !device.active
          ? t('iotRevoked')
          : device.last_received_at
            ? t('iotLastContact') + ': ' + date(device.last_received_at)
            : t('iotNeverReceived');
      heard.hidden = !device.active || !device.gateway_contact_at;
      if (!heard.hidden)
        heard.textContent = t('iotGatewayContact', { time: date(device.gateway_contact_at) });
      if (capture && Number.isFinite(now)) {
        const age = Math.max(0, now - Date.parse(capture.dateTime));
        const minutes = Math.floor(age / 60000);
        const [unit, divisor] =
          minutes < 60 ? ['minute', 1] : minutes < 1440 ? ['hour', 60] : ['day', 1440];
        const text = relative.format(-Math.floor(minutes / divisor), unit);
        if (capture.textContent !== text) capture.textContent = text;
        if (freshness) {
          // Device clocks may trail the server; allow two minutes before a missed upload.
          const stale = age >= interval + 120000;
          freshness.dataset.state = stale ? 'stale' : 'live';
          freshness.textContent = t(stale ? 'iotGasStaleChip' : 'iotGasLiveChip');
        }
      }
    }
  }
  // Samples keep ageing on the last server time while the server cannot be reached.
  function watchPresence() {
    clearTimeout(presenceTimer);
    paintPresence(clockNow());
    if (dialog.open && !document.hidden && presenceBadges.length)
      presenceTimer = setTimeout(watchPresence, 5000);
  }
  const currentText = (readings) =>
    IOT_CURRENT_FIELDS.filter((key) => readings[key] !== undefined)
      .map(
        (key) =>
          (key === 'current_a' ? '' : key.slice(8, 10).toUpperCase() + ' ') +
          formatIotReading(readings[key]) +
          ' A',
      )
      .join(' · ') || t('iotNotSent');
  function stopButtons() {
    clearInterval(buttonTimer);
    buttonTimer = null;
  }
  // React Bits FuseButton outline adapted for a cooldown, not a delayed action/Undo.
  // David Haz, MIT + Commons Clause: asset/licenses/react-bits.txt.
  function fuse(button) {
    const svg = svgNode('svg', { class: 'iot-read-rim', 'aria-hidden': 'true' });
    svg.append(
      svgNode('rect', {
        x: 1,
        y: 1,
        width: 'calc(100% - 2px)',
        height: 'calc(100% - 2px)',
        rx: 13,
        pathLength: 1,
      }),
    );
    button.append(svg);
  }
  function paintButtons() {
    hasPending = false;
    const now = clockNow();
    for (const { d, read, label, count } of controls) {
      const requested = Date.parse(d.refresh_requested_at);
      const remaining = Math.max(0, requested + IOT_MANUAL_COOLDOWN_SECONDS * 1000 - now);
      const localRemaining = Math.max(0, (requestLocks.get(d.device_id) || 0) - performance.now());
      const cooldown = Math.max(Number.isFinite(remaining) ? remaining : 0, localRemaining) / 1000;
      const pending =
        !!d.refresh_pending &&
        Number.isFinite(now) &&
        now - requested < IOT_MANUAL_TIMEOUT_SECONDS * 1000;
      hasPending ||= pending;
      const presence = iotPresence(d, checked ? now : NaN);
      const connected = presence === 'connected';
      const state = manualBusy
        ? 'requesting'
        : pending
          ? 'pending'
          : cooldown > 0
            ? 'cooldown'
            : !connected
              ? 'offline'
              : 'ready';
      read.dataset.state = state;
      read.disabled = managing || !manualEnabled || state !== 'ready';
      read.setAttribute('aria-busy', String(state === 'requesting' || pending));
      read.style.setProperty(
        '--iot-progress',
        String(Math.min(1, cooldown / IOT_MANUAL_COOLDOWN_SECONDS)),
      );
      label.textContent = t(
        state === 'requesting' ? 'iotRequesting' : pending ? 'iotWaiting' : 'iotReadNow',
      );
      count.textContent = cooldown > 0 ? Math.ceil(cooldown) + 's' : '';
      read.title = t(
        pending
          ? 'iotWaiting'
          : !checked
            ? 'iotUnknown'
            : presence === 'gateway'
              ? 'iotReadDirect'
              : !connected
                ? 'iotOffline'
                : 'iotReadNow',
      );
      read.setAttribute(
        'aria-label',
        read.title + (cooldown > 0 ? ' ' + Math.ceil(cooldown) + 's' : ''),
      );
    }
  }
  function scheduleStatus() {
    clearTimeout(statusTimer);
    if (dialog.open && !document.hidden && (hasPending || $('iot-auto').checked))
      statusTimer = setTimeout(refreshStatus, hasPending ? 7500 : 60000);
  }
  async function refreshStatus() {
    if (!dialog.open || document.hidden) return;
    statusController?.abort();
    const active = new AbortController();
    statusController = active;
    const epoch = identity;
    const timeout = setTimeout(() => active.abort(), 20000);
    try {
      const archived =
        $('iot-show-archived').checked && getUser()?.role === 'admin' ? '&include_archived=1' : '';
      const data = await request('/api/iot-readings?status_only=1' + archived, {
        signal: active.signal,
      });
      if (
        epoch !== identity ||
        statusController !== active ||
        active.signal.aborted ||
        !dialog.open
      )
        return;
      const wasPending = presenceBadges.some(({ device }) => device.refresh_pending);
      let completed = false;
      if (!data.enabled) throw Error('IOT_NOT_CONFIGURED');
      const recovered = !checked;
      checked = true;
      manualEnabled = !!data.connection?.manual_refresh_enabled;
      for (const { device } of presenceBadges) {
        const latest = data.devices.find((item) => item.device_id === device.device_id);
        if (latest) {
          completed ||=
            !!device.refresh_pending && !!latest.refresh_completed_at && !latest.refresh_pending;
          Object.assign(device, latest);
        } else device.active = false;
      }
      setClock(data.server_time);
      watchPresence();
      paintButtons();
      if (completed || recovered) {
        if (completed) readNotice = '';
        void refresh();
      } else if (wasPending && !hasPending) {
        readNotice = 'iotReadExpired';
        $('iot-status').textContent = t(readNotice);
      }
    } catch {
      if (epoch === identity && statusController === active && dialog.open) {
        checked = false;
        watchPresence();
        paintButtons();
        $('iot-status').textContent = t('iotLoadFailed');
      }
    } finally {
      clearTimeout(timeout);
      if (statusController === active) {
        statusController = null;
        scheduleStatus();
      }
    }
  }
  // The browser queues one command. A database GET is not a meter reading.
  async function requestNow(deviceId) {
    const control = controls.find(({ d }) => d.device_id === deviceId);
    paintButtons();
    if (manualBusy || managing || !control || control.read.disabled || !dialog.open || !getUser())
      return;
    const generation = scope;
    manualBusy = true;
    requestLocks.set(deviceId, performance.now() + IOT_MANUAL_COOLDOWN_SECONDS * 1000);
    readNotice = '';
    paintButtons();
    manualController = new AbortController();
    const active = manualController;
    const timeout = setTimeout(() => active.abort(), 20000);
    $('iot-status').textContent = t('iotRequesting');
    try {
      const result = await request('/api/iot-refresh', {
        body: { device_id: deviceId },
        signal: active.signal,
      });
      if (
        scope === generation &&
        manualController === active &&
        !active.signal.aborted &&
        dialog.open
      ) {
        if (result.queued !== true || !Number.isFinite(Date.parse(result.requested_at)))
          throw Error('INVALID_ACK');
        control.d.refresh_requested_at = result.requested_at;
        control.d.refresh_completed_at = null;
        control.d.refresh_pending = true;
        readNotice = 'iotQueued';
        $('iot-status').textContent = t('iotQueued');
      }
    } catch (error) {
      if (scope === generation && manualController === active && dialog.open) {
        readNotice =
          {
            REFRESH_PENDING: 'iotWaiting',
            REFRESH_COOLDOWN: 'iotCooling',
            DEVICE_OFFLINE: 'iotOffline',
          }[error.message] || 'iotRequestUnconfirmed';
        $('iot-status').textContent = t(readNotice);
      }
    } finally {
      clearTimeout(timeout);
      if (manualController === active) {
        manualController = null;
        manualBusy = false;
        paintButtons();
        if (scope === generation && dialog.open) void refreshStatus();
      }
    }
  }
  function clearCredential() {
    provisioning = null;
    $('iot-key').value = '';
    $('iot-endpoint').value = '';
    $('iot-key-device').textContent = '';
    $('iot-config-download').disabled = true;
    $('iot-credential').hidden = true;
  }
  function download(text, name, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = node('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function editorControls() {
    for (const field of $('iot-device-form').querySelectorAll('input,select,button'))
      field.disabled = managing;
    $('iot-plant').disabled = managing || !!editingId;
    for (const id of ['iot-source-id', 'iot-meter-id', 'iot-profile']) $(id).readOnly = !!editingId;
    $('iot-display-name').disabled = managing || !cardReady;
    for (const field of $('iot-gateway-form').querySelectorAll('input,button'))
      field.disabled = managing;
    $('iot-add-gateway').disabled = managing || !gatewayReady || !cloudEndpoint;
  }
  function edit(device = null) {
    clearCredential();
    editingId = device?.device_id || null;
    $('iot-device-form').reset();
    $('iot-gateway-form').hidden = true;
    $('iot-display-name').value = device?.display_name || '';
    $('iot-location').value = device?.location || '';
    if (device)
      for (const [id, key] of [
        ['iot-source-id', 'device_id'],
        ['iot-meter-id', 'meter_id'],
        ['iot-profile', 'meter_profile'],
        ['iot-plant', 'plant'],
      ])
        $(id).value = device[key];
    $('iot-submit').dataset.i18n = editingId ? 'iotSaveName' : 'iotCreate';
    $('iot-submit').textContent = t($('iot-submit').dataset.i18n);
    $('iot-binding-help').dataset.i18n = editingId ? 'iotNameHelp' : 'iotBindingHelp';
    $('iot-binding-help').textContent = t($('iot-binding-help').dataset.i18n);
    editorControls();
    $('iot-device-form').hidden = false;
    $(editingId ? 'iot-display-name' : 'iot-source-id').focus();
  }
  function clearManagement(resetAccount = false) {
    gasView.clear({ endDialog: true, resetAccount });
    gasOption.remove();
    scope++;
    manualController?.abort();
    manualController = null;
    statusController?.abort();
    statusController = null;
    clearTimeout(statusTimer);
    clearTimeout(reloadTimer);
    manualBusy = false;
    stopButtons();
    controls = [];
    checked = false;
    writeController?.abort();
    managing = false;
    cloudEndpoint = null;
    editingId = null;
    cardReady = false;
    purgeReady = false;
    headerReady = false;
    gatewayReady = false;
    editingGateway = null;
    $('iot-add-gateway').hidden = true;
    $('iot-gateway-form').hidden = true;
    $('iot-gateway-form').reset();
    $('iot-show-archived').checked = false;
    $('iot-archived-control').hidden = true;
    $('iot-add').disabled = true;
    clearCredential();
    $('iot-management').hidden = true;
    $('iot-device-form').hidden = true;
    $('iot-device-form').reset();
    $('iot-manage-status').textContent = '';
    $('iot-cloud-status').textContent = '';
  }
  function reset() {
    stopButtons();
    hasPending = false;
    readNotice = '';
    requestLocks.clear();
    lastReloadAt = -Infinity;
    stopPresence();
    clearManagement(true);
    identity++;
    controller?.abort();
    clearTimeout(timer);
    $('iot-data').replaceChildren();
    $('iot-status').textContent = '';
    $('iot-auto').checked = false;
    dialog.close();
  }
  async function refresh() {
    statusController?.abort();
    statusController = null;
    clearTimeout(statusTimer);
    clearTimeout(reloadTimer);
    stopButtons();
    clearTimeout(presenceTimer);
    clearTimeout(timer);
    controller?.abort();
    controller = new AbortController();
    const epoch = ++identity;
    const active = controller;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      active.abort();
    }, 20000);
    const formatter = new Intl.DateTimeFormat(getLanguage(), {
      timeZone: 'Asia/Jakarta',
      dateStyle: 'medium',
      timeStyle: 'medium',
      hourCycle: 'h23',
    });
    const date = (value) => formatter.format(new Date(value)) + ' WIB';
    const relative = new Intl.RelativeTimeFormat(getLanguage(), {
      style: 'short',
      numeric: 'auto',
    });
    $('iot-refresh').disabled = true;
    $('iot-status').textContent = t('iotLoading');
    try {
      const query = new URLSearchParams();
      if ($('iot-show-archived').checked && getUser()?.role === 'admin')
        query.set('include_archived', '1');
      if ($('iot-kind').value) query.set('event_type', $('iot-kind').value);
      const data = await request('/api/iot-readings?' + query, { signal: controller.signal });
      if (epoch !== identity || !dialog.open) return;
      $('iot-management').hidden = !data.enabled || getUser()?.role !== 'admin';
      cloudEndpoint = data.connection?.endpoint || null;
      cardReady = data.connection?.card_management_ready === true;
      purgeReady = data.connection?.purge_ready === true;
      headerReady = data.connection?.credential_download_ready === true;
      gatewayReady = data.connection?.gateway_ready === true;
      $('iot-add-gateway').hidden = !gatewayReady;
      $('iot-location-label').hidden = !gatewayReady;
      if (!gatewayReady) $('iot-gateway-form').hidden = true;
      editorControls();
      $('iot-archived-control').hidden = getUser()?.role !== 'admin' || !cardReady;
      manualEnabled = !!data.connection?.manual_refresh_enabled;
      const gasReady = data.connection?.gas_ready === true;
      const profileOptions = $('iot-node-profiles');
      if (gasReady) {
        gasOption.label = t('iotGasProfile');
        profileOptions.append(gasOption);
      } else gasOption.remove();
      for (const [id, key] of []) {
        $(id).dataset.i18n = key;
        $(id).textContent = t(key);
      }
      checked = true;
      $('iot-add').disabled = managing || !cloudEndpoint;
      $('iot-cloud-status').textContent =
        getUser()?.role === 'admin' && !data.connection?.endpoint ? t('iotCloudMissing') : '';
      if (getUser()?.role === 'admin' && !cardReady)
        $('iot-cloud-status').textContent = [
          $('iot-cloud-status').textContent,
          t('iotManagementNotReady'),
        ]
          .filter(Boolean)
          .join(' ');
      const host = $('iot-data');
      const focusedCard = document.activeElement.closest('.iot-device-card');
      const focusKey = focusedCard && document.activeElement.dataset.iotFocus;
      const focusDevice = focusedCard?.dataset.iotDevice;
      const openInfo = new Set(
        Array.from(
          host.querySelectorAll('.iot-device-info[open]'),
          (details) => details.closest('.iot-device-card').dataset.iotDevice,
        ),
      );
      hasPending = false;
      stopPresence();
      gasView.clear();
      host.replaceChildren();
      const notice =
        readNotice ||
        (!data.enabled
          ? 'iotNotConfigured'
          : !data.devices.length && !data.gateways?.length
            ? 'iotNoDevices'
            : !data.readings.length && $('iot-kind').value
              ? 'iotNoMatches'
              : null);
      $('iot-status').textContent = notice ? t(notice) : '';
      if (data.enabled) {
        if (data.connection?.gas_ready === false)
          host.append(node('p', t('iotGasNotReady'), 'iot-meta'));
        const groups = Object.fromEntries(
          [
            ['power', 'zap', 'iotPowerMeters'],
            ['flow', 'flame', 'iotFlowMeters'],
          ].map(([key, icon, label]) => {
            const section = node('section', null, 'iot-group iot-group-' + key);
            const heading = node('h3');
            heading.id = 'iot-group-' + key;
            section.setAttribute('aria-labelledby', heading.id);
            const count = node('span', null, 'iot-group-count');
            heading.append(panelIcon(icon), t(label), count);
            const list = node('div', null, 'iot-devices');
            section.append(heading, list);
            return [key, { section, list, count }];
          }),
        );
        const interval = Number(data.connection?.telemetry_interval_seconds);
        controls = [];
        for (const d of data.devices) {
          const gas = isIotGasProfile(d.meter_profile);
          const card = node('section', null, 'iot-device-card');
          card.dataset.iotDevice = d.device_id;
          const heading = node('div', null, 'iot-card-heading');
          const name = node('div');
          const chips = node('div', null, 'iot-chips');
          const badge = node('span', null, 'iot-presence');
          const transport = node('span', null, 'iot-presence');
          transport.hidden = true;
          const contact = node('p', null, 'iot-meta');
          const heard = node('p', null, 'iot-meta');
          const timestamp = d.latest_reading?.captured_at;
          const capture = timestamp && node('time', date(timestamp), 'iot-meta');
          if (capture) {
            capture.dateTime = timestamp;
            capture.title = date(timestamp);
          }
          const freshness =
            !gas && capture && interval > 0 ? node('span', null, 'iot-presence') : null;
          presenceBadges.push({
            device: d,
            badge,
            transport,
            contact,
            heard,
            date,
            capture,
            relative,
            freshness,
            interval: interval * 1000,
          });
          name.append(
            node('h3', d.display_name || d.device_id),
            node(
              'p',
              [d.plant, gas ? t('iotGasProfile') : t('iotPowerProfile')]
                .filter(Boolean)
                .join(' · '),
              'iot-meta',
            ),
          );
          if (d.location) name.append(node('p', d.location, 'iot-meta'));
          chips.append(badge, transport);
          if (d.archived_at) chips.append(node('span', t('iotRemoved'), 'iot-presence'));
          heading.append(name, chips);
          card.append(heading);
          const reading = node('div', null, 'iot-card-reading');
          if (!gas) card.append(reading);
          if (!gas && d.latest_reading) {
            const latest = d.latest_reading;
            reading.append(
              node('p', t('iotLatest'), 'iot-meta'),
              node(
                'strong',
                formatIotReading(latest.readings.active_energy_kwh) + ' kWh',
                'iot-reading',
              ),
            );
            reading.append(node('p', t('iotCurrent') + ': ' + currentText(latest.readings)));
          } else if (!gas) reading.append(node('p', t('iotNoReadings'), 'iot-meta'));
          if (!gas && capture) {
            const sample = node('div', null, 'iot-chips iot-sample');
            if (freshness) sample.append(freshness);
            sample.append(capture);
            reading.append(sample);
          }
          const details = node('details', null, 'panel-help iot-device-info');
          details.open = openInfo.has(d.device_id);
          const summary = node('summary', t('iotDeviceInfo'));
          summary.dataset.iotFocus = 'info';
          details.append(
            summary,
            contact,
            heard,
            node('p', [d.device_id, d.meter_id + ' / ' + d.meter_profile].join(' · '), 'iot-meta'),
          );
          for (const [key, value] of [
            ['iotLastWifi', d.last_wifi_at],
            ['iotLastLora', d.last_lora_at],
          ]) {
            if (value) details.append(node('p', t(key, { time: date(value) }), 'iot-meta'));
          }
          if (timestamp)
            details.append(node('p', t('iotCaptured') + ': ' + date(timestamp), 'iot-meta'));
          if (gas && d.latest_reading?.readings?.standard_volume_nm3 !== undefined)
            details.append(
              node(
                'p',
                t('iotGasCheckpointTotal') +
                  ' · ' +
                  iotGasMetric(d.latest_reading.readings, 'standard_volume_nm3'),
                'iot-meta',
              ),
            );
          if (!gas && d.latest_reading?.received_at)
            details.append(
              node('p', t('iotReceived') + ': ' + date(d.latest_reading.received_at), 'iot-meta'),
            );
          card.append(details);
          const actions = node('div', null, 'iot-actions');
          const read = node('button', null, 'button primary iot-read-now');
          read.type = 'button';
          read.dataset.iotFocus = 'read';
          const glyph = node('span', '↻', 'iot-read-glyph');
          glyph.setAttribute('aria-hidden', 'true');
          const label = node('span', t('iotReadNow'), 'iot-read-label');
          const count = node('span', '', 'iot-read-count');
          count.setAttribute('aria-hidden', 'true');
          read.append(glyph, label, count);
          fuse(read);
          read.addEventListener('click', () => void requestNow(d.device_id));
          if (!gas && getUser()?.role === 'admin' && data.connection?.manual_refresh_enabled) {
            actions.append(read);
            controls.push({ d, read, label, count });
            if (d.refresh_pending) hasPending = true;
          }
          if (getUser()?.role === 'admin') {
            const config = iotConnectionConfig(d, cloudEndpoint);
            const connectionButton = node('button', t('iotConnectionJson'), 'button secondary');
            connectionButton.type = 'button';
            connectionButton.dataset.iotAction = 'config';
            connectionButton.dataset.iotFocus = 'config';
            connectionButton.disabled = managing || !config;
            connectionButton.addEventListener('click', () =>
              download(
                config,
                'iot-connection-' + d.device_id + '.json',
                'application/json;charset=utf-8',
              ),
            );
            actions.append(connectionButton);
            // The same private header as on creation, rebuilt from the stored key.
            if (headerReady && !d.archived_at) {
              const header = node('button', t('iotDownloadConfig'), 'button secondary');
              header.type = 'button';
              header.dataset.iotAction = 'header';
              header.dataset.iotFocus = 'header';
              header.disabled = managing || !d.active || !d.credential_stored;
              header.addEventListener('click', () => void downloadHeader(d));
              actions.append(header);
              if (d.active && !d.credential_stored)
                card.append(node('p', t('iotHeaderNeedsKey'), 'iot-meta'));
            }
            if (gatewayReady && d.lora_node_id && d.active && !d.archived_at) {
              const lora = actionButton(
                'iotDownloadLora',
                () => void manage({ action: 'lora_credential', device_id: d.device_id }),
              );
              lora.dataset.iotFocus = 'lora';
              actions.append(lora);
            }
            const editButton = node('button', t('iotEdit'), 'button secondary');
            editButton.type = 'button';
            editButton.dataset.iotAction = 'edit';
            editButton.dataset.iotFocus = 'edit';
            editButton.disabled = managing || !cardReady || !!d.archived_at;
            editButton.addEventListener('click', () => edit(d));
            actions.append(editButton);
            for (const action of d.archived_at ? ['restore'] : ['rotate', 'revoke', 'delete']) {
              const labels = {
                rotate: 'iotRotate',
                revoke: 'iotDisable',
                delete: 'iotRemove',
                restore: 'iotRestore',
              };
              const confirms = {
                rotate: 'iotRotateConfirm',
                revoke: 'iotDisableConfirm',
                delete: 'iotRemoveConfirm',
                restore: 'iotRestoreConfirm',
              };
              const button = node('button', t(labels[action]), 'button secondary');
              button.type = 'button';
              button.dataset.iotAction = action;
              button.dataset.iotFocus = action;
              button.disabled =
                managing ||
                (action === 'revoke' && !d.active) ||
                (['delete', 'restore'].includes(action) && !cardReady);
              button.addEventListener('click', () => {
                if (window.confirm(t(confirms[action])))
                  void manage({ action, device_id: d.device_id });
              });
              actions.append(button);
            }
            if (d.archived_at && purgeReady) {
              const purge = node('button', t('iotPurge'), 'button secondary danger');
              purge.type = 'button';
              purge.dataset.iotAction = 'purge';
              purge.dataset.iotFocus = 'purge';
              purge.disabled = managing;
              purge.addEventListener('click', async () => {
                const epoch = scope;
                const answer = await confirmMeterConfigChange({
                  title: t('iotPurgeTitle', { device: d.device_id }),
                  summaryLines: [
                    [d.display_name, d.device_id, d.meter_id, d.plant].filter(Boolean).join(' · '),
                  ],
                  questionKey: 'iotPurgeQuestion',
                  submitKey: 'iotPurge',
                  typedConfirm: { expected: d.device_id, labelKey: 'iotPurgeTypeId' },
                });
                if (!answer || epoch !== scope) return;
                void manage({
                  action: 'purge',
                  device_id: d.device_id,
                  confirm_device_id: answer.typed,
                  password: answer.password,
                });
              });
              actions.append(purge);
            }
          }
          if (actions.childElementCount) card.append(actions);
          if (gas) gasView.add(card, d, gasReady);
          groups[gas ? 'flow' : 'power'].list.append(card);
        }
        for (const { section, list, count } of Object.values(groups)) {
          if (!list.childElementCount) continue;
          count.textContent = String(list.childElementCount);
          host.append(section);
        }
        if (gatewayReady && data.gateways?.length) host.append(renderGateways(data.gateways, date));
        gasView.mounted();
        const wrap = node('div', null, 'iot-scroll'),
          table = node('table', null, 'iot-table');
        const head = node('tr');
        for (const k of [
          'iotDevice',
          'iotCaptured',
          'iotReceived',
          'iotKind',
          'iotEnergy',
          'iotCurrent',
        ])
          head.append(node('th', t(k)));
        const thead = node('thead');
        thead.append(head);
        table.append(thead);
        const body = node('tbody');
        for (const r of data.readings) {
          const tr = node('tr');
          for (const v of [
            r.device_id,
            date(r.captured_at),
            date(r.received_at),
            t(r.event_type === 'checkpoint' ? 'iotCheckpoint' : 'iotTelemetry'),
            formatIotReading(r.payload.readings.active_energy_kwh) + ' kWh',
            currentText(r.payload.readings),
          ])
            tr.append(node('td', v));
          body.append(tr);
        }
        table.append(body);
        wrap.append(table);
        if (data.readings.length) {
          table.createCaption().textContent = t('iotRecent');
          wrap.tabIndex = 0;
          wrap.setAttribute('role', 'region');
          wrap.setAttribute('aria-label', t('iotRecent'));
          host.append(wrap);
        }
        setClock(data.server_time);
        watchPresence();
        paintButtons();
        if (focusKey) {
          const target = host.querySelector(
            `[data-iot-device="${CSS.escape(focusDevice)}"] [data-iot-focus="${focusKey}"]`,
          );
          target?.focus({ preventScroll: true });
        }
        if (controls.length && !document.hidden) buttonTimer = setInterval(paintButtons, 1000);
      }
    } catch (error) {
      if (epoch === identity && (error.name !== 'AbortError' || timedOut)) {
        checked = false;
        watchPresence();
        paintButtons();
        gasView.mounted();
        $('iot-status').textContent = t('iotLoadFailed');
      }
    } finally {
      clearTimeout(timeout);
      if (epoch === identity) {
        const remaining = Math.max(
          0,
          IOT_MANUAL_COOLDOWN_SECONDS * 1000 - (performance.now() - lastReloadAt),
        );
        $('iot-refresh').disabled = remaining > 0;
        if (dialog.open && !document.hidden) {
          if ($('iot-auto').checked) timer = setTimeout(refresh, IOT_DASHBOARD_POLL_MS);
          scheduleStatus();
        }
        if (remaining > 0)
          reloadTimer = setTimeout(() => {
            if (
              epoch === identity &&
              dialog.open &&
              !document.hidden &&
              performance.now() - lastReloadAt >= IOT_MANUAL_COOLDOWN_SECONDS * 1000
            )
              $('iot-refresh').disabled = false;
          }, remaining + 10);
      }
    }
  }
  function actionButton(key, action, disabled = false) {
    const button = node('button', t(key), 'button secondary');
    button.type = 'button';
    button.disabled = managing || disabled;
    button.addEventListener('click', action);
    return button;
  }
  function editGateway(gateway = null) {
    clearCredential();
    editingGateway = gateway?.gateway_id || null;
    $('iot-device-form').hidden = true;
    $('iot-gateway-form').reset();
    $('iot-gateway-id').value = editingGateway || '';
    $('iot-gateway-id').readOnly = !!editingGateway;
    $('iot-gateway-name').value = gateway?.display_name || '';
    $('iot-gateway-location').value = gateway?.location || '';
    $('iot-gateway-submit').dataset.i18n = editingGateway ? 'iotGatewaySave' : 'iotGatewayCreate';
    $('iot-gateway-submit').textContent = t($('iot-gateway-submit').dataset.i18n);
    editorControls();
    $('iot-gateway-form').hidden = false;
    $(editingGateway ? 'iot-gateway-name' : 'iot-gateway-id').focus();
  }
  function renderGateways(gateways, date) {
    const section = node('section', null, 'iot-group');
    const title = node('h3', t('iotGateways'));
    title.id = 'iot-group-gateways';
    section.setAttribute('aria-labelledby', title.id);
    title.append(node('span', String(gateways.length), 'iot-group-count'));
    const list = node('div', null, 'iot-devices');
    section.append(title, list);
    const admin = getUser()?.role === 'admin';
    for (const gateway of gateways) {
      const id = gateway.gateway_id;
      const card = node('section', null, 'iot-device-card');
      card.dataset.iotGateway = id;
      const heading = node('div', null, 'iot-card-heading');
      const name = node('div');
      name.append(
        node('h3', gateway.display_name || id),
        node('p', [id, gateway.location].filter(Boolean).join(' · '), 'iot-meta'),
      );
      const state = gateway.archived_at ? 'iotRemoved' : gateway.active ? null : 'iotDisable';
      heading.append(name);
      if (state)
        heading.append(
          node('span', t(state === 'iotDisable' ? 'iotDisabled' : state), 'iot-presence'),
        );
      card.append(heading);
      if (gateway.last_seen_at)
        card.append(
          node('p', t('iotGatewaySeen', { time: date(gateway.last_seen_at) }), 'iot-meta'),
        );
      const nodes = node('ul', null, 'iot-gateway-nodes');
      for (const binding of gateway.nodes || []) {
        const item = node('li');
        const fingerprint =
          binding.reported_fingerprint === null
            ? 'iotFingerprintUnknown'
            : binding.reported_fingerprint === binding.device_fingerprint
              ? 'iotFingerprintMatch'
              : 'iotFingerprintMismatch';
        item.append(
          node(
            'strong',
            t('iotGatewayNode', {
              node: binding.lora_node_id,
              name: binding.display_name || binding.device_id,
            }),
          ),
          node('p', [binding.device_id, binding.location].filter(Boolean).join(' · '), 'iot-meta'),
          node(
            'p',
            [
              t(fingerprint),
              binding.rssi != null && 'RSSI ' + binding.rssi + ' dBm',
              binding.snr != null && 'SNR ' + binding.snr + ' dB',
            ]
              .filter(Boolean)
              .join(' · '),
            'iot-meta',
          ),
        );
        if (binding.seen_at)
          item.append(node('p', t('iotGatewaySeen', { time: date(binding.seen_at) }), 'iot-meta'));
        if (admin)
          item.append(
            actionButton('iotGatewayUnbind', () => {
              if (window.confirm(t('iotGatewayUnbindConfirm')))
                void manage({
                  action: 'unbind',
                  gateway_id: id,
                  lora_node_id: binding.lora_node_id,
                });
            }),
          );
        nodes.append(item);
      }
      card.append(nodes.childElementCount ? nodes : node('p', t('iotNoGatewayNodes'), 'iot-meta'));
      if (admin) {
        const labels = {
          rejected_records: 'iotRejected',
          last_rejected_event_id: 'iotRejectedId',
          last_rejected_code: 'iotRejectedCode',
          quarantined_records: 'iotQuarantined',
          lost_records: 'iotLost',
          quota_not_admitted: 'iotQuotaRefusals',
        };
        const fields = (data) =>
          Object.entries(labels)
            .filter(([key]) => data[key] != null)
            .map(([key, label]) => t(label) + ' · ' + data[key]);
        const diagnostics = gateway.diagnostics || {};
        const lines = fields(diagnostics);
        const unavailable = diagnostics.candidates_unavailable;
        if (unavailable != null)
          lines.push(t(unavailable ? 'iotCandidatesDown' : 'iotCandidatesUp'));
        for (const counters of gateway.node_diagnostics || [])
          lines.push(
            t('iotGatewayNode', {
              node: counters.lora_node_id,
              name: fields(counters).join(' · '),
            }),
          );
        if (lines.length) {
          const details = node('ul', null, 'iot-gateway-nodes');
          details.append(...lines.map((line) => node('li', line)));
          card.append(node('h4', t('iotSyncDiagnostics')), details);
        }
        const actions = node('div', null, 'iot-actions');
        if (!gateway.archived_at)
          actions.append(
            actionButton(
              'iotGatewayDownload',
              () => void manage({ action: 'credential', gateway_id: id }),
              !gateway.active,
            ),
            actionButton('iotEdit', () => editGateway(gateway)),
          );
        const lifecycle = gateway.archived_at
          ? [['restore', 'iotRestore', 'iotRestoreConfirm']]
          : [
              ['rotate', 'iotRotate', 'iotRotateConfirm'],
              ['revoke', 'iotDisable', 'iotDisableConfirm'],
              ['delete', 'iotRemove', 'iotRemoveConfirm'],
            ];
        for (const [action, key, prompt] of lifecycle)
          actions.append(
            actionButton(
              key,
              () => {
                if (window.confirm(t(prompt))) void manage({ action, gateway_id: id });
              },
              action === 'revoke' && !gateway.active,
            ),
          );
        card.append(actions);
      }
      list.append(card);
    }
    return section;
  }
  async function downloadHeader(d) {
    if (managing || getUser()?.role !== 'admin' || !dialog.open) return;
    const epoch = scope;
    $('iot-manage-status').textContent = t('iotHeaderPreparing');
    try {
      const result = await request('/api/iot-devices', {
        body: { action: 'credential', device_id: d.device_id },
      });
      if (epoch !== scope || !dialog.open) return;
      const header = iotNodeConfig(result.device, result.credential, result.connection?.endpoint);
      if (!header) throw new Error('IOT_HEADER_FAILED');
      download(header, 'iot_credentials.local.h', 'text/plain;charset=utf-8');
      $('iot-manage-status').textContent = t('iotHeaderDownloaded', { device: d.device_id });
    } catch (error) {
      if (epoch === scope && dialog.open)
        $('iot-manage-status').textContent = t(
          {
            CREDENTIAL_NOT_STORED: 'iotHeaderNeedsKey',
            DEVICE_INACTIVE: 'iotHeaderInactive',
            IOT_CREDENTIAL_STORE_NOT_READY: 'iotHeaderNotReady',
            RATE_LIMITED: 'iotManageLimited',
            FORBIDDEN: 'iotAdminOnly',
          }[error.message] || 'iotManageFailed',
        );
    }
  }
  async function manage(body) {
    if (managing || getUser()?.role !== 'admin' || !dialog.open) return;
    const epoch = scope;
    managing = true;
    editorControls();
    paintButtons();
    clearCredential();
    clearTimeout(timer);
    $('iot-auto').checked = false;
    writeController = new AbortController();
    const active = writeController;
    const timeout = setTimeout(() => active.abort(), 20000);
    for (const button of dialog.querySelectorAll('#iot-management button, .iot-device-card button'))
      button.disabled = true;
    $('iot-manage-status').textContent = t('iotSaving');
    try {
      const result = await request(body.gateway_id ? '/api/iot-gateways' : '/api/iot-devices', {
        body,
        signal: writeController.signal,
      });
      if (epoch !== scope || !dialog.open) return;
      $('iot-device-form').hidden = true;
      editingId = null;
      $('iot-gateway-form').hidden = true;
      editingGateway = null;
      if (result.lora_credential)
        download(result.lora_credential, 'client-lora.csv', 'text/plain;charset=utf-8');
      if (result.gateway_credentials)
        download(
          JSON.stringify(result.gateway_credentials),
          'gateway_credentials.json',
          'application/json;charset=utf-8',
        );
      if (result.credential && !body.gateway_id) {
        $('iot-key').value = result.credential;
        $('iot-endpoint').value = result.connection?.endpoint || '';
        provisioning = result.device;
        $('iot-config-download').disabled = !iotNodeConfig(
          provisioning,
          result.credential,
          $('iot-endpoint').value,
        );
        $('iot-key-device').textContent =
          result.device.device_id +
          ' · ' +
          result.device.meter_id +
          ' / ' +
          result.device.meter_profile;
        const help = $('iot-key-help');
        help.dataset.i18n = headerReady ? 'iotKeyHelpStored' : 'iotKeyHelp';
        help.textContent = t(help.dataset.i18n);
        $('iot-credential').hidden = false;
      }
      $('iot-manage-status').textContent = result.purged
        ? t('iotPurged', { device: result.purged.device_id, readings: result.purged.readings })
        : t(
            result.lora_credential || result.gateway_credentials
              ? 'iotCredentialDownloaded'
              : body.gateway_id
                ? 'iotGatewaySaved'
                : 'iotDeviceSaved',
          );
    } catch (error) {
      if (epoch === scope && dialog.open)
        $('iot-manage-status').textContent = t(
          {
            ALREADY_EXISTS: 'iotIdTaken',
            CREDENTIAL_NOT_STORED: 'iotHeaderNeedsKey',
            DEVICE_INACTIVE: 'iotHeaderInactive',

            DEVICE_ID_ARCHIVED: 'iotIdArchived',
            IOT_PURGE_PASSWORD_FAILED: 'meterConfigStepUpFailed',
            IOT_PURGE_LOCKED: 'meterConfigStepUpLocked',
            IOT_PURGE_NOT_READY: 'iotPurgeNotReady',
            IOT_PURGE_CONFIRMATION: 'iotPurgeConfirmation',
            DEVICE_NOT_ARCHIVED: 'iotPurgeNotArchived',
            DEVICE_LIMIT_REACHED: 'iotDeviceLimit',
            INVALID_INPUT: 'iotInvalidIds',
            FORBIDDEN: 'iotAdminOnly',
            RATE_LIMITED: 'iotManageLimited',
            IOT_CLOUD_NOT_CONFIGURED: 'iotCloudMissing',
            IOT_MANAGEMENT_NOT_READY: 'iotManagementNotReady',
            IOT_GAS_NOT_READY: 'iotGasNotReady',
            DEVICE_ARCHIVED: 'iotRemoved',
          }[error.message] || 'iotManageFailed',
        );
    } finally {
      clearTimeout(timeout);
      if (epoch === scope && dialog.open) {
        managing = false;
        for (const button of $('iot-management').querySelectorAll('button'))
          button.disabled = false;
        editorControls();
        $('iot-add').disabled = !cloudEndpoint;
        void refresh();
      }
    }
  }
  function open() {
    openPageView(dialog);
    $('iot-schedule').textContent = IOT_SCHEDULE_WIB.join(' · ') + ' WIB';
    opened('iot');
    void refresh();
  }
  $('open-iot').addEventListener('click', open);
  $('iot-add').addEventListener('click', () => {
    edit();
  });
  $('iot-add-gateway').addEventListener('click', () => editGateway());
  $('iot-gateway-cancel').addEventListener('click', () => {
    $('iot-gateway-form').hidden = true;
  });
  $('iot-gateway-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const display_name = $('iot-gateway-name').value.trim();
    const location = $('iot-gateway-location').value.trim();
    if (!validIotName(display_name) || !validIotName(location)) {
      $('iot-manage-status').textContent = t('iotNameInvalid');
      return;
    }
    void manage({
      action: editingGateway ? 'update' : 'create',
      gateway_id: $('iot-gateway-id').value,
      display_name,
      location,
    });
  });
  $('iot-cancel').addEventListener('click', () => {
    $('iot-device-form').hidden = true;
  });
  $('iot-device-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = $('iot-display-name').value.trim();
    const location = $('iot-location').value.trim();
    if (!validIotName(name) || (gatewayReady && !validIotName(location))) {
      $('iot-manage-status').textContent = t('iotNameInvalid');
      return;
    }
    if (editingId) {
      void manage({
        action: 'update',
        device_id: editingId,
        display_name: name,
        ...(gatewayReady ? { location } : {}),
      });
      return;
    }
    void manage({
      action: 'create',
      plant: $('iot-plant').value,
      device_id: $('iot-source-id').value,
      meter_id: $('iot-meter-id').value,
      meter_profile: $('iot-profile').value,
      ...(name ? { display_name: name } : {}),
      ...(gatewayReady ? { location } : {}),
    });
  });
  $('iot-key-dismiss').addEventListener('click', clearCredential);
  for (const profile of IOT_NODE_PROFILES) {
    if (isIotGasProfile(profile)) continue;
    const option = node('option');
    option.value = profile;
    $('iot-node-profiles').append(option);
  }
  $('iot-config-download').addEventListener('click', () => {
    if (!dialog.open || getUser()?.role !== 'admin') return;
    const text = iotNodeConfig(provisioning, $('iot-key').value, $('iot-endpoint').value);
    if (!text) return;
    download(text, 'iot_credentials.local.h', 'text/plain;charset=utf-8');
  });
  $('iot-key-copy').addEventListener('click', async () => {
    const epoch = scope;
    if (!$('iot-key').value || !dialog.open) return;
    try {
      await navigator.clipboard.writeText($('iot-key').value);
      if (epoch === scope && dialog.open) $('iot-manage-status').textContent = t('copied');
    } catch {
      if (epoch === scope && dialog.open) $('iot-manage-status').textContent = t('iotCopyFailed');
    }
  });
  $('iot-refresh').addEventListener('click', () => {
    if (performance.now() - lastReloadAt < IOT_MANUAL_COOLDOWN_SECONDS * 1000) return;
    lastReloadAt = performance.now();
    void refresh();
  });
  $('iot-kind').addEventListener('change', refresh);
  $('iot-show-archived').addEventListener('change', refresh);
  $('iot-auto').addEventListener('change', () => {
    clearTimeout(timer);
    clearTimeout(statusTimer);
    if ($('iot-auto').checked) void refresh();
    else scheduleStatus();
  });
  dialog.addEventListener('close', () => {
    stopButtons();
    hasPending = false;
    stopPresence();
    clearManagement();
    identity++;
    controller?.abort();
    clearTimeout(timer);
    $('iot-data').replaceChildren();
  });
  document.addEventListener('visibilitychange', () => {
    clearTimeout(timer);
    if (document.hidden) {
      gasView.stop();
      statusController?.abort();
      statusController = null;
      clearTimeout(statusTimer);
      clearTimeout(reloadTimer);
      stopButtons();
      manualController?.abort();
      manualController = null;
      manualBusy = false;
      hasPending = false;
      paintPresence(NaN);
      clearTimeout(presenceTimer);
      const hadKey = !!$('iot-key').value;
      clearCredential();
      if (hadKey) $('iot-manage-status').textContent = t('iotKeyCleared');
      if (managing) {
        scope++;
        writeController?.abort();
        managing = false;
        $('iot-manage-status').textContent = t('iotManageFailed');
        for (const button of $('iot-management').querySelectorAll('button'))
          button.disabled = false;
      }
      identity++;
      controller?.abort();
      $('iot-refresh').disabled = false;
    } else if (dialog.open) void refresh();
  });
  window.addEventListener('pagehide', reset);
  return { open, reset };
}
