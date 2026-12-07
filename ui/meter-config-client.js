import { createMeterConfigResolver } from '../meter-config.js';

const factories = ['JRE', 'UNILAND'];
const maxAgeMs = 60000;
const route = (selector, params = {}) =>
  '/api/users?' + new URLSearchParams({ meterConfig: selector, ...params });

export function createMeterConfigClient({ fetch, identity }) {
  let owner = null;
  let epoch = 0;
  let resolver = createMeterConfigResolver();
  let entries = [];
  let pending;
  let lastChecked = 0;
  let ready = false;
  let enabled = false;
  let offline = false;
  let catalogTag;
  let reviewed;
  const cache = new Map();

  function reset() {
    owner = identity()?.id ?? null;
    epoch++;
    resolver = createMeterConfigResolver();
    entries = [];
    pending = undefined;
    lastChecked = 0;
    ready = enabled = offline = false;
    catalogTag = reviewed = undefined;
    cache.clear();
  }

  function scope() {
    if ((identity()?.id ?? null) !== owner) reset();
    return epoch;
  }

  async function request(path, { anonymous = false, body } = {}) {
    const generation = scope();
    const previous = body ? undefined : cache.get(path);
    const headers = {};
    if (!anonymous && owner) headers['X-Meter-User'] = owner;
    if (previous?.tag) headers['If-None-Match'] = previous.tag;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      credentials: anonymous ? 'omit' : 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (generation !== scope()) throw Error('ACCOUNT_CHANGED');
    if (response.status === 304 && previous) return previous.value;
    const value = await response.json();
    if (generation !== scope()) throw Error('ACCOUNT_CHANGED');
    if (!response.ok) throw Error(value.error ?? 'METER_CONFIG_UNAVAILABLE');
    const tag = response.headers.get('ETag');
    if (!body && tag) cache.set(path, { tag, value });
    return value;
  }

  async function pages(factory, index) {
    const result = [];
    let after = -1;
    while (after !== null) {
      const page = await request(route('versions', { factory, after, catalog: index.catalog }));
      if (
        page.catalog !== index.catalog ||
        page.factory !== factory ||
        !Array.isArray(page.versions) ||
        (page.nextAfter !== null && (!Number.isInteger(page.nextAfter) || page.nextAfter <= after))
      )
        throw Error('METER_CONFIG_CHANGED');
      result.push(...page.versions);
      after = page.nextAfter;
    }
    if (result.at(-1)?.version !== index.heads[factory]) throw Error('METER_CONFIG_CHANGED');
    return result;
  }

  async function load(generation) {
    const index = await request(route('versions')).catch((error) => {
      // Account-only deployments return FORBIDDEN for operators at this existing endpoint.
      if (!ready && ['FORBIDDEN', 'NOT_FOUND'].includes(error.message)) return { enabled: false };
      throw error;
    });
    if (Array.isArray(index.users)) index.enabled = false;
    if (typeof index.enabled !== 'boolean') throw Error('METER_CONFIG_UNAVAILABLE');
    let versions = [];
    if (index.enabled) {
      if (
        typeof index.catalog !== 'string' ||
        !factories.every((factory) => Number.isInteger(index.heads?.[factory]))
      )
        throw Error('METER_CONFIG_UNAVAILABLE');
      versions =
        catalogTag === index.catalog
          ? entries
          : (await Promise.all(factories.map((factory) => pages(factory, index)))).flat();
    }
    if (generation !== scope()) throw Error('ACCOUNT_CHANGED');
    // Keep known immutable documents for reading existing drafts if the feature is turned off.
    if (index.enabled || !entries.length) {
      resolver = createMeterConfigResolver(versions);
      entries = versions.filter(({ version }) => version > 0);
    }
    catalogTag = index.catalog;
    lastChecked = Date.now();
    ready = true;
    enabled = index.enabled;
    offline = false;
  }

  function refresh({ force = false } = {}) {
    const generation = scope();
    if (!owner || identity()?.mustChangePassword) return Promise.resolve(false);
    if (!force && ready && Date.now() - lastChecked < maxAgeMs) return Promise.resolve(true);
    if (!pending) {
      pending = load(generation)
        .then(() => true)
        .catch((error) => {
          if (error.message === 'METER_CONFIG_CHANGED' && generation === epoch) {
            cache.clear();
            catalogTag = undefined;
            return load(generation)
              .then(() => true)
              .catch(() => false);
          }
          return false;
        })
        .then((ok) => {
          if (generation === epoch) offline = !ok;
          return ok;
        })
        .finally(() => {
          if (generation === epoch) pending = undefined;
        });
    }
    return pending;
  }

  return {
    reset,
    refresh,
    isReady: () => {
      scope();
      return ready;
    },
    isEnabled: () => {
      scope();
      return enabled;
    },
    needsEditRevalidation() {
      scope();
      return enabled && !offline && Date.now() - lastChecked >= maxAgeMs;
    },
    get(factory, version) {
      scope();
      return resolver.get(factory, version);
    },
    resolve(factory, time) {
      scope();
      return enabled ? resolver.resolve(factory, time) : resolver.get(factory, 0);
    },
    latest(factory) {
      scope();
      const version = enabled
        ? Math.max(
            0,
            ...entries.filter((entry) => entry.factory === factory).map((entry) => entry.version),
          )
        : 0;
      return resolver.get(factory, version);
    },
    async publicConfig(factory, at) {
      const reply = await request(route('public', at ? { at } : {}), { anonymous: true });
      return reply.configs?.[factory];
    },
    async getCatalog() {
      if (!(await refresh()) || !enabled) throw Error('METER_CONFIG_UNAVAILABLE');
      return { versions: [...factories.map((factory) => resolver.get(factory, 0)), ...entries] };
    },
    async validate(factory, document, effectiveFrom, { baseVersion, reason }) {
      reviewed = undefined;
      const body = { factory, document, effectiveFrom, baseVersion, reason };
      const result = await request(route('validate'), { body });
      if (result.valid && typeof result.planHash === 'string')
        reviewed = { body: JSON.stringify(body), planHash: result.planHash };
      return result;
    },
    async publish({ factory, candidate: document, effectiveFrom, baseVersion, reason, password }) {
      const body = { factory, document, effectiveFrom, baseVersion, reason };
      const review = reviewed;
      reviewed = undefined;
      if (review?.body !== JSON.stringify(body)) throw Error('PLAN_CHANGED');
      const result = await request(route('publish'), {
        body: { ...body, planHash: review.planHash, confirmed: true, password },
      });
      await refresh({ force: true });
      return result;
    },
  };
}
