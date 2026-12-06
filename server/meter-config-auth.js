import { audit, limit } from './auth.js';
import { transaction } from './db.js';
import { fail, HttpError } from './http.js';
import { verifyPassword } from './password.js';

const MAX_FAILURES = 5;

export function isMeterConfigEditor(account) {
  // Account creation and login trim and lowercase usernames. Compare the stored name exactly.
  return (
    account?.username === 'power-engineer' &&
    account.role === 'admin' &&
    account.active === true &&
    account.must_change_password === false
  );
}

export function assertMeterConfigEditor(session) {
  if (!isMeterConfigEditor(session)) fail(403, 'METER_CONFIG_FORBIDDEN');
}

// Pass the address from clientAddress(req, env). The client must be in a transaction.
export async function verifyMeterConfigStepUp(
  client,
  session,
  password,
  { ip = 'unknown', env = process.env } = {},
) {
  assertMeterConfigEditor(session);
  const {
    rows: [current],
  } = await client.query(
    `SELECT username, role, active, must_change_password, auth_version, password_hash
     FROM meter_app.users WHERE id = $1 FOR SHARE`,
    [session.id],
  );
  assertMeterConfigEditor(current);
  if (current.auth_version !== session.auth_version) fail(403, 'METER_CONFIG_FORBIDDEN');

  // Reserve both limits before Argon2. The limiter's row locks serialize concurrent attempts.
  // Undo the reservation on success or lockout so only failed verifications consume the budget.
  await client.query('SAVEPOINT meter_config_step_up');
  let locked = false;
  try {
    await limit(client, 'meter-config:step-up:user:' + session.id, MAX_FAILURES, env);
    await limit(client, 'meter-config:step-up:ip:' + ip, MAX_FAILURES, env);
  } catch (error) {
    if (!(error instanceof HttpError) || error.code !== 'RATE_LIMITED') throw error;
    locked = true;
  }
  const valid =
    !locked &&
    typeof password === 'string' &&
    password.length <= 512 &&
    (await verifyPassword(current.password_hash, password));
  if (locked || valid) await client.query('ROLLBACK TO SAVEPOINT meter_config_step_up');
  await client.query('RELEASE SAVEPOINT meter_config_step_up');
  await audit(
    client,
    session.id,
    valid ? 'meter_config_step_up_ok' : 'meter_config_step_up_failed',
    session.id,
  );
  if (locked) fail(429, 'METER_CONFIG_STEP_UP_LOCKED');
  if (!valid) fail(401, 'METER_CONFIG_STEP_UP_FAILED');
}

// validate() returns { password, change }. mutate(client, change) receives only validated data.
// Use this wrapper for publishing so a rejected password still commits its counter and audit.
export async function withMeterConfigPublish(database, session, requestMeta, { validate, mutate }) {
  const outcome = await transaction(database, async (client) => {
    assertMeterConfigEditor(session);
    const { password, change } = await validate();
    try {
      await verifyMeterConfigStepUp(client, session, password, requestMeta);
    } catch (error) {
      if (error instanceof HttpError && [401, 429].includes(error.status)) return { error };
      throw error;
    }
    // Keep the step-up audit if the publish is rejected, rolling back all mutation writes.
    await client.query('SAVEPOINT meter_config_publish');
    try {
      return { value: await mutate(client, change) };
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT meter_config_publish');
      return { error };
    }
  });
  if ('error' in outcome) throw outcome.error;
  return outcome.value;
}
