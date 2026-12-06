import assert from 'node:assert/strict';
import {
  buildBuiltinMeterConfig,
  createMeterConfigResolver,
  validateMeterConfig,
} from '../../meter-config.js';

export function positiveMeterConfig(factory) {
  const effectiveFrom = '2026-12-05T00:00+07:00';
  const document = buildBuiltinMeterConfig(factory);
  const archivedId = factory === 'JRE' ? 'JRE:r23' : 'UNILAND:r33';
  const renamedId = factory === 'JRE' ? 'JRE:r7' : 'UNILAND:r0';
  const addedId = 'row:00000000-0000-4000-8000-000000000001';
  const addedMeter = 'meter:00000000-0000-4000-8000-000000000001';
  const name = 'New laboratory feed';
  const notes = 'Synthetic authenticated equipment note';
  document.rows.find(({ id }) => id === archivedId).archived = true;
  const previousPosition = document.rows.findIndex(({ id }) => id === renamedId);
  const [renamed] = document.rows.splice(previousPosition, 1);
  const originalName = renamed.name;
  renamed.name += ' West';
  document.rows.push(renamed);
  document.rows.unshift({
    id: addedId,
    name,
    notes,
    unit: 'kWh',
    archived: false,
    aliases: [],
    rules: {},
    meters: [
      {
        id: addedMeter,
        label: 'Test x40 counter',
        factor: { kind: 'multiply', value: '40' },
        archived: false,
      },
    ],
  });
  const column = document.excel.columns.find(({ ref }) => ref === archivedId).column;
  const index = document.excel.columns.findIndex((cell) => cell.column === column);
  document.excel.columns[index] = { column, kind: 'equipment', name, unit: 'kWh', ref: addedId };
  const result = validateMeterConfig(
    { factory, baseVersion: 0, effectiveFrom, reason: 'Synthetic workflow', document },
    { nowWIB: effectiveFrom },
  );
  assert.deepEqual(result.issues, []);
  const resolver = createMeterConfigResolver([
    { factory, version: 1, effectiveFrom, document: result.document },
  ]);
  return {
    resolver,
    config: resolver.get(factory, 1),
    archivedId,
    renamedId,
    originalName,
    renamed: renamed.name,
    addedId,
    addedMeter,
    name,
    notes,
    column,
  };
}
