import { mkdir, rm, writeFile } from 'node:fs/promises';
import { secretToken, tokenHash } from '../server/auth.js';
import { createPool } from '../server/db.js';
import { iotIdentifier } from '../iot-contract.js';
const [action, owner, id, plant, meter, profile] = process.argv.slice(2);
if (
  !['create', 'rotate', 'revoke'].includes(action) ||
  !/^\w{8}-[\w-]{27}$/.test(owner || '') ||
  !iotIdentifier(id) ||
  !process.env.DATABASE_MIGRATION_URL
)
  throw Error('Use a maintenance connection and documented device arguments.');
let db, file, refused;
try {
  // Inside the block: the error of an unreadable address contains the password.
  db = createPool(process.env.DATABASE_MIGRATION_URL);
  if (action === 'revoke') {
    const r = await db.query(
      'UPDATE meter_app.iot_devices SET active=false WHERE owner_id=$1 AND device_id=$2 RETURNING device_id',
      [owner, id],
    );
    if (r.rowCount !== 1) throw Error('Device not found');
    console.log('Device credential revoked.');
  } else {
    if (!['JRE', 'UNILAND'].includes(plant) || !iotIdentifier(meter) || !iotIdentifier(profile))
      throw Error('Invalid device binding');
    const directory = '.private/iot';
    const key = secretToken();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = directory + '/' + id + '-' + Date.now() + '.local.txt';
    await writeFile(path, key + '\n', { flag: 'wx', mode: 0o600 });
    file = path;
    const r =
      action === 'create'
        ? await db.query(
            'INSERT INTO meter_app.iot_devices(owner_id,device_id,plant,meter_id,meter_profile,token_hash) SELECT id,$2,$3,$4,$5,$6 FROM meter_app.users WHERE id=$1 AND active RETURNING device_id',
            [owner, id, plant, meter, profile, tokenHash(key)],
          )
        : await db.query(
            'UPDATE meter_app.iot_devices SET token_hash=$6,active=true WHERE owner_id=$1 AND device_id=$2 AND plant=$3 AND meter_id=$4 AND meter_profile=$5 RETURNING device_id',
            [owner, id, plant, meter, profile, tokenHash(key)],
          );
    refused = r.rowCount !== 1;
    if (refused) throw Error('Owner or binding not found');
    console.log('Credential written locally: ' + file + '. Never commit or log its contents.');
  }
} catch (error) {
  // Only a clear refusal proves that the key is unused. After a lost answer it can be valid.
  if (file && (refused || error.severity === 'ERROR')) await rm(file, { force: true });
  console.error(
    'Provisioning failed. Check owner, binding, migration and local credential file; no key was printed.',
  );
  process.exitCode = 1;
} finally {
  await db?.end();
}
