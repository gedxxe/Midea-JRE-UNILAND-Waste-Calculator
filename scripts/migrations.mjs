import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { transaction } from '../server/db.js';

export async function migrate(database) {
  const files = (await readdir(new URL('../migrations/', import.meta.url)))
    .filter((file) => /^\d+_[a-z0-9_]+\.sql$/.test(file))
    .sort();
  return transaction(database, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(728401)');
    await client.query('CREATE SCHEMA IF NOT EXISTS meter_app');
    await client.query(
      'CREATE TABLE IF NOT EXISTS meter_app.migrations(name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const applied = [];
    for (const file of files) {
      const sql = await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8');
      const checksum = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');
      const previous = (
        await client.query('SELECT checksum FROM meter_app.migrations WHERE name=$1', [file])
      ).rows[0];
      if (previous) {
        if (previous.checksum !== checksum) throw new Error('Applied migration changed: ' + file);
        continue;
      }
      await client.query(sql);
      await client.query('INSERT INTO meter_app.migrations(name,checksum) VALUES ($1,$2)', [
        file,
        checksum,
      ]);
      applied.push(file);
    }
    return applied;
  });
}

// Migrations grant rights to meter_app_runtime only when the role exists. For a role that is
// created later, this repeats the grant blocks of the applied files. 009 has none.
export async function grantRuntimeRights(client) {
  const { rows } = await client.query('SELECT name FROM meter_app.migrations ORDER BY name');
  for (const { name } of rows) {
    const sql = await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8');
    for (const [block] of sql.matchAll(/^DO \$\$[\s\S]*?^END;?\s*\$\$;/gm))
      if (block.includes('TO meter_app_runtime')) await client.query(block);
    if (name === '009_iot_readings.sql')
      await client.query(
        `GRANT SELECT,INSERT ON meter_app.iot_devices,meter_app.iot_readings TO meter_app_runtime;
         GRANT UPDATE(hits,window_start,last_received_at,token_hash,active)
           ON meter_app.iot_devices TO meter_app_runtime`,
      );
  }
}
