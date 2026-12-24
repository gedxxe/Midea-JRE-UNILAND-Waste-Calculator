import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBlankReadingTemplate,
  formatReadingColumn,
  exportRawReading,
  exportAllRawReadings,
  parseRawReading,
} from '../raw-export.js';
import { parseReading } from '../importer.js';
import {
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  calculateDraft,
} from '../engine.js';
import { PLANT_SCHEMAS } from '../schema.js';
import { setLanguage, readingText, readingIssueMessage, importFeedback } from '../i18n/index.js';
import { buildExcelRow, excelRowToTSV, excelRowPreview, EXCEL_LAYOUTS } from '../excel-row.js';
import { reportPeriods } from './fixtures/report-periods.mjs';
import { createGasDraft, gasMassText } from '../gas.js';

for (const plant of ['JRE', 'UNILAND']) {
  test(
    plant + ' complete blank templates round-trip every current meter for daily and timed readings',
    () => {
      for (const work of [false, true])
        for (const time of ['08:00', '17:00']) {
          let n = 0;
          const values = [];
          const text = formatBlankReadingTemplate(plant, work)
            .replace('DD/MM/YYYY', '27/10/2026')
            .replace('HH:MM', time)
            .replaceAll('____', () => {
              const value = String(++n) + ',123456';
              values.push(value);
              return value;
            });
          const r = parseReading(text, plant);
          assert.equal(r.success, true, JSON.stringify(r.issues));
          assert.deepEqual(r.values.flat(), plant === 'JRE' ? values.slice(0, -1) : values);
          if (plant === 'JRE') assert.equal(r.flowReading, values.at(-1));
          assert.deepEqual(r.issues, []);
          assert.equal(r.values.length, PLANT_SCHEMAS[plant].rows.length);
        }
    },
  );
  test(
    plant + ' partial templates retain exact meter positions without supplying blank placeholders',
    () => {
      const text = formatBlankReadingTemplate(plant, true)
        .replace('DD/MM/YYYY', '27/10/2026')
        .replace('____', '0');
      const r = parseReading(text, plant);
      assert.equal(r.success, true, JSON.stringify(r.issues));
      assert.equal(r.time, undefined);
      assert.equal(r.values[0][0], '0');
      assert.equal(r.suppliedMeters.flat().filter(Boolean).length, 1);
      assert.equal(r.suppliedMeters[1][0], false);
      const d = createDraft(plant, '2026-10-27', '2026-10-28');
      d.rows[0].start[0] = '12.34';
      const column = parseReading(formatReadingColumn(d, 'start').text, plant);
      assert.equal(column.success, true, JSON.stringify(column.issues));
      assert.equal(column.suppliedMeters.flat().filter(Boolean).length, 1);
    },
  );
  test(
    plant +
      ' untouched templates explain the date and empty readings without cascading format errors',
    () => {
      const r = parseReading(formatBlankReadingTemplate(plant), plant);
      assert.equal(r.success, false);
      assert.ok(r.issues.some((i) => i.code === 'IMPORT_DATE'));
      assert.ok(r.issues.every((i) => ['IMPORT_DATE', 'IMPORT_EMPTY'].includes(i.code)));
      const dated = parseReading(
        formatBlankReadingTemplate(plant).replace('DD/MM/YYYY', '27/10/2026'),
        plant,
      );
      assert.equal(dated.success, false);
      assert.deepEqual(
        dated.issues.map((i) => i.code),
        ['IMPORT_EMPTY'],
      );
    },
  );
}
test('wrong factory and malformed nonempty readings remain rejected', () => {
  const valid = formatBlankReadingTemplate('JRE')
    .replace('DD/MM/YYYY', '27/10/2026')
    .replaceAll('____', '1');
  assert.ok(parseReading(valid, 'UNILAND').issues.some((i) => i.code === 'IMPORT_FACTORY'));
  assert.equal(
    parseReading(valid.replace('1. Total: 1', '1. Total: invalid'), 'JRE').success,
    false,
  );
});
test('UNILAND older complete lists may omit newly added direct meters without inventing readings', () => {
  const text = formatBlankReadingTemplate('UNILAND')
    .replace('DD/MM/YYYY', '27/10/2026')
    .replaceAll('____', '1')
    .replace(/^\d+\. (?:SV window|Painting|Dryer):.*\n/gm, '');
  const r = parseReading(text, 'UNILAND');
  assert.equal(r.success, true, JSON.stringify(r.issues));
  for (const name of ['SV window', 'Painting', 'Dryer']) {
    const i = PLANT_SCHEMAS.UNILAND.rows.findIndex((row) => row.name === name);
    assert.deepEqual(r.values[i], ['']);
    assert.deepEqual(r.suppliedMeters[i], [false]);
  }
});

test('import parsing bounds oversized input and accepts common full-width punctuation', () => {
  assert.equal(parseReading('1'.repeat(131073), 'JRE').issues[0].code, 'IMPORT_SIZE');
  const text = formatBlankReadingTemplate('UNILAND')
    .replace('DD/MM/YYYY', '27/10/2026')
    .replaceAll('____', '1')
    .replaceAll(':', '：')
    .replaceAll('+', '＋')
    .replaceAll('(', '（')
    .replaceAll(')', '）');
  assert.equal(parseReading(text, 'UNILAND').success, true);
});

test('empty multi-meter equipment is not mistaken for an old JRE layout', () => {
  const text = formatBlankReadingTemplate('JRE')
    .replace('DD/MM/YYYY', '27/10/2026')
    .replace('____', '1')
    .split('\n')
    .filter(
      (line) =>
        !/^\d+\. (Area Repair Injection Molding|Charging Forklift Building 2|Warehouse Lighting):/.test(
          line,
        ),
    )
    .map((line) => (line.includes('Dehumidifier:') ? '5. Dehumidifier:' : line))
    .join('\n');
  const parsed = parseReading(text, 'JRE');
  assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
  assert.deepEqual(parsed.suppliedMeters[4], [false, false]);
});

test('reading ranges use their first endpoint and accept compact presentation in both factories', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const text = formatBlankReadingTemplate(plant, true)
      .replace('DD/MM/YYYY', '14 / 11 / 2026 – 15/11/2026 (Afternoon)')
      .replace('HH:MM', '18.00 — 19:00')
      .replaceAll('____', '00123,123456')
      .replace(/Ratio /g, 'Ratio')
      .replace(/^(\d+)\. /gm, '$1)')
      .replace(/: /g, '：')
      .replace(/\n+/g, '\r\n')
      .replace('Heat Exchanger', 'HeatExchanger');
    const parsed = parseReading(text, plant);
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    assert.equal(parsed.date, '2026-11-14');
    assert.equal(parsed.time, '18:00');
    assert.equal(parsed.values[0][0], '00123,123456');
    assert.ok(parsed.issues.some((i) => i.code === 'IMPORT_TIME_RANGE'));
    assert.ok(parsed.issues.some((i) => i.code === 'IMPORT_DATE_RANGE'));
  }
});

test('invalid range endpoints and repeated headers never become valid imports', () => {
  const text = formatBlankReadingTemplate('JRE', true)
    .replace('DD/MM/YYYY', '14/11/2026')
    .replaceAll('____', '1');
  for (const time of ['07:00-25:00', '99:00-08:00', '07:99-08:00', '07:00-08:00 extra'])
    assert.equal(parseReading(text.replace('HH:MM', time), 'JRE').success, false);
  assert.equal(
    parseReading(text.replace('14/11/2026', '14/11/2026-31/11/2026'), 'JRE').success,
    false,
  );
  assert.equal(parseReading(text + '\nReading time: 08:00', 'JRE').success, true);
  assert.equal(
    parseReading(text.replace('HH:MM', '07:00') + '\nReading time: 08:00', 'JRE').success,
    false,
  );
});

test('flow-only filled templates are partial input, not empty electricity', () => {
  const text = formatBlankReadingTemplate('JRE')
    .replace('DD/MM/YYYY', '15/11/2026')
    .replace('Air Compressor Flow: ____', 'Air Compressor Flow: 00123,500001');
  const parsed = parseReading(text, 'JRE');
  assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
  assert.equal(parsed.flowReading, '00123,500001');
  assert.equal(parsed.valueCount, 0);
  assert.equal(parsed.suppliedMeters.flat().some(Boolean), false);
});

test('import feedback is bounded and complete in all three interface languages', () => {
  const text = formatBlankReadingTemplate('UNILAND')
    .replace('DD/MM/YYYY', '27/10/2026')
    .replaceAll('____', 'invalid');
  const parsed = parseReading(text, 'UNILAND');
  for (const lang of ['en', 'zh-CN', 'id']) {
    setLanguage(lang);
    const output = importFeedback(parsed, 'UNILAND');
    assert.equal(output.split('\n').length, 6);
    assert.ok(!output.includes('undefined'));
    assert.ok(!output.includes('{'));
    assert.ok(output.includes('Total'));
    assert.ok(readingText('format', { plant: 'UNILAND', rows: 34, meters: 48 }).includes('48'));
    const message = readingIssueMessage(
      {
        code: 'NET_USAGE_NEGATIVE',
        comparison: { parent: { name: 'Piping', meterIndex: 2, unit: 'kWh' }, excess: 0.01 },
      },
      'JRE',
    );
    assert.ok(message.includes('3'));
    assert.ok(message.includes('0.01 kWh'));
  }
  setLanguage('en');
});

test('blank templates contain every current meter slot and can be filled then imported', () => {
  for (const plant of Object.keys(PLANT_SCHEMAS)) {
    const template = formatBlankReadingTemplate(plant);
    const rows = PLANT_SCHEMAS[plant].rows;
    assert.ok(template.startsWith(`${plant}\n\nDD/MM/YYYY\n\n`));
    assert.equal(template.split('\n').filter((line) => /^\d+\./.test(line)).length, rows.length);
    assert.equal(
      [...template.matchAll(/____/g)].length,
      rows.reduce((n, row) => n + row.factors.length, 0) + (plant === 'JRE' ? 1 : 0),
    );
    assert.equal(parseReading(template, plant).success, false);
    assert.equal(parseReading(template.replace('DD/MM/YYYY', '07/10/2026'), plant).success, false);
    let index = 0;
    const completed = template
      .replace('DD/MM/YYYY', '07/10/2026')
      .replaceAll('____', () => `${++index},125000`);
    const parsed = parseReading(completed, plant);
    assert.equal(parsed.success, true);
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.date, '2026-10-07');
    index = 0;
    assert.deepEqual(
      parsed.values,
      rows.map((row) => row.factors.map(() => `${++index},125000`)),
    );
  }
  const jre = formatBlankReadingTemplate('JRE');
  assert.ok(
    jre.includes(
      '4. Window: ____ + ____ (Ratio 90) + ____ (Ratio 90) + ____ (Ratio 40) + ____ (Ratio 40) + ____ (Ratio 40)\n',
    ),
  );
  assert.ok(jre.includes('16. Piping Building 1#: ____ (Ratio 40) + ____ + ____\n'));
  assert.ok(jre.includes('26. Warehouse Area: ____ (Ratio 40)\n'));
  assert.ok(jre.includes('12. Air Compressor 1#: ____ (Ratio 40)\n'));
  const uniland = formatBlankReadingTemplate('UNILAND');
  assert.ok(uniland.includes('1. Total: ____ ((Ratio 3200)/1000)\n'));
  assert.ok(uniland.includes('2. Trafo 1: ____\n'));
  assert.throws(() => formatBlankReadingTemplate('other'), RangeError);
});

function filled(plant = 'JRE') {
  const draft = createDraft(plant, '2026-09-24', '2026-09-25');
  draft.rows.forEach((row) => {
    row.start.fill('100.00');
    row.end.fill('125,250000');
  });
  return draft;
}

test('JRE exports the chosen raw column, ratios and date without applying consumption rules', () => {
  const draft = filled();
  draft.rows[0].end[0] = '0001,230000'; // Decreasing counter remains a raw observation.
  draft.rows[11].inactive = true;
  draft.rows[11].end[0] = '-'; // Inactive consumption must not turn raw unknown into zero.
  draft.rows[13].end[0] = '0';
  draft.rows[1].end = ['+12.3400', '999999999999.999999'];
  draft.utilities.forEach((entry) => {
    entry.value = 'not a number';
    entry.note = 'EXCLUDED UTILITY';
  });
  const before = structuredClone(draft);
  const output = exportRawReading(draft);
  assert.deepEqual(output.issues, []);
  assert.ok(output.text.startsWith('JRE\n\n25/09/2026\n\n1. Total: 0001,230000\n'));
  assert.ok(
    output.text.includes('2. Indoor: 12.3400 (Ratio 250) + 999999999999.999999 (Ratio 40)'),
  );
  assert.ok(output.text.includes('12. Air Compressor 1#: - (Ratio 40)\n'));
  assert.ok(output.text.includes('14. New Air Compressor 2#: 0'));
  assert.ok(
    output.text.includes('28. Utility Area: 125,250000 (Ratio 1000) + 125,250000 (Ratio 40)'),
  );
  assert.ok(output.text.includes('29. Heater LPG: 125,250000 (Ratio 40)\n'));
  assert.ok(output.text.endsWith('32. Warehouse Lighting: 125,250000 (Ratio 40)'));
  assert.equal(output.text.includes('EXCLUDED UTILITY'), false);
  assert.equal(output.text.includes('not a number'), false);
  assert.deepEqual(draft, before);
});

test('UNILAND exports all 34 current table rows and labels factors without converting MWh readings', () => {
  const draft = filled('UNILAND');
  draft.rows[1].end[0] = '2,040000';
  const { text, issues } = exportRawReading(draft);
  assert.deepEqual(issues, []);
  assert.ok(text.includes('1. Total: 125,250000 ((Ratio 3200)/1000)'));
  assert.ok(text.includes('2. Trafo 1: 2,040000'));
  assert.ok(text.includes('5. Building A: 125,250000 ((Ratio 160)/1000)'));
  assert.ok(text.includes('6. Building B: 125,250000 ((Ratio 80)/1000)'));
  assert.ok(text.includes('8. SDP pompa: 125,250000 ((Ratio 20)/1000)'));
  assert.ok(text.endsWith('34. Refrigant and LPG area: 125,250000 (Ratio 40)'));
  assert.equal(text.split('\n').filter((line) => /^\d+\./.test(line)).length, 34);
  assert.equal(text.includes('New Office Building A'), true);
});

test('both factory exports can be imported back without losing raw precision or meter order', () => {
  for (const plant of Object.keys(PLANT_SCHEMAS)) {
    const draft = filled(plant);
    draft.rows[1].start[0] = '-';
    for (const side of ['start', 'end']) {
      const output = exportRawReading(draft, side);
      const imported = parseReading(output.text, plant);
      assert.equal(imported.success, true);
      assert.deepEqual(imported.issues, []);
      assert.equal(imported.date, draft[side + 'Date']);
      assert.deepEqual(
        imported.values,
        draft.rows.map((row) => row[side]),
      );
    }
  }
});

test('raw export needs only its selected date and column, not a complete consumption report', () => {
  const draft = filled();
  draft.startDate = '';
  draft.rows.forEach((row) => row.start.fill('invalid'));
  assert.deepEqual(exportRawReading(draft, 'end').issues, []);
  assert.equal(exportRawReading(draft, 'start').text, '');
  draft.startDate = '2026-09-26';
  draft.rows.forEach((row) => row.start.fill('9'));
  assert.ok(exportRawReading(draft, 'start').text.startsWith('JRE\n\n26/09/2026'));
});

test('empty, invalid and malformed data never produces a partial export or silent zeros', () => {
  for (const value of ['', ' ', '1e3', '1,000.25', '-2', '1.1234567', '1000000000001', null]) {
    const draft = filled();
    draft.rows[1].end[0] = value;
    const output = exportRawReading(draft);
    assert.equal(output.text, '');
    assert.equal(output.issues[0].rowIndex, 1);
    assert.equal(output.issues[0].meterIndex, 0);
  }
  const draft = filled();
  draft.endDate = '2026-02-30';
  assert.deepEqual(exportRawReading(draft).issues, [{ code: 'DATE' }]);
  assert.equal(exportRawReading(draft, 'other').text, '');
  assert.equal(exportRawReading(null).text, '');
  draft.rows[0].end.push('7');
  assert.equal(exportRawReading(draft).text, '');
  draft.rows.pop();
  assert.deepEqual(exportRawReading(draft).issues, [{ code: 'SHAPE' }]);
});

// raw meter export
{
  test('JRE full raw flow snapshots accept whitespace changes and retain exact notes and readings', () => {
    const draft = filled('JRE');
    draft.airCompressor = { start: '0010.000001', end: '0020,000002' };
    const text = exportAllRawReadings(draft).text;
    assert.match(text, /Air Compressor: 0020,000002 Nm³/);
    assert.equal(text.match(/^Air Compressor:.*Nm³$/gm)?.length, 1);
    const [body, notes] = text.split('\n\nNotes:\n');
    const loose =
      body.replace(/\n\n/g, '\n').replace(/: /g, ':    ') +
      (notes === undefined ? '' : '\nNotes:\n' + notes);
    const parsed = parseRawReading(loose, draft);
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    assert.deepEqual(parsed.raw.airCompressor, draft.airCompressor);
    assert.deepEqual(parsed.raw.gas, draft.gas);
    assert.deepEqual(parsed.raw.utilities, draft.utilities);
    const blankFlow = text.replace('Air Compressor: 0020,000002 Nm³', 'Air Compressor: ____ Nm³');
    assert.deepEqual(parseRawReading(blankFlow, draft).raw.airCompressor, draft.airCompressor);
    const legacy = text.replace(
      /\n\nCumulative Air Compressor reading:\nAir Compressor: [^\n]+/,
      '',
    );
    assert.equal(parseRawReading(legacy, draft).success, true);
    const duplicate = text.replace(
      'Cumulative Air Compressor reading:',
      'Cumulative Air Compressor reading:\nAir Compressor: 5 Nm³',
    );
    const rejected = parseRawReading(duplicate, draft);
    assert.equal(rejected.success, false);
    assert.match(rejected.issues.at(-1).message, /Air Compressor.*Nothing was changed/);
  });

  test('plain flow imports accept unit and spacing variants but identify wrong units and duplicates', () => {
    const draft = filled('JRE');
    const text = exportRawReading(draft).text;
    for (const suffix of [
      '\nAir Compressor Flow:0010,2500 Nm3',
      '\n\nFlow Meter Air Compressor : 0010,2500 Nm^3',
    ]) {
      const parsed = parseReading(text + suffix, 'JRE');
      assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
      assert.equal(parsed.flowReading, '0010,2500');
    }
    for (const suffix of [
      '\nAir Compressor Flow: 10 kg',
      '\nAir Compressor Flow: 10 Nm³\nAir Compressor Flow: 11 Nm³',
    ]) {
      const parsed = parseReading(text + suffix, 'JRE');
      assert.equal(parsed.success, false);
      const issue = parsed.issues.find((i) => i.code === 'IMPORT_FLOW');
      assert.ok(issue.sourceLine > 0);
      assert.match(issue.message, /Line \d+.*Nm³.*Use/);
    }
  });

  function filled(plant, kind = 'daily') {
    const d =
      kind === 'daily'
        ? createDraft(plant, '2026-11-01', '2026-11-02')
        : kind === 'workingHours'
          ? createWorkingHoursDraft(plant, '2026-11-01')
          : createNightShiftDraft(plant, '2026-11-01');
    d.rows.forEach((r) => {
      r.start.fill('100.000001');
      r.end.fill('125,250000');
    });
    d.water = { start: '100.000001', end: '135,250000' };
    if (plant === 'JRE')
      d.additionalReadings = Array.from({ length: 4 }, () => ({
        start: '200.000001',
        end: '230,250000',
      }));
    d.gas.entries.forEach((g, i) => {
      g.enabled = true;
      g.start = {
        reading: '0010.000001',
        temperature: i === 3 ? '-10,125000' : '',
        ...(i === 3 && plant === 'JRE' ? { unit: 'mm' } : {}),
      };
      g.end = {
        reading: '0025,250000',
        temperature: i === 3 ? '+33.500000' : '',
        ...(i === 3 && plant === 'JRE' ? { unit: 'mm' } : {}),
      };
    });
    return d;
  }

  test('all modes copy exact selected raw observations for both plants, without conversion or mutation', () => {
    for (const plant of ['JRE', 'UNILAND'])
      for (const kind of ['daily', 'workingHours', 'nightShift']) {
        const d = filled(plant, kind),
          before = structuredClone(d);
        for (const side of ['start', 'end']) {
          const out = exportAllRawReadings(d, side),
            value = side === 'start' ? '0010.000001' : '0025,250000';
          assert.deepEqual(out.issues, []);
          assert.ok(out.text.startsWith(exportRawReading(d, side).text + '\n\n'));
          assert.ok(out.text.includes('LPG: ' + value + ' %'));
          assert.ok(out.text.includes('Oxygen: ' + value + ' mmWC'));
          assert.ok(out.text.includes('Nitrogen: ' + value + ' mmH2O'));
          assert.ok(
            out.text.includes(
              'Refrigerant R32: ' +
                value +
                ' mm; temperature: ' +
                (side === 'start' ? '-10,125000' : '+33.500000') +
                ' °C',
            ),
          );
          assert.ok(out.text.includes('Water: ' + d.water[side] + ' m³'));
          if (plant === 'JRE')
            for (const name of ['T1', 'T2', 'T3', 'T4'])
              assert.ok(out.text.includes(name + ': ' + d.additionalReadings[0][side] + ' kWh'));
          else {
            assert.match(out.text, /2\. Trafo 1: 1/);
            assert.match(out.text, /Trafo 1, 2 and 3 cumulative readings are in MWh/);
            assert.doesNotMatch(out.text, /\nT[1-4]:/);
          }
          assert.doesNotMatch(out.text, /Consumption:|Converted stock|Gap:/);
        }
        assert.deepEqual(d, before);
      }
  });

  test('refills retain before/after raw readings, temperatures and explicit period context', () => {
    const d = filled('UNILAND', 'nightShift');
    d.gas.entries[3].refills.push({
      before: { reading: '10.000001', temperature: '31,125', unit: 'mm' },
      after: { reading: '11,000002', temperature: '32.25', unit: 'mm' },
    });
    const out = exportAllRawReadings(d);
    assert.deepEqual(out.issues, []);
    assert.match(
      out.text,
      /Refill observations for 01\/11\/2026 17:00 WIB to 02\/11\/2026 08:00 WIB/,
    );
    assert.match(out.text, /Event times not recorded\./);
    assert.match(out.text, /Before: 10\.000001 mm; temperature: 31,125 °C/);
    assert.match(out.text, /After: 11,000002 mm; temperature: 32\.25 °C/);
  });

  test('manual totals, unspecified units, notes and disabled retained tank readings stay distinct', () => {
    const d = filled('UNILAND');
    d.gas.entries[0].enabled = false;
    d.utilities[0] = { value: '1,250000', note: 'Check first\nSecond line' };
    d.utilities[1].value = '120.500000';
    d.utilities[6].value = '3,000001';
    d.utilities[2].value = 'HIDDEN OLD MANUAL VALUE';
    d.additionalReadings = [{ start: 'LEGACY', end: 'LEGACY' }];
    const out = exportAllRawReadings(d);
    assert.deepEqual(out.issues, []);
    assert.match(out.text, /LPG: 0025,250000 % \(tank entry off\)/);
    assert.match(out.text, /Entered values, not cumulative meter readings\./);
    assert.match(out.text, /LPG: 1,250000 Nm3/);
    assert.match(out.text, /Air Compressor: 120\.500000 Nm3/);
    assert.match(out.text, /R454B: 3,000001 \(unit not specified\)/);
    assert.match(out.text, /Notes:\nLPG:\n  Check first\n  Second line/);
    assert.doesNotMatch(out.text, /LEGACY|HIDDEN OLD/);
  });

  test('missing optional observations are explicit placeholders, while explicit zero and unavailable stay exact', () => {
    const d = filled('JRE');
    delete d.additionalReadings;
    delete d.gas;
    delete d.water;
    d.utilities[4].value = '5.25';
    let out = exportAllRawReadings(d);
    assert.deepEqual(out.issues, []);
    assert.ok(out.notices.includes('T1'));
    assert.match(out.text, /T1: ____ kWh/);
    assert.match(out.text, /Water: ____ m³/);
    assert.match(out.text, /Water: 5\.25 m³/);
    d.water = { start: '', end: '0' };
    d.additionalReadings = Array.from({ length: 4 }, () => ({ start: '', end: '-' }));
    out = exportAllRawReadings(d);
    assert.match(out.text, /Water: 0 m³/);
    assert.match(out.text, /T4: - kWh/);
    assert.doesNotMatch(out.text, /Water: 5\.25/);
  });

  test('raw sharing does not require valid opposite readings or calibration-range conversion', () => {
    const d = filled('JRE');
    d.rows.forEach((r) => r.start.fill('unfinished'));
    d.startDate = '';
    d.gas.entries[3].end = { reading: '0', temperature: '55.000001', unit: 'mm' };
    const out = exportAllRawReadings(d);
    assert.deepEqual(out.issues, []);
    assert.match(out.text, /Refrigerant R32: 0 mm; temperature: 55\.000001 °C/);
  });

  test('invalid scalars and malformed collections block copying instead of dropping data', () => {
    const temp = filled('JRE');
    temp.gas.entries[3].end.temperature = '-+1';
    assert.equal(exportAllRawReadings(temp).text, '');
    for (const value of ['1e3', '-1', '1.1234567', '1000000000000.000001', null]) {
      const d = filled('JRE');
      d.water.end = value;
      const out = exportAllRawReadings(d);
      assert.equal(out.text, '');
      assert.equal(out.issues[0].code, 'RAW_INVALID');
    }
    const d = filled('JRE');
    d.gas.entries.pop();
    assert.equal(exportAllRawReadings(d).text, '');
    assert.equal(exportAllRawReadings(null).text, '');
    d.endDate = '2026-02-30';
    assert.deepEqual(exportAllRawReadings(d).issues, [{ code: 'DATE' }]);
  });

  test('electricity-only round trip remains unchanged and full snapshots are explicitly sharing output', () => {
    for (const plant of ['JRE', 'UNILAND']) {
      const d = filled(plant),
        raw = exportRawReading(d).text;
      assert.equal(parseReading(raw, plant).success, true);
      assert.equal(parseReading(exportAllRawReadings(d).text, plant).success, false);
    }
  });

  test('full raw snapshots round trip both factories, sides and modes without altering the opposite observation', () => {
    for (const plant of ['JRE', 'UNILAND'])
      for (const mode of ['daily', 'workingHours', 'nightShift'])
        for (const side of ['start', 'end']) {
          const source = filled(plant, mode);
          source.gas.entries[0].refills = [
            {
              before: { reading: '10', temperature: '' },
              after: { reading: '30', temperature: '' },
            },
          ];
          source.gas.entries[1].enabled = false;
          source.utilities[2].value = '12,5';
          if (plant === 'JRE') {
            source.gas.entries[3][side] = { reading: '123.456', temperature: '', unit: 'kg' };
            source.gas.entries[3].refills = [
              {
                before: { reading: '100', temperature: '33.5', unit: 'mm' },
                after: { reading: '300.125', temperature: '', unit: 'kg' },
              },
            ];
          }
          source.utilities[1].note = 'Synthetic note\nSecond line';
          const raw = exportAllRawReadings(source, side).text;
          const before = structuredClone(source);
          const parsed = parseRawReading(raw, source, side);
          assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
          assert.equal(exportAllRawReadings(parsed.raw, side).text, raw);
          assert.deepEqual(source, before);
          assert.equal(parseRawReading(raw.replaceAll('\n', '\r\n'), source, side).success, true);
          const wrongPeriod = structuredClone(source);
          wrongPeriod[side + 'Date'] = '2026-11-10';
          assert.equal(parseRawReading(raw, wrongPeriod, side).success, false);
          assert.equal(parseRawReading(raw + '\n\nUnknown: 123', source, side).success, false);
        }
  });

  test('previous full snapshots preserve a newly added Outdoor observation at the same boundary', () => {
    for (const mode of ['daily', 'workingHours', 'nightShift']) {
      const draft = filled('JRE', mode);
      for (const side of ['start', 'end']) {
        const raw = exportAllRawReadings(draft, side).text;
        const old = raw.replace(/^(3\. Outdoor: .*?) \+ [^+\n]+ \(Ratio 40\)$/m, '$1');
        assert.notEqual(old, raw);
        for (const text of [old, old.replace(/^(3\. Outdoor:.*)$/m, '$1 + ____ (Ratio 40)')]) {
          const parsed = parseRawReading(text, draft, side);
          assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
          assert.equal(parsed.suppliedMeters[2][2], false);
          assert.equal(parsed.raw.rows[2][side][2], draft.rows[2][side][2]);
        }
        assert.equal(
          parseRawReading(old.replace('Ratio 40', 'Ratio 99'), draft, side).success,
          false,
        );
      }
    }
  });

  test('legacy manual Water and absent tank observations survive full raw import', () => {
    for (const plant of ['JRE', 'UNILAND']) {
      const draft = filled(plant);
      delete draft.water;
      delete draft.gas;
      draft.utilities[4].value = '12.5';
      const raw = exportAllRawReadings(draft).text;
      const parsed = parseRawReading(raw, draft);
      assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
      assert.equal(parsed.raw.water, undefined);
      assert.equal(parsed.raw.utilities[4].value, '12.5');
      assert.equal(exportAllRawReadings(parsed.raw).text, raw);
    }
  });

  test('a blank manual Water total is accepted when cumulative Water is known', () => {
    for (const plant of ['JRE', 'UNILAND']) {
      const source = filled(plant);
      delete source.water;
      const raw = exportAllRawReadings(source).text;
      assert.match(raw, /\nWater: ____ m³\n[\s\S]*\nWater: ____ m³/);
      const target = filled(plant);
      target.water = { start: '100', end: '135' };
      const parsed = parseRawReading(raw, target);
      assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
      assert.deepEqual(parsed.raw.water, { start: '100', end: '135' });
      // An entered total still contradicts cumulative readings.
      const total = raw.replace(/\nWater: ____ m³(?![\s\S]*\nWater: ____)/, '\nWater: 12 m³');
      assert.equal(parseRawReading(total, target).success, false);
    }
  });

  test('blank JRE cumulative air flow keeps one raw entry and imports in every period', () => {
    for (const mode of ['daily', 'workingHours', 'nightShift'])
      for (const side of ['start', 'end']) {
        const draft = filled('JRE', mode);
        const before = structuredClone(draft);
        const raw = exportAllRawReadings(draft, side).text;
        assert.equal(raw.match(/^Air Compressor: ____ Nm³$/gm)?.length, 1);
        const parsed = parseRawReading(raw, draft, side);
        assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
        assert.deepEqual(parsed.raw.airCompressor, draft.airCompressor);
        assert.deepEqual(draft, before);
      }
  });

  test('full raw reading windows select the first time for shifts and keep daily at 08:00', () => {
    for (const plant of ['JRE', 'UNILAND'])
      for (const [mode, time, range] of [
        ['daily', '08:00', '07:00–08:00'],
        ['workingHours', '18:00', '18:00-19:00'],
        ['nightShift', '07:00', '07:00—08:00'],
      ]) {
        const draft = filled(plant, mode);
        if (mode !== 'daily') draft.endTime = time;
        const before = structuredClone(draft);
        const raw = exportAllRawReadings(draft).text;
        const input = raw
          .replace(/^(\d{2}\/\d{2}\/\d{4})$/m, '$1 (Morning)')
          .replace(/^Reading time:.*\n/m, '')
          .replace(/^(\d{2}\/\d{2}\/\d{4} \(Morning\))$/m, '$1\nReading time: ' + range + ' WIB')
          .replace(/^(Selected observation:.*) \d{2}:\d{2} WIB/m, '$1 17:00 WIB')
          .replace(/\n\n/g, '\n')
          .replace(/: /g, '：')
          .replace(/(\d) kWh/g, '$1kwh');
        const parsed = parseRawReading(input, draft);
        assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
        assert.equal(parsed.time, time);
        assert.equal(exportAllRawReadings(parsed.raw).text, exportAllRawReadings(draft).text);
        assert.equal(
          exportAllRawReadings(parsed.raw, 'start').text,
          exportAllRawReadings(draft, 'start').text,
        );
        assert.deepEqual(draft, before);
        assert.equal(
          parsed.issues.filter((i) => i.code === 'IMPORT_DAILY_TIME').length,
          mode === 'daily' ? 1 : 0,
        );
        assert.ok(parsed.issues.some((i) => i.code === 'IMPORT_OBSERVATION'));
      }
  });

  test('destination preparation retains its opposite raw readings and rejects mismatched refill context', () => {
    const source = filled('JRE', 'workingHours');
    const text = exportAllRawReadings(source).text.replace('17:00 WIB', '18:00-19:00 WIB');
    const destination = structuredClone(source);
    destination.endTime = '18:00';
    destination.water.start = '00012.345678';
    destination.gas.entries[3].start = { reading: '125.987654', temperature: '', unit: 'kg' };
    const parsed = parseRawReading(text, source, 'end', () => destination);
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    assert.equal(parsed.raw.water.start, destination.water.start);
    assert.deepEqual(parsed.raw.gas.entries[3].start, destination.gas.entries[3].start);
    source.gas.entries[0].refills = [
      { before: { reading: '10', temperature: '' }, after: { reading: '20', temperature: '' } },
    ];
    const refills = exportAllRawReadings(source).text.replace(
      'Reading time: 17:00',
      'Reading time: 18:00-19:00',
    );
    const before = structuredClone(destination);
    const adjusted = parseRawReading(refills, source, 'end', () => destination);
    assert.equal(adjusted.success, true, JSON.stringify(adjusted.issues));
    assert.deepEqual(adjusted.raw.gas.entries[0].refills, source.gas.entries[0].refills);
    const rejected = parseRawReading(
      refills.replace('Refill observations for 01/11/2026', 'Refill observations for 31/10/2026'),
      source,
      'end',
      () => destination,
    );
    assert.equal(rejected.success, false);
    assert.match(rejected.issues.at(-1).message, /Refill period does not match/);
    assert.deepEqual(destination, before);
  });

  test('omitted refill and note sections never erase saved context, and blank manual totals remain unsupplied', () => {
    for (const plant of ['JRE', 'UNILAND']) {
      const source = filled(plant);
      const target = structuredClone(source);
      target.gas.entries[0].refills = [
        { before: { reading: '10', temperature: '' }, after: { reading: '20', temperature: '' } },
      ];
      target.utilities[0].note = 'Saved note\nLiteral  spaces: untouched';
      if (plant === 'UNILAND') target.utilities[1].value = '0012,345678';
      const before = structuredClone(target);
      const parsed = parseRawReading(exportAllRawReadings(source).text, target);
      assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
      assert.deepEqual(parsed.raw.gas.entries[0].refills, target.gas.entries[0].refills);
      assert.equal(parsed.raw.utilities[0].note, target.utilities[0].note);
      if (plant === 'UNILAND') assert.equal(parsed.raw.utilities[1].value, '0012,345678');
      assert.deepEqual(target, before);
    }
  });

  test('UNILAND context follows a corrected endpoint but cannot move totals between dates', () => {
    const source = filled('UNILAND', 'workingHours');
    const destination = structuredClone(source);
    destination.endTime = '18:00';
    const snapshot = () =>
      exportAllRawReadings(source).text.replace('Reading time: 17:00', 'Reading time: 18:00-19:00');
    let parsed = parseRawReading(snapshot(), destination);
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    source.utilities[1].value = '12.3';
    parsed = parseRawReading(snapshot(), destination);
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    assert.equal(parsed.raw.utilities[1].value, '12.3');
    parsed = parseRawReading(
      snapshot().replace(
        'Manual period totals for 01/11/2026',
        'Manual period totals for 31/10/2026',
      ),
      destination,
    );
    assert.equal(parsed.success, false);
    assert.match(parsed.issues.at(-1).message, /Manual totals period does not match/);
  });

  test('misspelled date notes, encoded indentation and legacy refill metadata retain both gases exactly', () => {
    const source = filled('JRE', 'workingHours');
    source.gas.entries[2].refills = [
      {
        before: { reading: '1234.500001', temperature: '' },
        after: { reading: '2345,600002', temperature: '' },
      },
    ];
    source.gas.entries[3].start = { reading: '10000', temperature: '', unit: 'kg' };
    source.gas.entries[3].end = { reading: '20000', temperature: '', unit: 'kg' };
    source.gas.entries[3].refills = [
      {
        before: { reading: '1000.123456', temperature: '', unit: 'kg' },
        after: { reading: '21000,654321', temperature: '', unit: 'kg' },
      },
    ];
    const destination = structuredClone(source);
    destination.endTime = '18:00';
    const text = exportAllRawReadings(source)
      .text.replace(
        '01/11/2026\nReading time: 17:00',
        '01/11/2026 (Afternon)\nReading time: 18:00-19:00',
      )
      .replaceAll('  Before:', '&#x20; Before:')
      .replaceAll('  After:', '&nbsp;After:');
    const before = structuredClone(destination);
    const parsed = parseRawReading(text, destination);
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    assert.equal(parsed.time, '18:00');
    assert.deepEqual(parsed.raw.gas.entries[2].refills, source.gas.entries[2].refills);
    assert.deepEqual(parsed.raw.gas.entries[3].refills, source.gas.entries[3].refills);
    assert.ok(parsed.issues.some((i) => i.code === 'IMPORT_CONTEXT'));
    assert.deepEqual(destination, before);
  });

  test('legacy full copies without Selected observation use their header and keep an omitted flow reading', () => {
    for (const plant of ['JRE', 'UNILAND'])
      for (const mode of ['daily', 'workingHours', 'nightShift']) {
        const draft = filled(plant, mode);
        if (plant === 'JRE') draft.airCompressor = { start: '0010.123456', end: '0020,654321' };
        const before = structuredClone(draft);
        let text = exportAllRawReadings(draft)
          .text.replace(/\n\nSelected observation:[^\n]+/, '')
          .replace(/\n\nCumulative Air Compressor reading:\nAir Compressor: [^\n]+/, '');
        if (mode === 'daily')
          text = text.replace(
            /^(\d{2}\/\d{2}\/\d{4})$/m,
            '$1 (Morning)\nReading time: 07:00-08:00 WIB',
          );
        const parsed = parseRawReading(text, draft);
        assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
        assert.equal(parsed.date, draft.endDate);
        assert.equal(parsed.time, mode === 'workingHours' ? '17:00' : '08:00');
        assert.deepEqual(parsed.raw.rows, draft.rows);
        assert.deepEqual(parsed.raw.additionalReadings, draft.additionalReadings);
        assert.deepEqual(parsed.raw.water, draft.water);
        assert.deepEqual(parsed.raw.gas, draft.gas);
        if (plant === 'JRE') assert.deepEqual(parsed.raw.airCompressor, draft.airCompressor);
        assert.equal(parseRawReading(text.replace(/\n\n/g, '\n'), draft).success, true);
        const malformed = exportAllRawReadings(draft).text.replace(
          /Selected observation:[^\n]+/,
          'Selected observation: End, invalid timestamp',
        );
        assert.equal(parseRawReading(malformed, draft).success, false);
        assert.deepEqual(draft, before);
        assert.equal(parseRawReading(text + '\n\nUnknown: 7', draft).success, false);
      }
  });
}

const colNumber = (text) => [...text].reduce((value, c) => value * 26 + c.charCodeAt(0) - 64, 0);
const get = (row, column) => row.values[row.columns.findIndex((c) => c.column === column)];
for (const plant of ['JRE', 'UNILAND']) {
  test(plant + ' exports every fixed workbook position and preserves its separator', () => {
    const layout = EXCEL_LAYOUTS[plant],
      first = colNumber(layout.start);
    assert.equal(layout.columns.length, plant === 'JRE' ? 49 : 44);
    layout.columns.forEach((c, i) => assert.equal(colNumber(c.column), first + i));
    for (const c of layout.columns.filter((c) => c.source === 'row'))
      assert.ok(
        PLANT_SCHEMAS[plant].rows.some((r) => r.name === c.name),
        c.name,
      );
    for (const draft of reportPeriods(plant, '2026-10-27')) {
      const report = calculateDraft(draft),
        before = JSON.stringify({ draft, report }),
        row = buildExcelRow(draft, report);
      const tsv = excelRowToTSV(row);
      assert.equal(tsv.split('\t').length, layout.columns.length);
      assert.equal(get(row, layout.separator), '');
      assert.ok(!/20\d{2}-\d{2}-\d{2}/.test(tsv) && !tsv.includes('\n'));
      assert.equal(JSON.stringify({ draft, report }), before);
      for (const c of layout.columns.filter((c) => c.source === 'row')) {
        const source = report.calculatedRows.find((r) => r.name === c.name);
        assert.equal(get(row, c.column), source.missing ? '-' : String(source.totalEnergy));
      }
    }
  });
}
test('JRE copies T1-T4 consumption, current net rows, gap and Water with no date', () => {
  const draft = reportPeriods('JRE', '2026-10-27')[0];
  draft.additionalReadings = [
    { start: '0', end: '0' },
    { start: '10', end: '12.345678' },
    { start: '100', end: '103' },
    { start: '200', end: '205' },
  ];
  const report = calculateDraft(draft),
    row = buildExcelRow(draft, report);
  assert.deepEqual(row.values.slice(0, 4), ['0', '2.345678', '3', '5']);
  assert.equal(get(row, 'I'), String(report.gapKWh));
  assert.equal(get(row, 'J'), String(report.subAreasSumKWh));
  for (const [column, index] of [
    ['P', 15],
    ['AD', 19],
    ['AJ', 18],
    ['AM', 25],
  ])
    assert.equal(get(row, column), String(report.calculatedRows[index].totalEnergy));
  assert.equal(get(row, 'BA'), '2');
  assert.equal(get(row, 'AW'), '');
  assert.equal(get(row, 'AZ'), '');
  assert.ok(excelRowPreview(row).startsWith('E: T1 (kWh) = 0'));
  const empty = buildExcelRow(
    reportPeriods('JRE', '2026-10-27')[0],
    calculateDraft(reportPeriods('JRE', '2026-10-27')[0]),
  );
  assert.ok(excelRowToTSV(empty).startsWith('\t\t\t\t'));
});
test('UNILAND keeps direct equipment separate and never maps an unknown lab to Spot Welding', () => {
  const draft = reportPeriods('UNILAND', '2026-10-27')[0];
  const report = calculateDraft(draft);
  report.calculatedRows.forEach((r, i) => {
    r.totalEnergy = i + 0.125;
    r.missing = false;
  });
  const row = buildExcelRow(draft, report),
    index = (n) => PLANT_SCHEMAS.UNILAND.rows.findIndex((r) => r.name === n);
  for (const [column, name] of [
    ['BE', 'Indoor'],
    ['BG', 'Outdoor'],
    ['BH', 'Heat Exchanger'],
    ['BI', 'Building A'],
    ['BP', 'Trafo 1'],
    ['BQ', 'Trafo 2'],
    ['BR', 'Trafo 3'],
    ['BS', 'Piping'],
    ['BW', 'Vacum box indoor'],
    ['CA', 'Line compressor outdoor'],
    ['CB', 'SV window'],
    ['CF', '10HP Enthalpy Difference Lab'],
    ['CH', 'Painting'],
    ['CI', 'Dryer'],
    ['CN', 'Charger Forklift Area'],
  ])
    assert.equal(get(row, column), String(index(name) + 0.125));
  for (const column of ['BF', 'BJ', 'BO', 'CJ', 'CO']) assert.equal(get(row, column), '');
  assert.equal(row.columns.find((c) => c.column === 'BI').unit, 'MWh');
  assert.equal(row.columns.find((c) => c.column === 'BE').unit, 'kWh');
});
function tanks(plant) {
  const draft = reportPeriods(plant, '2026-10-27')[0];
  draft.gas = createGasDraft(plant);
  for (const [i, start, end, before, after] of [
    [0, '40', '30', '20', '50'],
    [1, '500', '400', '300', '700'],
    [2, '500', '400', '300', '800'],
    [3, '1000', '700', '800', '1200'],
  ]) {
    const point = (reading) => ({
      reading,
      temperature: i === 3 ? '30' : '',
      ...(i === 3 ? { unit: 'mm' } : {}),
    });
    draft.gas.entries[i] = {
      enabled: true,
      start: point(start),
      end: point(end),
      refills: [{ before: point(before), after: point(after) }],
    };
  }
  return draft;
}
test('UNILAND exports refill-corrected raw units while JRE exports converted signed kg', () => {
  let draft = tanks('UNILAND'),
    report = calculateDraft(draft),
    row = buildExcelRow(draft, report);
  assert.equal(report.success, true, JSON.stringify(report.issues));
  for (const [column, value] of [
    ['CS', '40'],
    ['CR', '500'],
    ['CQ', '600'],
    ['CV', '700'],
  ])
    assert.equal(get(row, column), value);
  assert.equal(row.columns.find((c) => c.column === 'CS').unit, '%');
  assert.notEqual(get(row, 'CQ'), String(report.gasResults.find((g) => g.gas === 'N2').kg));
  draft = tanks('JRE');
  report = calculateDraft(draft);
  row = buildExcelRow(draft, report);
  for (const [column, id] of [
    ['AS', 'LPG'],
    ['AT', 'O2'],
    ['AU', 'N2'],
    ['AV', 'R32'],
  ])
    assert.equal(get(row, column), gasMassText(report.gasResults.find((g) => g.gas === id).kg));
});
test('raw gas balances keep zero, decimal precision and measured stock increases without a temperature correction', () => {
  const draft = tanks('UNILAND');
  draft.gas.entries[2] = {
    enabled: true,
    start: { reading: '500.000001', temperature: '' },
    end: { reading: '600.000002', temperature: '' },
    refills: [],
  };
  draft.gas.entries[3] = {
    enabled: true,
    start: { reading: '1000', temperature: '30', unit: 'mm' },
    end: { reading: '1000', temperature: '40', unit: 'mm' },
    refills: [],
  };
  const report = calculateDraft(draft),
    row = buildExcelRow(draft, report);
  assert.equal(get(row, 'CQ'), '-100.000001');
  assert.equal(get(row, 'CV'), '0');
  assert.ok(row.notes.some((n) => n.column === 'CQ' && n.code === 'stockIncrease'));
  assert.notEqual(report.gasResults.find((g) => g.gas === 'R32').kg, 0);
});
test('manual utilities stay in workbook units, preserve exact decimals and exclude notes or formulas', () => {
  const draft = reportPeriods('UNILAND', '2026-10-27')[0];
  for (const [index, value] of [
    [0, '12,5'],
    [1, '0'],
    [2, '  '],
    [3, '99.001'],
    [5, '999999999999.999999'],
    [6, '3.125'],
  ])
    draft.utilities[index].value = value;
  draft.utilities[0].note = '=HYPERLINK("https://example.invalid")';
  const row = buildExcelRow(draft, calculateDraft(draft));
  for (const [column, value] of [
    ['CS', '12.5'],
    ['CP', '0'],
    ['CR', ''],
    ['CQ', '99.001'],
    ['CV', '999999999999.999999'],
    ['CU', '3.125'],
  ])
    assert.equal(get(row, column), value);
  assert.equal(row.columns.find((c) => c.column === 'CS').unit, 'Nm³');
  assert.ok(!excelRowToTSV(row).includes('='));
});
test('missing and unavailable readings keep slots and never produce false zero', () => {
  const draft = tanks('JRE');
  draft.rows[1].end[0] = '-';
  draft.gas.entries[0].end.reading = '-';
  draft.water.end = '-';
  const row = buildExcelRow(draft, calculateDraft(draft));
  for (const column of ['K', 'I', 'J', 'AS', 'BA']) assert.equal(get(row, column), '-');
  assert.equal(get(row, 'AR'), '');
});

test('Excel uses exact first matches and refreshes its lookup on every export', () => {
  const draft = reportPeriods('JRE', '2026-11-03')[0];
  const report = calculateDraft(draft);
  const indoor = report.calculatedRows.find((item) => item.name === 'Indoor');
  indoor.totalEnergy = 0;
  indoor.missing = false;
  report.calculatedRows.unshift({ ...indoor, name: ' indoor ', totalEnergy: 999 });
  report.calculatedRows.push({ ...indoor, totalEnergy: 888 });
  report.gasResults = [
    { gas: 'LPG', kg: 1.000001, kgText: '1.000001' },
    { gas: 'LPG', kg: 500, kgText: '500' },
  ];
  const before = structuredClone({ draft, report });
  const exported = buildExcelRow(draft, report);
  assert.equal(get(exported, 'K'), '0');
  assert.equal(get(exported, 'AS'), '1.000001');
  assert.deepEqual({ draft, report }, before);
  indoor.missing = true;
  assert.equal(get(buildExcelRow(draft, report), 'K'), '-');
  indoor.missing = false;
  indoor.totalEnergy = 3.125;
  assert.equal(get(buildExcelRow(draft, report), 'K'), '3.125');
});

test('blank T1 to T4, gas and Water fields of a full import keep the known readings', () => {
  const source = createDraft('JRE', '2026-10-05', '2026-10-06');
  source.rows.forEach((row) => row.end.fill('110'));
  source.additionalReadings = Array.from({ length: 4 }, () => ({ start: '', end: '' }));
  source.additionalReadings[1].end = '88';
  source.water = { start: '', end: '' };
  const { text } = exportAllRawReadings(source, 'end');
  assert.match(text, /T1: ____ kWh/);
  const target = createDraft('JRE', '2026-10-05', '2026-10-06');
  target.additionalReadings = Array.from({ length: 4 }, () => ({ start: '', end: '77' }));
  target.water = { start: '', end: '55' };
  target.gas.entries[0].enabled = true;
  Object.assign(target.gas.entries[0].end, { reading: '40', temperature: '20' });
  const parsed = parseRawReading(text, target, 'end');
  assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
  assert.deepEqual(
    parsed.raw.additionalReadings.map((row) => row.end),
    ['77', '88', '77', '77'],
  );
  assert.equal(parsed.raw.water.end, '55');
  assert.equal(parsed.raw.gas.entries[0].enabled, true);
  assert.equal(parsed.raw.gas.entries[0].end.reading, '40');
  assert.equal(parsed.raw.gas.entries[0].end.temperature, '20');
});
