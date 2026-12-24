import { observationLabel } from '../reading-period.js';
import { UTILITIES } from '../schema.js';
import { activeMeterCoordinates, meterConfigView } from '../meter-config.js';
import { formatNumber, normalizeName } from '../numbers.js';
import { formatRowValue, groupIncludedMeters } from '../engine.js';
import { gasCalibration, gasUsageText } from '../gas.js';
import { planTablePaste } from '../importer.js';
import { storableText } from '../storage.js';
import { t, readingText, readingIssueMessage } from '../i18n/index.js';
import { $, node } from './dom.js';

// Keep a results sidebar sticky only while its complete content fits the viewport.
// Taller cards retain normal document scrolling, so Copy report is always reachable.
export function fitResultsColumn(column) {
  function measure() {
    const columns = getComputedStyle(column.parentElement).gridTemplateColumns.split(' ').length;
    const fits = columns > 1 && column.offsetHeight + 36 <= innerHeight;
    column.dataset.sticky = String(fits);
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
  observer?.observe(column);
  window.addEventListener('resize', measure);
  measure();
}

function includedMeterNames(sources) {
  const groups = new Map();
  for (const { name, meter } of sources) groups.set(name, [...(groups.get(name) || []), meter + 1]);
  return [...groups]
    .map(
      ([name, meters]) => name + ', meter' + (meters.length > 1 ? 's ' : ' ') + meters.join(', '),
    )
    .join(' + ');
}

export function createMeterTable({
  getPlant,
  current,
  getReport,
  changed,
  rememberUndo,
  toast,
  getConfig,
  reviewEdit,
  installDraft,
}) {
  const coordinates = [];
  const groups = [];
  const inputNodes = [];
  const outputNodes = [];
  const meterUsageNodes = [];
  const view = (draft = current()) =>
    meterConfigView(draft.plantKey, getConfig?.(draft), draft.meterConfigVersion ?? 0);

  function applyReadings(edits, paste = false) {
    const source = view();
    const review = reviewEdit?.() ?? { draft: current(), changed: false };
    if (!review) return false;
    let updates = edits;
    if (review.changed) {
      const old = new Map(
        activeMeterCoordinates(source).map(({ id, ri, mi }) => [`${ri}:${mi}`, id]),
      );
      const next = new Map(
        activeMeterCoordinates(view(review.draft)).map((slot) => [slot.id, slot]),
      );
      updates = edits.map(({ ri, mi, ...edit }) => {
        const slot = next.get(old.get(`${ri}:${mi}`));
        return slot && { ...edit, ri: slot.ri, mi: slot.mi };
      });
      if (updates.some((edit) => !edit)) {
        toast(t('meterConfigRemoved'));
        return false;
      }
    }
    if (paste || review.changed) rememberUndo();
    if (review.changed) {
      installDraft(review.draft);
      buildTable();
    }
    for (const { ri, mi, side, value } of updates) {
      current().rows[ri][side][mi] = value;
      inputNodes[ri][mi][side].value = value;
    }
    changed(
      false,
      updates.map(({ ri, mi, side }) => ({ ri, mi, side })),
    );
    if (review.changed && !paste) {
      const { ri, mi, side } = updates[0];
      inputNodes[ri][mi][side].focus({ preventScroll: true });
    }
    return true;
  }
  function buildTable() {
    coordinates.length = 0;
    groups.length = 0;
    inputNodes.length = 0;
    outputNodes.length = 0;
    meterUsageNodes.length = 0;
    const fragment = document.createDocumentFragment();
    view().rows.forEach((row) => {
      const ri = row.storageIndex;
      const group = node('tbody');
      groups[ri] = group;
      inputNodes[ri] = [];
      meterUsageNodes[ri] = [];
      row.factors.forEach((factor, slot) => {
        const mi = row.slots[slot].storageIndex;
        coordinates.push({ ri, mi });
        const tr = node('tr');
        tr.classList.toggle('group-end', slot === row.factors.length - 1);
        tr.classList.toggle('main-row', row.isTotal === true);
        tr.dataset.row = ri;
        if (slot === 0) {
          const equipment = node('td', undefined, 'equipment');
          equipment.rowSpan = row.factors.length;
          equipment.append(
            node('span', String(row.no).padStart(2, '0'), 'equipment-number'),
            node('span', row.name),
          );
          if (row.notes) equipment.append(node('small', row.notes));
          if (row.deductMeters)
            equipment.append(
              node(
                'small',
                t(row.netMeter === undefined ? 'netUsageHint' : 'netMeterUsageHint', {
                  meter: row.netMeter + 1,
                  meters: includedMeterNames(row.deductMeters),
                }) + (row.floorNetAtZero ? ' ' + t('netZeroFloorHint') : ''),
              ),
            );
          if (row.reportFrom)
            equipment.append(node('small', t('meterReportFromHint', { date: row.reportFrom })));
          if (row.allowInactive) {
            const label = node('label', undefined, 'check-label');
            const check = node('input');
            check.type = 'checkbox';
            check.checked = current().rows[ri].inactive;
            check.setAttribute('aria-label', `${row.name}: ${t('inactive')}`);
            check.addEventListener('change', () => {
              const review = reviewEdit?.() ?? { draft: current(), changed: false };
              const target = review && view(review.draft).rows.find(({ id }) => id === row.id);
              if (!target) {
                check.checked = current().rows[ri].inactive;
                return;
              }
              if (review.changed) {
                rememberUndo();
                installDraft(review.draft);
              }
              current().rows[target.storageIndex].inactive = check.checked;
              if (review.changed) buildTable();
              changed();
            });
            label.append(check, node('span', t('inactive')));
            equipment.append(label);
          }
          tr.append(equipment);
        }
        const ratio = node('td', undefined, 'ratio');
        ratio.append(
          node('span', row.slots[slot].label),
          node(
            'strong',
            row.ratioLabel ? `× ${row.ratioLabel}` : factor === 1 ? t('direct') : `× ${factor}`,
          ),
        );
        if (row.meterReportFrom?.[slot])
          ratio.append(
            node(
              'span',
              t('meterSlotFromHint', { date: row.meterReportFrom[slot].replace('T', ' ') }),
              'meter-start-note',
            ),
          );
        tr.append(ratio);
        inputNodes[ri][mi] = {};
        for (const side of ['start', 'end']) {
          const td = node('td', undefined, 'reading-cell');
          const input = node('input', undefined, 'meter-input');
          input.type = 'text';
          input.inputMode = 'decimal';
          input.autocomplete = 'off';
          input.spellcheck = false;
          input.maxLength = 50;
          input.placeholder = t('enterReading');
          input.value = current().rows[ri][side][mi];
          input.dataset.row = ri;
          input.dataset.meter = mi;
          input.dataset.side = side;
          input.setAttribute(
            'aria-label',
            `${row.name}, meter ${slot + 1}, ${t(side === 'start' ? 'startReading' : 'endReading')}`,
          );
          input.addEventListener('input', () => {
            if (
              input.value !== current().rows[ri][side][mi] &&
              !applyReadings([{ ri, mi, side, value: input.value }])
            )
              input.value = current().rows[ri][side][mi];
          });
          input.addEventListener('paste', handlePaste);
          input.addEventListener('blur', () => setTimeout(filterTable, 0));
          input.addEventListener('keydown', handleGridKey);
          inputNodes[ri][mi][side] = input;
          td.append(input);
          if (side === 'end') {
            const usage = node('div', undefined, 'meter-usage');
            usage.dataset.meterUsage = `${ri}-${mi}`;
            usage.append(
              node('span', t(row.netMeter === slot ? 'netMeterUsage' : 'meterUsage')),
              node('strong', '-'),
            );
            meterUsageNodes[ri][mi] = usage.lastChild;
            td.append(usage);
          }
          tr.append(td);
        }
        if (slot === 0) {
          const output = node('td', undefined, 'energy');
          output.rowSpan = row.factors.length;
          output.append(node('span', '-'), node('small', row.unit));
          outputNodes[ri] = output;
          tr.append(output);
        }
        group.append(tr);
      });
      fragment.append(group);
    });
    const table = $('meter-table');
    for (const body of [...table.tBodies]) body.remove();
    table.append(fragment);
  }
  function visibleCoordinates() {
    return coordinates.filter(({ ri }) => !groups[ri].hidden);
  }
  function handlePaste(event) {
    const text = storableText(event.clipboardData.getData('text/plain'));
    if (!/[\t\r\n]/.test(text)) return;
    event.preventDefault();
    const { row, meter, side } = event.target.dataset;
    const coords = visibleCoordinates();
    const index = coords.findIndex((item) => item.ri === Number(row) && item.mi === Number(meter));
    try {
      const changes = planTablePaste(text, coords, index, side);
      if (applyReadings(changes, true)) toast(t('cellsPasted', { count: changes.length }));
    } catch (error) {
      toast(error.message);
    }
  }
  function handleGridKey(event) {
    if (!['Enter', 'ArrowUp', 'ArrowDown'].includes(event.key) || event.ctrlKey || event.metaKey)
      return;
    const { row, meter, side } = event.target.dataset;
    const coords = visibleCoordinates();
    const index = coords.findIndex((item) => item.ri === Number(row) && item.mi === Number(meter));
    const direction = event.key === 'ArrowUp' || event.shiftKey ? -1 : 1;
    const next = coords[index + direction];
    if (next) {
      event.preventDefault();
      inputNodes[next.ri][next.mi][side].focus();
    }
  }
  function buildUtilities() {
    $('utility-fields').replaceChildren();
    UTILITIES[getPlant()].forEach(([name, unit], i) => {
      if (i === 4 || (getPlant() === 'JRE' && i === 5)) return;
      const gasIndex = gasCalibration(getPlant()).gases.findIndex((gas) => gas.utilityIndex === i);
      const calculated = gasIndex >= 0 && current().gas?.entries[gasIndex]?.enabled;
      const wrapper = node('div', undefined, 'utility-entry');
      if (calculated) unit = 'Kg';
      const label = node('label', `${name}${unit ? ` (${unit})` : ''}`);
      const input = node('input');
      input.dataset.utility = i;
      input.disabled = Boolean(calculated);
      if (input.disabled) {
        label.classList.add('calculated-utility');
        label.append(node('span', t('gasCalculated')));
      }
      input.type = 'text';
      input.inputMode = 'decimal';
      input.maxLength = 50;
      input.placeholder = t('empty');
      input.value = current().utilities[i].value;
      input.addEventListener('input', () => {
        current().utilities[i].value = input.value;
        changed();
      });
      label.append(input);
      const note = node('input', undefined, 'utility-note');
      note.type = 'text';
      note.maxLength = 500;
      note.placeholder = t('note');
      note.value = current().utilities[i].note;
      note.setAttribute('aria-label', t('noteLabel', { name }));
      note.addEventListener('input', () => {
        current().utilities[i].note = note.value;
        changed();
      });
      wrapper.append(label, note);
      if (gasIndex >= 0) $('gas-utility-' + i)?.replaceChildren(wrapper);
      else $('utility-fields').append(wrapper);
    });
  }
  function filterTable() {
    const query = normalizeName($('search-meter').value);
    let visible = 0;
    view().rows.forEach((row, index) => {
      const ri = row.storageIndex;
      const needsCheck =
        getReport().calculatedRows[index].missing ||
        getReport().issues.some((i) => i.rowIndex === ri);
      const editing = document.activeElement?.dataset.row === String(ri);
      const hidden =
        !normalizeName(row.name).includes(query) ||
        ($('only-incomplete').checked && !needsCheck && !editing);
      groups[ri].hidden = hidden;
      if (!hidden) visible++;
    });
    $('no-matches').hidden = visible !== 0;
  }
  function update(report) {
    for (const side of ['start', 'end'])
      $(side + '-reading-date').textContent = observationLabel(current(), side);
    report.gasResults?.forEach((result) => {
      const index = gasCalibration(getPlant()).gases.find(
        (gas) => gas.id === result.gas,
      ).utilityIndex;
      const input = document.querySelector(`[data-utility="${index}"]`);
      if (input) input.value = gasUsageText(result.kg);
    });
    const schema = view();
    report.calculatedRows.forEach((row, index) => {
      const { storageIndex: ri, slots } = schema.rows[index];
      const rowIssues = report.issues.filter((i) => i.rowIndex === ri);
      const output = outputNodes[ri];
      output.firstChild.textContent = formatRowValue(getPlant(), row);
      output.lastChild.textContent = row.missing
        ? rowIssues.some((i) => i.code === 'EMPTY_READING')
          ? t('empty')
          : t('check')
        : row.unit;
      output.classList.toggle(
        'check',
        rowIssues.some((i) => i.code !== 'EMPTY_READING'),
      );
      output.title = row.meters
        .map(
          (m) =>
            `${m.start || '?'} → ${m.end || '?'} × ${m.factor} = ${formatNumber(m.grossEnergy ?? m.energy, 8)} ${row.unit}`,
        )
        .join('\n');
      if (row.deductMeters)
        output.title +=
          '\n' +
          t('netUsageCalculation', {
            floor: row.floorNetAtZero ? 'max(0, ' : '',
            close: row.floorNetAtZero ? ')' : '',
            gross: formatNumber(row.grossEnergy, 8),
            deductions: row.deductions
              .map(
                ({ name, meter, energy }) =>
                  name + ', meter ' + (meter + 1) + ' (' + formatNumber(energy, 8) + ')',
              )
              .join(' - '),
            net: formatRowValue(getPlant(), row),
            unit: row.unit,
          });
      slots.forEach(({ storageIndex: mi }, slot) => {
        const pair = inputNodes[ri][mi];
        const meter = row.meters[slot];
        const value = formatRowValue(getPlant(), {
          totalEnergy: meter?.energy,
          missing: meter?.energy == null,
        });
        meterUsageNodes[ri][mi].textContent = `${value} ${row.unit}`;
        const relevant = rowIssues.filter((i) => i.meterIndex === mi && i.code !== 'EMPTY_READING');
        for (const [side, input] of Object.entries(pair)) {
          const value = current().rows[ri][side][mi];
          if (input !== document.activeElement && input.value !== value) input.value = value;
          input.setAttribute('aria-invalid', String(relevant.length > 0));
          input.title = relevant.map((i) => i.message).join('\n');
        }
      });
    });
  }

  return {
    buildUtilities,
    rebuild() {
      buildTable();
      buildUtilities();
    },
    filter: filterTable,
    update,
    focusIssue(issue) {
      const inputs = inputNodes[issue.rowIndex];
      const input = (issue.meterIndex == null ? inputs?.find(Boolean) : inputs?.[issue.meterIndex])
        ?.start;
      if (input) {
        input.focus();
        input.scrollIntoView({ block: 'center' });
      }
    },
  };
}

export function renderReadingChecks(list, issues, plant, focus, config) {
  list.replaceChildren(
    ...[...issues]
      .sort((a, b) => Number(!!b.comparison) - Number(!!a.comparison))
      .map((issue) => {
        const li = node('li');
        const actionable =
          (issue.rowIndex !== null && issue.rowIndex !== undefined) || issue.target;
        if (!actionable) {
          li.textContent = readingIssueMessage(issue, plant, config);
          return li;
        }
        const button = node('button', readingIssueMessage(issue, plant, config));
        button.type = 'button';
        button.addEventListener('click', () => focus(issue));
        li.append(button);
        if (!issue.comparison) return li;
        li.classList.add('meter-comparison');
        const c = issue.comparison,
          unit = c.parent.unit;
        li.append(
          node(
            'p',
            readingText('parent') +
              ': ' +
              formatNumber(c.parent.energy, 8) +
              ' ' +
              unit +
              ' · ' +
              readingText('total') +
              ': ' +
              formatNumber(c.total, 8) +
              ' ' +
              unit,
            'comparison-values',
          ),
        );
        const groups = node('ul');
        for (const group of groupIncludedMeters(c.children)) {
          const item = node('li'),
            name = node('strong', group.name);
          item.append(name);
          for (const child of c.children.filter((child) => child.name === group.name)) {
            const label =
              readingText('meter', { meter: child.meterIndex + 1 }) +
              ': ' +
              formatNumber(child.energy, 8) +
              ' ' +
              unit;
            const link = node('button', label, 'comparison-meter');
            link.type = 'button';
            link.dataset.relatedRow = String(child.rowIndex);
            link.dataset.relatedMeter = String(child.meterIndex);
            link.setAttribute('aria-label', group.name + ', ' + label);
            link.addEventListener('click', () =>
              focus({ rowIndex: child.rowIndex, meterIndex: child.meterIndex }),
            );
            item.append(link);
          }
          groups.append(item);
        }
        li.append(groups);
        return li;
      }),
  );
}
