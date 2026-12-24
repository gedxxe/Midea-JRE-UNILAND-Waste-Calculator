import { $ } from './dom.js';
import { t } from '../i18n/index.js';
import { dayDiff, shiftDate } from '../numbers.js';
import { periodLabel } from '../graph-schema.js';
import { isWorkingHours, isNightShift, periodKind } from '../reading-period.js';

export function createPeriodPicker({ current, apply }) {
  function preview() {
    const start = $('combined-start').value,
      last = $('combined-last').value;
    const days = dayDiff(start, last),
      end = shiftDate(last, 1);
    const valid = days !== null && days >= 0 && !!end && end <= '2099-12-31';
    $('combined-apply').disabled = !valid;
    $('combined-preview').textContent = valid
      ? t('combinedPreview', {
          period: periodLabel(start, end),
          start,
          end,
          days: days + 1,
        })
      : t('combinedInvalid');
  }
  for (const id of ['combined-start', 'combined-last']) $(id).addEventListener('input', preview);
  $('combined-apply').addEventListener('click', () => {
    preview();
    if ($('combined-apply').disabled) return;
    apply($('combined-start').value, shiftDate($('combined-last').value, 1));
  });
  return {
    sync() {
      $('combined-start').value = current().startDate;
      $('combined-last').value = shiftDate(current().endDate, -1) || '';
      preview();
    },
  };
}

// Chromium emits change for each typed date segment, including year 0002/0020/0202.
// Keep native keyboard editing in the controls until the operator commits it.
export function createDateEntry({ inputs, apply, restore, pending }) {
  let keyboard = false,
    dirty = false;
  const invalid = () => inputs.find((input) => !input.validity.valid);
  function reset() {
    keyboard = dirty = false;
    pending(false);
  }
  function commit() {
    if (!dirty) return true;
    if (invalid()) {
      pending(true);
      return false;
    }
    reset();
    apply();
    return true;
  }
  for (const input of inputs) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && dirty) {
        event.preventDefault();
        event.stopPropagation();
        restore();
        reset();
      } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && dirty) {
        event.preventDefault();
        event.stopPropagation();
        if (!commit()) invalid()?.reportValidity();
      } else if (
        /^\d$/.test(event.key) ||
        ['Backspace', 'Delete'].includes(event.key) ||
        (!event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) ||
        ((event.ctrlKey || event.metaKey) && ['v', 'x'].includes(event.key.toLowerCase()))
      ) {
        keyboard = true;
      }
    });
    input.addEventListener('pointerdown', () => {
      keyboard = false;
    });
    input.addEventListener('input', () => {
      if (keyboard || invalid()) {
        dirty = true;
        pending(true);
      }
    });
    input.addEventListener(
      'change',
      (event) => {
        if (keyboard || invalid()) {
          event.stopImmediatePropagation();
          dirty = true;
          pending(true);
        } else if (dirty) reset();
      },
      { capture: true },
    );
    input.addEventListener('focusout', (event) => {
      if (dirty && !inputs.includes(event.relatedTarget)) commit();
    });
  }
  return {
    reset,
    commit,
    get pending() {
      return dirty;
    },
  };
}

export function createWorkingHoursPicker({ current, switchMode, changePeriod, copyMorning }) {
  $('reading-mode').addEventListener('change', () => switchMode($('reading-mode').value));
  for (const id of ['work-date', 'work-start-time', 'work-end-time'])
    $(id).addEventListener('change', () =>
      changePeriod($('work-date').value, $('work-start-time').value, $('work-end-time').value),
    );
  for (const side of ['start', 'end']) {
    const field = $(`work-${side}-time`);
    field.addEventListener('blur', () => (field.value ||= current()[side + 'Time']));
  }
  $('work-copy-morning').addEventListener('click', copyMorning);
  return {
    sync({ preserveDate = false } = {}) {
      const draft = current(),
        working = isWorkingHours(draft);
      $('reading-mode').value = periodKind(draft);
      const night = isNightShift(draft);
      $('work-period-title').textContent = t(night ? 'nightTitle' : 'workTitle');
      $('work-start-time').previousElementSibling.textContent = t(
        night ? 'nightStart' : 'workStart',
      );
      $('work-end-time').previousElementSibling.textContent = t(night ? 'nightEnd' : 'workEnd');
      $('daily-period').hidden = working;
      $('combined-period').hidden = working;
      $('work-period').hidden = !working;
      $('gas-section').hidden = false;
      $('water-section').hidden = false;
      if (!preserveDate) $('work-date').value = working ? draft.startDate : '';
      $('work-start-time').value = working ? draft.startTime : '';
      $('work-end-time').value = working ? draft.endTime : '';
      $('work-copy-morning').hidden = night;
      $('work-copy-morning').disabled = !working || night || draft.startTime !== '08:00';
      for (const [side, key] of [
        ['start', 'workMorningReading'],
        ['end', 'workEveningReading'],
      ])
        $(side + '-reading-label').textContent = t(
          working
            ? night
              ? side === 'start'
                ? 'workEveningReading'
                : 'nextMorningReading'
              : key
            : side === 'start'
              ? 'startReading'
              : 'endReading',
        );
      $('next-day-hint').dataset.i18n = working ? 'workNextHint' : 'nextHint';
      $('next-day-hint').textContent = t(working ? 'workNextHint' : 'nextHint');
      $('page-title').textContent = working
        ? t(night ? 'nightTitle' : 'workTitle')
        : t('dailyTitle');
    },
  };
}
