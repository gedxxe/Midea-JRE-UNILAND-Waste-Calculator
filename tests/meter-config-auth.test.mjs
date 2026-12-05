import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertMeterConfigEditor, isMeterConfigEditor } from '../server/meter-config-auth.js';
import { HttpError } from '../server/http.js';
import { username } from '../server/password.js';

test('only the exact active power-engineer admin with a settled password may edit', () => {
  const editor = {
    username: 'power-engineer',
    role: 'admin',
    active: true,
    must_change_password: false,
  };
  assert.equal(username(' Power-Engineer '), editor.username);
  assert.equal(isMeterConfigEditor(editor), true);
  assert.doesNotThrow(() => assertMeterConfigEditor(editor));
  for (const account of [
    null,
    { ...editor, username: 'other-admin' },
    { ...editor, role: 'operator' },
    { ...editor, active: false },
    { ...editor, must_change_password: true },
    { ...editor, username: 'Power-Engineer' },
    { ...editor, username: 'POWER-ENGINEER' },
    { ...editor, username: ' power-engineer' },
    { ...editor, active: undefined },
    { ...editor, must_change_password: undefined },
  ]) {
    assert.equal(isMeterConfigEditor(account), false);
    assert.throws(
      () => assertMeterConfigEditor(account),
      (error) =>
        error instanceof HttpError &&
        error.status === 403 &&
        error.code === 'METER_CONFIG_FORBIDDEN',
    );
  }
});
