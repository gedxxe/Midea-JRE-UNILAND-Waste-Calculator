import { usersHandler } from '../server/auth-handlers.js';
import { getPool } from '../server/db.js';
import { endpoint, fail } from '../server/http.js';
import {
  METER_CONFIG_BODY_MAX,
  meterConfigAction,
  meterConfigHandler,
} from '../server/meter-config-handlers.js';

export function usersApiHandler(database = getPool, env = process.env, options) {
  const users = usersHandler(database, env);
  const meterConfig = meterConfigHandler(database, env, options);
  return endpoint(async (req, res) => {
    if (new URL(req.url, 'http://localhost').searchParams.has('meterConfig'))
      return meterConfig(req, res);
    if (req.method !== 'POST') return users(req, res);

    // Identify action-based routes while retaining the ordinary users handler's
    // original request bytes, parsing rules, and smaller body limit.
    if (req.body === undefined) {
      if (Number(req.headers['content-length']) > METER_CONFIG_BODY_MAX)
        fail(413, 'BODY_TOO_LARGE');
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > METER_CONFIG_BODY_MAX) fail(413, 'BODY_TOO_LARGE');
        chunks.push(Buffer.from(chunk));
      }
      req.body = Buffer.concat(chunks).toString('utf8');
    }
    let action;
    try {
      action = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body)?.action;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    return (meterConfigAction(action) ? meterConfig : users)(req, res);
  });
}

export default usersApiHandler();
