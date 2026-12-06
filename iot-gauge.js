// Pure full-scale selection for the gas flow gauge. View-only: never changes a reading.
// Scales follow 1-2-5 steps from the firmware default of 50 Nm³/h. A change is applied only
// after consecutive samples agree, so values hovering around a boundary (for example 49-51
// against 50) do not flip the scale.
export const IOT_GAUGE = Object.freeze({
  min: 50,
  max: 10000000,
  upSamples: 3,
  upMs: 4000,
  downSamples: 5,
  downMs: 30000,
});

// Smallest 1-2-5 step that holds the value. A value equal to the step fits (50 stays on 50).
export function gaugeStep(value, limits = IOT_GAUGE) {
  if (!Number.isFinite(value) || value <= limits.min) return limits.min;
  if (value >= limits.max) return limits.max;
  let decade = 10 ** Math.floor(Math.log10(value));
  for (;;) {
    for (const factor of [1, 2, 5]) {
      const step = factor * decade;
      if (step >= limits.min && value <= step * (1 + 1e-12)) return Math.min(step, limits.max);
    }
    decade *= 10;
  }
}

// state: { max, pending, last }. sample: { value: number, at: capture time in ms }.
// Duplicate or older captures are ignored. A gap longer than gapMs restarts the count,
// because the samples are no longer consecutive.
export function nextGaugeScale(state, sample, { gapMs = Infinity, limits = IOT_GAUGE } = {}) {
  const { value, at } = sample || {};
  if (!Number.isFinite(value) || !Number.isFinite(at)) return state;
  if (state && Number.isFinite(state.last) && at <= state.last) return state;
  const need = gaugeStep(value, limits);
  if (!state || !Number.isFinite(state.max)) return { max: need, pending: null, last: at };
  if (need === state.max) return { max: state.max, pending: null, last: at };
  const direction = need > state.max ? 'up' : 'down';
  const continues =
    state.pending?.direction === direction &&
    Number.isFinite(state.last) &&
    at - state.last <= gapMs;
  const pending = continues
    ? {
        direction,
        target: Math.max(state.pending.target, need),
        first: state.pending.first,
        count: state.pending.count + 1,
      }
    : { direction, target: need, first: at, count: 1 };
  const [samples, ms] =
    direction === 'up' ? [limits.upSamples, limits.upMs] : [limits.downSamples, limits.downMs];
  if (pending.count >= samples && at - pending.first >= ms)
    return { max: pending.target, pending: null, last: at };
  return { max: state.max, pending, last: at };
}

// Needle position in 0..1. Values outside the scale stop at the ends, like the firmware gauge.
export function gaugeFraction(value, max) {
  if (!Number.isFinite(value) || !(max > 0)) return 0;
  return Math.min(1, Math.max(0, value / max));
}

// A missing or out-of-order response cannot erase a reading already shown in this view.
export function retainGasSample(previous, latest) {
  const captured = Date.parse(latest?.captured_at);
  if (!Number.isFinite(captured)) return previous;
  if (!previous) return latest;
  // Prefer the server receipt order: a device clock stepped back still delivers newer
  // samples, and an out-of-order reply received earlier must not replace them.
  const received = Date.parse(latest.received_at);
  const shown = Date.parse(previous.received_at);
  if (Number.isFinite(received) && Number.isFinite(shown))
    return received >= shown ? latest : previous;
  return captured >= Date.parse(previous.captured_at) ? latest : previous;
}
