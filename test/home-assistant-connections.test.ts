import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { buildApp, type App } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { RepositoryStore } from '../src/db.ts';
import {
  componentsFromStates,
  entityRepository,
  isComparableVersion,
  updatesToInstall,
} from '../src/home-assistant/domain.ts';
import { silentLogger } from '../src/log.ts';
import { SettingsService } from '../src/settings.ts';
import { FakeSource, RecordingNotifier, release } from './helpers.ts';

const HA_URL = 'http://ha.test:8123';
const TOKEN = 'long-lived-secret-token';

const update = (entityId: string, attributes: Record<string, unknown>, state = 'off') => ({
  entity_id: entityId,
  state,
  attributes,
});

describe('Home Assistant connections: domain', () => {
  it('reads the repository from the release URL', () => {
    assert.equal(
      entityRepository('update.card', 'https://github.com/Owner/Some-Card/releases/tag/v7.0.1'),
      'owner/some-card',
    );
    assert.equal(entityRepository('update.plain', 'https://github.com/owner/integration'), 'owner/integration');
    assert.equal(
      entityRepository('update.forge', 'https://codeberg.org/owner/repo/releases/tag/v1.0'),
      'codeberg.org/owner/repo',
    );
    assert.equal(
      entityRepository('update.lab', 'https://gitlab.com/group/project/-/releases/v2.0'),
      'gitlab.com/group/project',
    );
    assert.equal(entityRepository('update.bare', 'https://codeberg.org/owner/repo'), null);
    // Home Assistant Core links its release notes; the repository is known.
    assert.equal(
      entityRepository('update.home_assistant_core_update', 'https://www.home-assistant.io/latest-release-notes/'),
      'home-assistant/core',
    );
    // No repository: a release notes page, a page of GitHub itself, another scheme, nothing.
    assert.equal(entityRepository('update.device', 'https://www.example.com/firmware/1.2'), null);
    assert.equal(entityRepository('update.page', 'https://github.com/owner'), null);
    assert.equal(
      entityRepository('update.blueprint', 'https://github.com/owner/repo/blob/main/blueprints/automation/some.yaml'),
      null,
    );
    assert.equal(entityRepository('update.gist', 'https://gist.github.com/owner/0123456789abcdef'), null);
    assert.equal(entityRepository('update.http', 'http://github.com/owner/repo'), null);
    assert.equal(entityRepository('update.none', null), null);
  });

  it('installs updates in a safe order: Core last, never the operating system', () => {
    const c = (id: number, entityId: string, hasUpdate = true) => ({ id, entityId, hasUpdate });
    const components = [
      c(1, 'update.home_assistant_core_update'),
      c(2, 'update.home_assistant_operating_system_update'),
      c(3, 'update.card_update'),
      c(4, 'update.current_update', false),
      c(5, 'update.addon_update'),
    ];
    const on = { installEnabled: true };
    assert.deepEqual(
      updatesToInstall(components, on).map((x) => x.id),
      [3, 5, 1],
    );
    assert.deepEqual(
      updatesToInstall(components, on, [1, 2, 5]).map((x) => x.id),
      [5, 1],
    );
    assert.deepEqual(updatesToInstall(components, { installEnabled: false }), []);
  });

  it('keeps the update entities that name a repository, pending or not', () => {
    const components = componentsFromStates([
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
        supported_features: 1 | 4 | 16,
      }),
      update(
        'update.addon_update',
        {
          friendly_name: 'Some add-on Update',
          installed_version: '2.14.2',
          latest_version: '2.14.3',
          release_url: 'https://github.com/owner/addon/releases/tag/2.14.3',
        },
        'on',
      ),
      update('update.home_assistant_core_update', {
        title: 'Home Assistant Core',
        installed_version: '2026.11.3',
        latest_version: '2026.11.3',
      }),
      // Left out: device firmware without a link, a server running elsewhere that Home Assistant only announces,
      // an entity of another domain, a broken entry.
      update('update.plug_firmware', {
        title: 'Plug firmware',
        installed_version: '1.0',
        latest_version: '1.1',
        release_url: null,
      }),
      update('update.server_version', {
        title: 'Server',
        installed_version: '2.0',
        latest_version: '2.1',
        release_url: 'https://github.com/owner/server/releases/tag/v2.1',
        supported_features: 16,
      }),
      { entity_id: 'sensor.temperature', state: '21', attributes: { release_url: 'https://github.com/owner/repo' } },
      null,
    ]);
    assert.deepEqual(
      components.map((c) => [c.entityId, c.name, c.installedVersion, c.latestVersion, c.repository]),
      [
        ['update.button_card_update', 'Button Card', 'v7.0.1', 'v7.0.1', 'custom-cards/button-card'],
        ['update.home_assistant_core_update', 'Home Assistant Core', '2026.11.3', '2026.11.3', 'home-assistant/core'],
        ['update.addon_update', 'Some add-on Update', '2.14.2', '2.14.3', 'owner/addon'],
      ],
    );
    assert.throws(() => componentsFromStates({ message: 'nope' }), /list of states/);
  });

  it('tells versions from commit hashes', () => {
    for (const version of ['v7.0.1', '2026.11.19', '18.4', '2.14.3-1', '1234567']) {
      assert.equal(isComparableVersion(version), true, version);
    }
    for (const version of ['a358575', '8d606bf960f065d20c1a7dd12cad90b805d99a55', 'main', null]) {
      assert.equal(isComparableVersion(version), false, String(version));
    }
  });
});

describe('Home Assistant connections: API', () => {
  let app: App;
  let store: RepositoryStore;
  let source: FakeSource;
  let baseUrl: URL;
  /** What the fake Home Assistant answers `GET /api/states` with. */
  let states: unknown[];
  let failure: Response | null;
  /** `state` of `GET /api/config`: `RUNNING`, or e.g. `NOT_RUNNING` while Home Assistant starts. */
  let haState: string;
  let requests: { url: string; authorization: string | null }[];
  /** Bodies of the `update.install` calls the fake Home Assistant got. */
  let installs: { entity_id: string; backup?: boolean }[];
  let installFailure: Response | null;
  /** How many reads of a single state fail first (Home Assistant restarting). */
  let unreachable: number;
  /** Restart calls the fake Home Assistant got, and how many reads of all states fail after one. */
  let restarts: number;
  let statesDown: number;
  /** Entities Home Assistant was asked to update, and the version it then finds. */
  let refreshed: string[];
  let newerInHomeAssistant: string | null;
  /** Entities that belong to HACS (entity id → HACS repository id), and the repositories HACS was asked to refresh. */
  let hacsEntities: Map<string, string>;
  let hacsRefreshed: string[];
  let hacsRefused: boolean;
  let hacsCommands: string[];

  /** The WebSocket API of the fake Home Assistant: authentication, the entity registry and HACS. */
  const fakeSocket = (url: string) => {
    socketUrls.push(url);
    const socket = {
      onopen: null as ((e: unknown) => void) | null,
      onmessage: null as ((e: { data: unknown }) => void) | null,
      onerror: null as ((e: unknown) => void) | null,
      onclose: null as ((e: unknown) => void) | null,
      reply(message: object) {
        setTimeout(() => socket.onmessage?.({ data: JSON.stringify(message) }));
      },
      send(data: string) {
        const m = JSON.parse(data) as {
          id?: number;
          type: string;
          access_token?: string;
          entity_id?: string;
          repository?: string;
        };
        if (m.type === 'auth') return socket.reply({ type: m.access_token === TOKEN ? 'auth_ok' : 'auth_invalid' });
        if (m.type === 'config/entity_registry/list') {
          // Each add-on also has a "latest version" sensor with the same unique id (domains differ), listed after it.
          const entries = addons.flatMap((a) => [
            { entity_id: a.entityId, platform: 'hassio', unique_id: `${a.slug}_version_latest` },
            {
              entity_id: a.entityId.replace(/^update\./, 'sensor.').replace(/_update$/, '_latest_version'),
              platform: 'hassio',
              unique_id: `${a.slug}_version_latest`,
            },
          ]);
          return socket.reply({ id: m.id, type: 'result', success: true, result: entries });
        }
        if (m.type === 'supervisor/api') {
          if (!supervisor)
            return socket.reply({
              id: m.id,
              type: 'result',
              success: false,
              error: { code: 'unknown_error', message: 'No Supervisor' },
            });
          if ((m as { endpoint?: string }).endpoint === '/store/repositories') {
            return socket.reply({ id: m.id, type: 'result', success: true, result: stores });
          }
          return socket.reply({
            id: m.id,
            type: 'result',
            success: true,
            result: { addons: addons.map((a) => ({ slug: a.slug, url: a.url, repository: a.slug.split('_')[0] })) },
          });
        }
        if (m.type === 'repairs/list_issues') {
          return socket.reply({ id: m.id, type: 'result', success: true, result: { issues: repairIssues } });
        }
        if (m.type === 'config/entity_registry/get') {
          const repository = hacsEntities.get(m.entity_id ?? '');
          const platform = repository ? (m.entity_id === 'update.hacs_style_update' ? 'hacs' : 'marketplace') : 'demo';
          return socket.reply({
            id: m.id,
            type: 'result',
            success: true,
            result: { platform, unique_id: repository ?? m.entity_id },
          });
        }
        if (m.type === 'marketplace/repository/refresh' || m.type === 'hacs/repository/refresh') {
          hacsCommands.push(m.type);
          if (hacsRefused)
            return socket.reply({
              id: m.id,
              type: 'result',
              success: false,
              error: { code: 'unauthorized', message: 'Unauthorized' },
            });
          hacsRefreshed.push(m.repository ?? '');
          const entityId = [...hacsEntities].find(([, repo]) => repo === m.repository)?.[0];
          const entity = (states as { entity_id: string; state: string; attributes: Record<string, unknown> }[]).find(
            (e) => e.entity_id === entityId,
          );
          if (entity && newerInHomeAssistant) {
            entity.state = 'on';
            entity.attributes['latest_version'] = newerInHomeAssistant;
          }
          return socket.reply({ id: m.id, type: 'result', success: true, result: {} });
        }
      },
      close() {},
    };
    socket.reply({ type: 'auth_required' });
    return socket;
  };
  let socketUrls: string[];
  /** Add-ons the fake Supervisor knows (none by default), and whether there is a Supervisor at all. */
  let addons: { slug: string; entityId: string; url: string | null }[];
  /** Add-on stores of the Supervisor (`slug` = the part of an add-on's slug before `_`). */
  let stores: { slug: string; source: string; url: string | null }[];
  /** Repair issues of the fake Home Assistant. */
  let repairIssues: Record<string, unknown>[];
  let supervisor: boolean;

  const requestedUrls = () => requests.map((r) => r.url);

  const fakeHomeAssistant = async (input: string, init?: RequestInit): Promise<Response> => {
    const authorization = new Headers(init?.headers).get('authorization');
    requests.push({ url: input, authorization });
    if (authorization !== `Bearer ${TOKEN}`) {
      return new Response('401: Unauthorized', { status: 401 });
    }
    const path = new URL(input).pathname;
    const entities = states as { entity_id: string; state: string; attributes: Record<string, unknown> }[];
    if (path === '/api/services/update/install') {
      const body = JSON.parse(String(init?.body)) as { entity_id: string; backup?: boolean };
      installs.push(body);
      if (installFailure) return installFailure;
      const entity = entities.find((e) => e.entity_id === body.entity_id);
      if (entity) {
        entity.state = 'off';
        entity.attributes['installed_version'] = entity.attributes['latest_version'];
      }
      return Response.json([]);
    }
    if (path === '/api/services/homeassistant/update_entity') {
      const body = JSON.parse(String(init?.body)) as { entity_id: string };
      refreshed.push(body.entity_id);
      if (installFailure) return installFailure;
      const entity = entities.find((e) => e.entity_id === body.entity_id);
      if (entity && newerInHomeAssistant) {
        entity.state = 'on';
        entity.attributes['latest_version'] = newerInHomeAssistant;
      }
      return Response.json([]);
    }
    if (path === '/api/services/homeassistant/restart') {
      restarts++;
      if (installFailure) return installFailure;
      statesDown = 2;
      return Response.json([]);
    }
    if (path === '/api/config') {
      if (statesDown > 0) {
        statesDown--;
        throw new TypeError('fetch failed');
      }
      return failure ?? Response.json({ state: haState });
    }
    if (path === '/api/states' && statesDown > 0) {
      statesDown--;
      throw new TypeError('fetch failed');
    }
    if (path.startsWith('/api/states/')) {
      if (unreachable > 0) {
        unreachable--;
        throw new TypeError('fetch failed');
      }
      const entity = entities.find((e) => e.entity_id === decodeURIComponent(path.slice('/api/states/'.length)));
      return entity ? Response.json(entity) : new Response('Entity not found', { status: 404 });
    }
    return failure ?? Response.json(states);
  };

  const request = async (method: string, url: string, payload?: unknown) => {
    const response = await fetch(new URL(url, baseUrl), {
      method,
      ...(payload === undefined
        ? {}
        : { body: JSON.stringify(payload), headers: { 'content-type': 'application/json' } }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, text };
  };

  const addConnection = async (payload: Record<string, unknown> = {}) => {
    const response = await request('POST', '/api/home-assistant/connections', {
      name: 'Home',
      url: `${HA_URL}/`,
      token: TOKEN,
      ...payload,
    });
    await app.homeAssistant.idle();
    return response;
  };

  beforeEach(async () => {
    requests = [];
    failure = null;
    haState = 'RUNNING';
    installs = [];
    installFailure = null;
    unreachable = 0;
    restarts = 0;
    statesDown = 0;
    refreshed = [];
    newerInHomeAssistant = null;
    hacsEntities = new Map();
    hacsRefreshed = [];
    hacsRefused = false;
    hacsCommands = [];
    socketUrls = [];
    addons = [];
    stores = [];
    repairIssues = [];
    supervisor = true;
    states = [
      update(
        'update.button_card_update',
        {
          title: 'Button Card',
          installed_version: 'v7.0.0',
          latest_version: 'v7.0.1',
          release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
        },
        'on',
      ),
      update('update.some_integration_update', {
        title: 'Some integration',
        installed_version: 'a358575',
        latest_version: 'a358575',
        release_url: 'https://github.com/owner/some-integration',
      }),
      update('update.home_assistant_core_update', {
        title: 'Home Assistant Core',
        installed_version: '2026.11.3',
        latest_version: '2026.11.3',
      }),
      update('update.plug_firmware', { title: 'Plug firmware', installed_version: '1.0', latest_version: '1.1' }),
    ];
    store = new RepositoryStore(':memory:');
    source = new FakeSource();
    source.existing
      .add('custom-cards/button-card')
      .add('owner/some-integration')
      .add('other/repo')
      .add('owner/old-card');
    source.releases = [release('v7.0.1', 2), release('v7.0.0', 1)];
    app = await buildApp({
      store,
      settings: new SettingsService(store, loadConfig({})),
      source,
      notifiers: [new RecordingNotifier()],
      log: silentLogger,
      auth: { requireAuth: false },
      homeAssistantFetch: fakeHomeAssistant,
      homeAssistantSocket: fakeSocket,
      homeAssistantPollMs: 1,
    });
    baseUrl = app.listen({ port: 0, hostname: '127.0.0.1' }).url;
  });

  afterEach(() => app.close());

  it('adds a connection, reads its components and never returns the token', async () => {
    const added = await addConnection();
    assert.equal(added.status, 201);
    assert.equal(added.body.url, HA_URL);
    assert.equal(added.body.token, undefined);
    assert.ok(!added.text.includes(TOKEN));

    const overview = await request('GET', '/api/home-assistant');
    assert.ok(!overview.text.includes(TOKEN));
    const [connection] = overview.body.connections;
    assert.equal(connection.name, 'Home');
    assert.equal(connection.lastError, null);
    assert.ok(connection.lastCheckedAt);
    assert.match(connection.tokenMasked, /oken$/);
    assert.deepEqual(
      overview.body.components.map((c: Record<string, unknown>) => [
        c['name'],
        c['repositoryName'],
        c['installedVersion'],
        c['versionComparable'],
        c['homeAssistantUpdate'],
      ]),
      [
        ['Button Card', 'custom-cards/button-card', 'v7.0.0', true, true],
        ['Home Assistant Core', 'home-assistant/core', '2026.11.3', true, false],
        ['Some integration', 'owner/some-integration', 'a358575', false, false],
      ],
    );
    assert.deepEqual(requestedUrls(), [`${HA_URL}/api/config`, `${HA_URL}/api/states`]);
    // Encrypted at rest.
    const row = store.database.query<{ token: string }, []>('SELECT token FROM home_assistant_connections').get()!;
    assert.ok(!row.token.includes(TOKEN));
  });

  it('validates a new connection', async () => {
    assert.equal((await addConnection({ name: ' ' })).status, 400);
    assert.equal((await addConnection({ url: 'ha.test:8123' })).status, 400);
    assert.equal((await addConnection({ url: 'http://user:pw@ha.test:8123' })).status, 400);
    assert.equal((await addConnection({ token: ' ' })).status, 400);
    assert.deepEqual((await request('GET', '/api/home-assistant/connections')).body, []);
  });

  it('keeps the ids of components and drops those Home Assistant no longer has', async () => {
    const { body: connection } = await addConnection();
    const before = (await request('GET', '/api/home-assistant')).body.components;
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
      }),
    ];
    assert.equal((await request('POST', `/api/home-assistant/connections/${connection.id}/check`)).status, 202);
    await app.homeAssistant.idle();
    const after = (await request('GET', '/api/home-assistant')).body.components;
    assert.equal(after.length, 1);
    assert.equal(after[0].id, before.find((c: { name: string }) => c.name === 'Button Card').id);
    assert.equal(after[0].installedVersion, 'v7.0.1');
    assert.equal(after[0].homeAssistantUpdate, false);
  });

  it('takes "update available" from Home Assistant, not from comparing versions', async () => {
    states = [
      // A pre-release newer than the latest version, and a skipped version: Home Assistant reports no update.
      update('update.beta_update', {
        title: 'Beta',
        installed_version: 'v3.0.0-beta.2',
        latest_version: 'v2.3.1',
        release_url: 'https://github.com/owner/beta/releases/tag/v2.3.1',
      }),
      update('update.skipped_update', {
        title: 'Skipped',
        installed_version: '3.6.0',
        latest_version: '3.6.1',
        skipped_version: '3.6.1',
        release_url: 'https://github.com/owner/skipped/releases/tag/3.6.1',
      }),
      update(
        'update.pending_update',
        {
          title: 'Pending',
          installed_version: '1.0',
          latest_version: '1.1',
          release_url: 'https://github.com/owner/pending/releases/tag/1.1',
        },
        'on',
      ),
    ];
    await addConnection();
    const components = (await request('GET', '/api/home-assistant')).body.components;
    assert.deepEqual(
      components.map((c: Record<string, unknown>) => [c['name'], c['homeAssistantUpdate']]),
      [
        ['Beta', false],
        ['Pending', true],
        ['Skipped', false],
      ],
    );
  });

  it('keeps the components and reports the error when Home Assistant cannot be read', async () => {
    const { body: connection } = await addConnection();
    failure = new Response('Bad Gateway', { status: 502 });
    await request('POST', `/api/home-assistant/connections/${connection.id}/check`);
    await app.homeAssistant.idle();
    const overview = (await request('GET', '/api/home-assistant')).body;
    assert.match(overview.connections[0].lastError, /answered 502/);
    assert.equal(overview.components.length, 3);
  });

  it('keeps the components while Home Assistant is still starting', async () => {
    const { body: connection } = await addConnection();
    // Starting: the API answers, but the integrations and their update entities are not loaded yet.
    haState = 'NOT_RUNNING';
    states = [];
    await request('POST', `/api/home-assistant/connections/${connection.id}/check`);
    await app.homeAssistant.idle();
    const overview = (await request('GET', '/api/home-assistant')).body;
    assert.equal(overview.components.length, 3);
    assert.match(overview.connections[0].lastError, /still starting/);
  });

  it('tests a connection without saving it', async () => {
    const ok = await request('POST', '/api/home-assistant/connections/test', { url: HA_URL, token: TOKEN });
    assert.deepEqual(ok.body, { components: 3 });
    const rejected = await request('POST', '/api/home-assistant/connections/test', { url: HA_URL, token: 'wrong' });
    assert.equal(rejected.status, 502);
    assert.match(rejected.body.detail, /rejected the access token/);
    assert.equal((await request('POST', '/api/home-assistant/connections/test', { url: HA_URL })).status, 400);
    assert.deepEqual((await request('GET', '/api/home-assistant')).body.connections, []);

    // The saved token is used for the saved address only.
    const { body: connection } = await addConnection();
    assert.equal(
      (await request('POST', '/api/home-assistant/connections/test', { url: HA_URL, id: connection.id })).status,
      200,
    );
    requests = [];
    assert.equal(
      (
        await request('POST', '/api/home-assistant/connections/test', {
          url: 'http://other.test:8123',
          id: connection.id,
        })
      ).status,
      400,
    );
    assert.deepEqual(requestedUrls(), []);
  });

  it('edits a connection: keeps the token, asks for it again for another address', async () => {
    const { body: connection } = await addConnection();
    const path = `/api/home-assistant/connections/${connection.id}`;
    const renamed = await request('PUT', path, { name: 'Flat', url: HA_URL, isEnabled: false });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.name, 'Flat');
    assert.equal(renamed.body.isEnabled, false);
    assert.equal((await request('GET', '/api/home-assistant')).body.components.length, 3);

    requests = [];
    assert.equal((await request('PUT', path, { name: 'Flat', url: 'http://other.test:8123' })).status, 400);
    assert.deepEqual(requestedUrls(), []);

    const moved = await request('PUT', path, {
      name: 'Flat',
      url: 'http://other.test:8123',
      token: TOKEN,
      isEnabled: true,
    });
    assert.equal(moved.status, 200);
    await app.homeAssistant.idle();
    assert.deepEqual(requestedUrls(), ['http://other.test:8123/api/config', 'http://other.test:8123/api/states']);

    assert.equal((await request('PUT', '/api/home-assistant/connections/999', { name: 'x', url: HA_URL })).status, 404);
  });

  it('removes a connection with its components', async () => {
    const { body: connection } = await addConnection();
    assert.equal((await request('DELETE', `/api/home-assistant/connections/${connection.id}`)).status, 204);
    assert.deepEqual((await request('GET', '/api/home-assistant')).body.components, []);
    assert.equal((await request('DELETE', `/api/home-assistant/connections/${connection.id}`)).status, 404);
  });

  it('reads the enabled connections on the scheduled run', async () => {
    await addConnection();
    const { body: disabled } = await addConnection({ name: 'Disabled', url: 'http://second.test:8123' });
    await request('PUT', `/api/home-assistant/connections/${disabled.id}`, {
      name: 'Disabled',
      url: 'http://second.test:8123',
      isEnabled: false,
    });
    requests = [];
    assert.equal((await request('POST', '/api/home-assistant/check')).status, 202);
    while (app.homeAssistantJob.status.isRunning) await Bun.sleep(5);
    await app.homeAssistant.idle();
    assert.deepEqual(requestedUrls(), [`${HA_URL}/api/config`, `${HA_URL}/api/states`]);
  });

  it('saves the check schedule', async () => {
    const response = await request('PUT', '/api/settings', { homeAssistantCheckCron: '15 3 * * *' });
    assert.equal(response.status, 200);
    assert.equal(response.body.homeAssistant.checkCron, '15 3 * * *');
    assert.equal((await request('PUT', '/api/settings', { homeAssistantCheckCron: 'nope' })).status, 400);
  });

  it('lists connections as omitted secrets in a backup', async () => {
    await addConnection();
    const backup = await request('GET', '/api/backup/export');
    assert.ok(backup.body.secretsOmitted.includes('Home Assistant connection "Home"'));
    assert.ok(!backup.text.includes(TOKEN));
  });
  // --- Linking to watched repositories ---

  const watch = async (repository: string) => (await request('POST', '/api/repositories', { repository })).body;
  const repository = async (id: number) =>
    (await request('GET', '/api/repositories')).body.find((r: { id: number }) => r.id === id);
  const component = async (name: string) =>
    (await request('GET', '/api/home-assistant')).body.components.find((c: { name: string }) => c.name === name);
  const recheck = async () => {
    const [connection] = (await request('GET', '/api/home-assistant/connections')).body;
    await request('POST', `/api/home-assistant/connections/${connection.id}/check`);
    await app.homeAssistant.idle();
  };

  it('offers a component of a repository that is not watched as a suggestion', async () => {
    await addConnection();
    const card = await component('Button Card');
    assert.equal(card.repository, null);
    assert.equal(card.suggestedRepository, 'custom-cards/button-card');
    assert.equal(card.updateAvailable, null);
    // Nothing is added to the watch list on its own.
    assert.deepEqual((await request('GET', '/api/repositories')).body, []);
  });

  it('links a component to the watched repository it names and gives the repository its installed version', async () => {
    const repo = await watch('custom-cards/button-card');
    await addConnection();
    const card = await component('Button Card');
    assert.equal(card.repository.id, repo.id);
    assert.equal(card.repository.latestVersion, 'v7.0.1');
    assert.equal(card.suggestedRepository, null);
    assert.equal(card.updateAvailable, true);

    const dto = await repository(repo.id);
    assert.equal(dto.installedVersion, 'v7.0.0');
    assert.equal(dto.installedVersionSource, 'machine');
    assert.deepEqual(dto.installedVersionApp, {
      kind: 'home-assistant',
      id: card.id,
      name: 'Button Card',
      machine: 'Home',
    });

    // The next check carries the new version over (trigger), also when saved through another code path.
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
      }),
    ];
    await recheck();
    assert.equal((await repository(repo.id)).installedVersion, 'v7.0.1');
    assert.equal((await component('Button Card')).updateAvailable, false);
  });

  it('gives a repository added later the version Home Assistant already reported', async () => {
    await addConnection();
    const repo = await watch('custom-cards/button-card');
    assert.equal(repo.installedVersion, 'v7.0.0');
    assert.equal(repo.installedVersionApp.kind, 'home-assistant');
    assert.equal((await component('Button Card')).suggestedRepository, null);
  });

  it('does not take a commit hash as the installed version', async () => {
    const repo = await watch('owner/some-integration');
    await addConnection();
    const dto = await repository(repo.id);
    assert.equal(dto.installedVersion, null);
    assert.equal(dto.installedVersionApp, null);
    const integration = await component('Some integration');
    assert.equal(integration.repository.id, repo.id);
    assert.equal(integration.updateAvailable, null);
  });

  it('keeps a version URL or another source of a repository', async () => {
    const repo = await watch('custom-cards/button-card');
    await request('PUT', `/api/repositories/${repo.id}`, {
      includePrereleases: false,
      isEnabled: true,
      installedVersionUrl: 'https://app.test/version',
    });
    await addConnection();
    const dto = await repository(repo.id);
    assert.equal(dto.installedVersionApp, null);
    assert.equal(dto.installedVersionUrl, 'https://app.test/version');
  });

  it('falls back to the last version when the component or its connection is gone', async () => {
    const repo = await watch('custom-cards/button-card');
    const { body: connection } = await addConnection();
    states = [];
    await recheck();
    let dto = await repository(repo.id);
    assert.equal(dto.installedVersion, 'v7.0.0');
    assert.equal(dto.installedVersionApp, null);
    assert.match(dto.installedVersionError, /removed from Home Assistant/);

    // Back again: read from Home Assistant once more; removing the connection drops the source with its components.
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
      }),
    ];
    await recheck();
    assert.equal((await repository(repo.id)).installedVersionApp.kind, 'home-assistant');
    await request('DELETE', `/api/home-assistant/connections/${connection.id}`);
    dto = await repository(repo.id);
    assert.equal(dto.installedVersion, 'v7.0.1');
    assert.equal(dto.installedVersionApp, null);
  });

  it('drops the source when the entity names another repository', async () => {
    const repo = await watch('custom-cards/button-card');
    await addConnection();
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v8.0.0',
        latest_version: 'v8.0.0',
        release_url: 'https://github.com/other/repo/releases/tag/v8.0.0',
      }),
    ];
    await recheck();
    const dto = await repository(repo.id);
    assert.equal(dto.installedVersion, 'v7.0.0');
    assert.equal(dto.installedVersionApp, null);
    assert.match(dto.installedVersionError, /no longer names this repository/);
  });

  it('lists components as installed-version sources and links one to another repository by hand', async () => {
    const repo = await watch('custom-cards/button-card');
    const other = await watch('other/repo');
    await addConnection();
    const card = await component('Button Card');
    const groups = (await request('GET', '/api/machine-apps')).body;
    const group = groups.find((g: { machine: { kind: string } }) => g.machine.kind === 'home-assistant');
    assert.equal(group.machine.name, 'Home');
    assert.deepEqual(
      group.apps.map((a: Record<string, unknown>) => [a['kind'], a['name'], a['repository']]),
      [
        ['home-assistant', 'Button Card', 'custom-cards/button-card'],
        ['home-assistant', 'Home Assistant Core', null],
        ['home-assistant', 'Some integration', null],
      ],
    );
    // Chosen for another repository: linked to that one instead, the first keeps its last version.
    const moved = await request('PUT', `/api/repositories/${other.id}`, {
      includePrereleases: false,
      isEnabled: true,
      installedVersionApp: { kind: 'home-assistant', id: card.id },
    });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.installedVersionApp.kind, 'home-assistant');
    assert.equal((await component('Button Card')).repository.id, other.id);
    assert.equal((await repository(repo.id)).installedVersionApp, null);

    // Chosen again for the repository it names: back to that one, and no longer a choice.
    const back = await request('PUT', `/api/repositories/${repo.id}`, {
      includePrereleases: false,
      isEnabled: true,
      installedVersionApp: { kind: 'home-assistant', id: card.id },
    });
    assert.equal(back.status, 200);
    const card2 = await component('Button Card');
    assert.equal(card2.repository.id, repo.id);
    assert.equal(card2.repositoryChosen, false);
  });

  it('counts components and updates in the status summary', async () => {
    await watch('custom-cards/button-card');
    await addConnection();
    const status = (await request('GET', '/api/status')).body;
    // Button Card: newer release of the watched repository and a newer version in Home Assistant – counted once.
    assert.deepEqual(status.homeAssistant, { total: 3, updatesAvailable: 1 });
  });

  // --- Installing ---

  const install = async (name: string, payload: Record<string, unknown> = {}) => {
    const response = await request(
      'POST',
      `/api/home-assistant/components/${(await component(name)).id}/install`,
      payload,
    );
    await app.homeAssistant.idle();
    return response;
  };

  it('only installs with installing switched on for the connection', async () => {
    const { body: connection } = await addConnection();
    assert.equal(connection.installEnabled, false);
    assert.match((await component('Button Card')).installBlocker, /switched off for this connection/);
    const refused = await install('Button Card');
    assert.equal(refused.status, 409);
    assert.deepEqual(installs, []);
  });

  it('installs the update Home Assistant offers and carries the new version over', async () => {
    const repo = await watch('custom-cards/button-card');
    await addConnection({ installEnabled: true });
    const card = await component('Button Card');
    assert.equal(card.installBlocker, null);
    // Nothing to install, or only announced: refused.
    assert.equal((await component('Home Assistant Core')).installBlocker, null);
    assert.equal((await install('Home Assistant Core')).status, 409);

    const started = await install('Button Card', { backup: true });
    assert.equal(started.status, 202);
    assert.equal(started.body.isInstalling, true);
    // The entity does not offer a backup, so none is asked for.
    assert.deepEqual(installs, [{ entity_id: 'update.button_card_update' }]);
    const after = await component('Button Card');
    assert.equal(after.installedVersion, 'v7.0.1');
    assert.equal(after.homeAssistantUpdate, false);
    assert.equal(after.isInstalling, false);
    assert.equal(after.installError, null);
    assert.equal((await repository(repo.id)).installedVersion, 'v7.0.1');
  });

  it('asks for a backup when the entity supports one', async () => {
    states = [
      update(
        'update.addon_update',
        {
          title: 'Add-on',
          installed_version: '1.0',
          latest_version: '1.1',
          release_url: 'https://github.com/owner/addon/releases/tag/1.1',
          supported_features: 1 | 8,
        },
        'on',
      ),
    ];
    await addConnection({ installEnabled: true });
    assert.equal((await component('Add-on')).supportsBackup, true);
    assert.equal((await install('Add-on', { backup: true })).status, 202);
    assert.deepEqual(installs, [{ entity_id: 'update.addon_update', backup: true }]);
  });

  // --- Installing several at once ---

  const updateAll = async (payload: Record<string, unknown> = {}) => {
    const [connection] = (await request('GET', '/api/home-assistant/connections')).body;
    const response = await request('POST', `/api/home-assistant/connections/${connection.id}/update`, payload);
    await app.homeAssistant.idle();
    return response;
  };
  /** Pending updates: Button Card, an add-on with backups, Core and the operating system. */
  const severalUpdates = () => {
    const core = (states as { entity_id: string; state: string; attributes: Record<string, unknown> }[])[2]!;
    core.state = 'on';
    core.attributes['latest_version'] = '2026.11.4';
    states.push(
      update(
        'update.addon_update',
        {
          title: 'Add-on',
          installed_version: '1.0',
          latest_version: '1.1',
          release_url: 'https://github.com/owner/addon/releases/tag/1.1',
          supported_features: 1 | 8,
        },
        'on',
      ),
      update(
        'update.home_assistant_operating_system_update',
        {
          title: 'Home Assistant Operating System',
          installed_version: '17.0',
          latest_version: '17.1',
          release_url: 'https://github.com/home-assistant/operating-system/releases/tag/17.1',
        },
        'on',
      ),
    );
  };

  it('installs every update one after another, Core last and never the operating system', async () => {
    severalUpdates();
    await addConnection({ installEnabled: true });
    const started = await updateAll({ backup: true });
    assert.equal(started.status, 202);
    assert.deepEqual(installs, [
      { entity_id: 'update.addon_update', backup: true },
      { entity_id: 'update.button_card_update' },
      { entity_id: 'update.home_assistant_core_update' },
    ]);
    const [connection] = (await request('GET', '/api/home-assistant')).body.connections;
    assert.equal(connection.queuedUpdates, 0);
    assert.equal((await component('Home Assistant Operating System')).homeAssistantUpdate, true);
  });

  it('installs only the chosen updates and stops when an administrator is needed', async () => {
    severalUpdates();
    await addConnection({ installEnabled: true });
    const ids = [(await component('Button Card')).id, (await component('Add-on')).id];
    await updateAll({ ids });
    assert.deepEqual(
      installs.map((i) => i.entity_id),
      ['update.addon_update', 'update.button_card_update'],
    );

    installs = [];
    (states as { entity_id: string; state: string }[]).forEach((e) => {
      if (e.entity_id !== 'update.home_assistant_operating_system_update') e.state = 'on';
    });
    await recheck();
    installFailure = new Response('401: Unauthorized', { status: 401 });
    await updateAll();
    assert.equal(installs.length, 1);
    assert.match((await component('Add-on')).installError, /administrator rights/);
  });

  it('refuses "Update" with installing switched off or nothing to install', async () => {
    await addConnection();
    assert.equal((await updateAll()).status, 409);
    const [connection] = (await request('GET', '/api/home-assistant/connections')).body;
    await request('PUT', `/api/home-assistant/connections/${connection.id}`, {
      name: 'Home',
      url: connection.url,
      installEnabled: true,
    });
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
      }),
    ];
    await recheck();
    const nothing = await updateAll();
    assert.equal(nothing.status, 409);
    assert.match(nothing.body.title, /no update to install/);
    assert.deepEqual(installs, []);
  });

  it('keeps the reason when Home Assistant refuses the installation', async () => {
    await addConnection({ installEnabled: true });
    installFailure = new Response('Update failed', { status: 500 });
    assert.equal((await install('Button Card')).status, 202);
    const card = await component('Button Card');
    assert.match(card.installError, /answered 500/);
    assert.equal(card.installedVersion, 'v7.0.0');
    // The next successful installation clears it.
    installFailure = null;
    await install('Button Card');
    assert.equal((await component('Button Card')).installError, null);
  });

  it('says that installing needs an administrator when Home Assistant refuses it', async () => {
    await addConnection({ installEnabled: true });
    // Reading works for any user; `update.install` is admin-only in Home Assistant.
    installFailure = new Response('401: Unauthorized', { status: 401 });
    assert.equal((await install('Button Card')).status, 202);
    assert.match((await component('Button Card')).installError, /user with administrator rights/);
  });

  it('waits for Home Assistant Core to come back after its update', async () => {
    const core = (states as { entity_id: string; state: string; attributes: Record<string, unknown> }[])[2]!;
    core.state = 'on';
    core.attributes['latest_version'] = '2026.11.4';
    await addConnection({ installEnabled: true });
    unreachable = 3;
    assert.equal((await install('Home Assistant Core')).status, 202);
    const after = await component('Home Assistant Core');
    assert.equal(after.installedVersion, '2026.11.4');
    assert.equal(after.installError, null);
    assert.equal(unreachable, 0);
  });

  it('switches installing on and off in the connection', async () => {
    const { body: connection } = await addConnection();
    const on = await request('PUT', `/api/home-assistant/connections/${connection.id}`, {
      name: 'Home',
      url: HA_URL,
      installEnabled: true,
    });
    assert.equal(on.body.installEnabled, true);
    assert.equal((await component('Button Card')).installBlocker, null);
    // Omitted = kept.
    const kept = await request('PUT', `/api/home-assistant/connections/${connection.id}`, {
      name: 'Home',
      url: HA_URL,
    });
    assert.equal(kept.body.installEnabled, true);
  });

  it('restarts Home Assistant and waits until it answers again', async () => {
    const { body: connection } = await addConnection();
    const path = `/api/home-assistant/connections/${connection.id}/restart`;
    // Only with installing switched on.
    assert.equal((await request('POST', path)).status, 409);
    assert.equal(restarts, 0);

    await request('PUT', `/api/home-assistant/connections/${connection.id}`, {
      name: 'Home',
      url: HA_URL,
      installEnabled: true,
    });
    const started = await request('POST', path);
    assert.equal(started.status, 202);
    assert.equal(started.body.isRestarting, true);
    await app.homeAssistant.idle();
    assert.equal(restarts, 1);
    assert.equal(statesDown, 0);
    const [after] = (await request('GET', '/api/home-assistant/connections')).body;
    assert.equal(after.isRestarting, false);
    assert.equal(after.lastError, null);

    // Answering, but still starting: waits for RUNNING before reading, so nothing is lost.
    haState = 'NOT_RUNNING';
    setTimeout(() => (haState = 'RUNNING'), 30);
    await request('POST', path);
    await app.homeAssistant.idle();
    const overview = (await request('GET', '/api/home-assistant')).body;
    assert.equal(overview.components.length, 3);
    assert.equal(overview.connections[0].lastError, null);

    // A user without administrator rights may not restart.
    installFailure = new Response('401: Unauthorized', { status: 401 });
    await request('POST', path);
    await app.homeAssistant.idle();
    assert.match((await request('GET', '/api/home-assistant/connections')).body[0].lastError, /refused to restart/);
  });

  it('asks Home Assistant to look for a new version of a component', async () => {
    source.releases = [release('v7.2.0', 4), release('v7.0.1', 2)];
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
      }),
    ];
    await watch('custom-cards/button-card');
    await addConnection({ installEnabled: true });
    const before = await component('Button Card');
    // A newer release, but Home Assistant has not seen it yet: nothing to install.
    assert.equal(before.updateAvailable, true);
    assert.equal(before.homeAssistantUpdate, false);
    assert.match(before.installBlocker ?? 'no update', /no update/);

    newerInHomeAssistant = 'v7.2.0';
    const refreshedView = await request('POST', `/api/home-assistant/components/${before.id}/refresh`);
    assert.equal(refreshedView.status, 200);
    assert.deepEqual(refreshed, ['update.button_card_update']);
    assert.equal(refreshedView.body.homeAssistantUpdate, true);
    assert.equal(refreshedView.body.latestVersion, 'v7.2.0');
    assert.equal(refreshedView.body.installBlocker, null);

    installFailure = new Response('Unauthorized', { status: 500 });
    assert.equal((await request('POST', `/api/home-assistant/components/${before.id}/refresh`)).status, 502);
  });

  it('asks Home Assistant about newer releases before "Check now", with installing switched on only', async () => {
    source.releases = [release('v7.2.0', 4), release('v7.0.1', 2)];
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
      }),
      update('update.other_card_update', {
        title: 'Other Card',
        installed_version: 'v1.0.0',
        latest_version: 'v1.0.0',
        release_url: 'https://github.com/owner/old-card/releases/tag/v1.0.0',
      }),
    ];
    hacsEntities.set('update.button_card_update', '146194325');
    await watch('custom-cards/button-card');
    const { body: connection } = await addConnection();
    newerInHomeAssistant = 'v7.2.0';
    await recheck();
    assert.deepEqual(hacsRefreshed, []);
    assert.equal((await component('Button Card')).homeAssistantUpdate, false);

    await request('PUT', `/api/home-assistant/connections/${connection.id}`, {
      name: 'Home',
      url: HA_URL,
      installEnabled: true,
    });
    await app.homeAssistant.idle();
    assert.deepEqual(hacsRefreshed, []); // saving the connection only reads it
    await recheck();
    // Only the component whose watched repository is ahead – the other one is not watched.
    assert.deepEqual(hacsRefreshed, ['146194325']);
    assert.deepEqual(refreshed, []);
    assert.equal((await component('Button Card')).homeAssistantUpdate, true);

    // Now Home Assistant knows it: nothing to ask the next time.
    await recheck();
    assert.deepEqual(hacsRefreshed, ['146194325']);
  });

  it('refreshes a marketplace entry there, as "Update information" does', async () => {
    source.releases = [release('v7.2.0', 4), release('v7.0.1', 2)];
    states = [
      update('update.button_card_update', {
        title: 'Button Card',
        installed_version: 'v7.0.1',
        latest_version: 'v7.0.1',
        release_url: 'https://github.com/custom-cards/button-card/releases/tag/v7.0.1',
      }),
    ];
    hacsEntities.set('update.button_card_update', '146194325');
    await watch('custom-cards/button-card');
    const { body: connection } = await addConnection();
    const card = await component('Button Card');
    const path = `/api/home-assistant/components/${card.id}/refresh`;
    // Only with installing switched on (HACS allows it to administrators only).
    assert.equal((await request('POST', path)).status, 409);
    await request('PUT', `/api/home-assistant/connections/${connection.id}`, {
      name: 'Home',
      url: HA_URL,
      installEnabled: true,
    });

    newerInHomeAssistant = 'v7.2.0';
    const refreshedView = await request('POST', path);
    assert.equal(refreshedView.status, 200);
    assert.deepEqual(hacsRefreshed, ['146194325']);
    assert.deepEqual(hacsCommands, ['marketplace/repository/refresh']);
    assert.deepEqual(refreshed, []); // not through update_entity
    assert.equal(socketUrls[0], 'ws://ha.test:8123/api/websocket');
    assert.equal(refreshedView.body.homeAssistantUpdate, true);
    assert.equal(refreshedView.body.installBlocker, null);

    hacsRefused = true;
    const refused = await request('POST', path);
    assert.equal(refused.status, 502);
    assert.match(refused.body.detail, /administrator rights/);
  });

  it('refreshes an entry of the HACS custom integration through HACS', async () => {
    states = [
      update('update.hacs_style_update', {
        title: 'Old card',
        installed_version: '1.0.0',
        latest_version: '1.0.0',
        release_url: 'https://github.com/owner/old-card/releases/tag/1.0.0',
      }),
    ];
    hacsEntities.set('update.hacs_style_update', '42');
    source.releases = [release('1.1.0', 3)];
    await watch('owner/old-card');
    await addConnection({ installEnabled: true });
    assert.equal(
      (await request('POST', `/api/home-assistant/components/${(await component('Old card')).id}/refresh`)).status,
      200,
    );
    assert.deepEqual(hacsCommands, ['hacs/repository/refresh']);
  });

  it('reads the repository of an add-on from the Supervisor', async () => {
    states = [
      update('update.mosquitto_broker_update', {
        title: 'Mosquitto broker',
        installed_version: '7.1.3',
        latest_version: '7.1.3',
      }),
      update('update.zigbee2mqtt_update', {
        title: 'Zigbee2MQTT',
        installed_version: '2.14.3-1',
        latest_version: '2.14.3-1',
      }),
      update(
        'update.music_assistant_update',
        { title: 'Music Assistant', installed_version: '2.10.13', latest_version: '2.10.14' },
        'on',
      ),
      update('update.esphome_update', {
        title: 'ESPHome Device Builder',
        installed_version: '2026.11.1',
        latest_version: '2026.11.1',
      }),
      update('update.matter_server_update', {
        title: 'Matter Server',
        installed_version: '9.3.0',
        latest_version: '9.3.0',
      }),
    ];
    addons = [
      {
        slug: 'core_mosquitto',
        entityId: 'update.mosquitto_broker_update',
        url: 'https://github.com/home-assistant/app-mosquitto',
      },
      // A folder in a collection repository: no repository of its own.
      {
        slug: '45df7312_zigbee2mqtt',
        entityId: 'update.zigbee2mqtt_update',
        url: 'https://github.com/zigbee2mqtt/hassio-zigbee2mqtt/tree/master/zigbee2mqtt',
      },
      // Websites: the store's repository counts – unless the store points to another project.
      {
        slug: 'd5369777_music_assistant',
        entityId: 'update.music_assistant_update',
        url: 'https://music-assistant.io',
      },
      { slug: '5c53de3b_esphome', entityId: 'update.esphome_update', url: 'https://esphome.io/' },
      // Several addresses: the first that is a repository counts.
      {
        slug: 'core_matter_server',
        entityId: 'update.matter_server_update',
        url: 'https://github.com/home-assistant/addons/tree/master/matter_server https://github.com/home-assistant/app-matter-server',
      },
    ];
    stores = [
      {
        slug: '45df7312',
        source: 'https://github.com/zigbee2mqtt/hassio-zigbee2mqtt',
        url: 'https://github.com/zigbee2mqtt/hassio-zigbee2mqtt',
      },
      {
        slug: 'd5369777',
        source: 'https://github.com/music-assistant/home-assistant-addon',
        url: 'https://github.com/music-assistant/core',
      },
      { slug: '5c53de3b', source: 'https://github.com/esphome/home-assistant-addon', url: 'https://esphome.io' },
    ];
    await addConnection();
    const components = (await request('GET', '/api/home-assistant')).body.components;
    assert.deepEqual(
      components.map((c: Record<string, unknown>) => [c['name'], c['repositoryName'], c['suggestedRepository']]),
      [
        ['ESPHome Device Builder', 'esphome/home-assistant-addon', 'esphome/home-assistant-addon'],
        ['Matter Server', 'home-assistant/app-matter-server', 'home-assistant/app-matter-server'],
        ['Mosquitto broker', 'home-assistant/app-mosquitto', 'home-assistant/app-mosquitto'],
        // Kept without a repository, to be linked by hand.
        ['Music Assistant', '', null],
        ['Zigbee2MQTT', '', null],
      ],
    );

    // Without a Supervisor (or without the right to ask it) the other entities are read as before.
    supervisor = false;
    await recheck();
    assert.deepEqual((await request('GET', '/api/home-assistant')).body.components, []);
    assert.equal((await request('GET', '/api/home-assistant')).body.connections[0].lastError, null);
  });

  it('says what waits for a restart of Home Assistant', async () => {
    repairIssues = [
      {
        domain: 'marketplace',
        issue_id: 'restart_required_1_v2',
        translation_key: 'restart_required',
        ignored: false,
        translation_placeholders: { name: 'Battery Notes' },
      },
      {
        domain: 'hacs',
        issue_id: 'restart_required_2_v1',
        translation_key: 'restart_required',
        ignored: false,
        translation_placeholders: { name: 'Old Card' },
      },
      // Other issues, and an ignored one, do not count.
      { domain: 'waipu', issue_id: 'x', translation_key: 'missing_configured_entity', ignored: false },
      {
        domain: 'marketplace',
        issue_id: 'restart_required_3_v1',
        translation_key: 'restart_required',
        ignored: true,
        translation_placeholders: { name: 'Ignored' },
      },
    ];
    await addConnection();
    let [connection] = (await request('GET', '/api/home-assistant')).body.connections;
    assert.deepEqual(connection.pendingRestarts, ['Battery Notes', 'Old Card']);

    repairIssues = [];
    await recheck();
    [connection] = (await request('GET', '/api/home-assistant')).body.connections;
    assert.deepEqual(connection.pendingRestarts, []);
  });

  it('links an add-on that names no repository by hand and keeps it across checks', async () => {
    states = [
      update(
        'update.music_assistant_update',
        { title: 'Music Assistant', installed_version: '2.10.13', latest_version: '2.10.14' },
        'on',
      ),
    ];
    addons = [
      {
        slug: 'd5369777_music_assistant',
        entityId: 'update.music_assistant_update',
        url: 'https://music-assistant.io',
      },
    ];
    source.existing.add('music-assistant/server');
    const repo = await watch('music-assistant/server');
    await addConnection();
    const addon = await component('Music Assistant');
    const chosen = await request('PUT', `/api/repositories/${repo.id}`, {
      includePrereleases: false,
      isEnabled: true,
      installedVersionApp: { kind: 'home-assistant', id: addon.id },
    });
    assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
    assert.equal(chosen.body.installedVersion, '2.10.13');
    let linked = await component('Music Assistant');
    assert.equal(linked.repository.id, repo.id);
    assert.equal(linked.repositoryChosen, true);

    states = [
      update('update.music_assistant_update', {
        title: 'Music Assistant',
        installed_version: '2.10.14',
        latest_version: '2.10.14',
      }),
    ];
    await recheck();
    linked = await component('Music Assistant');
    assert.equal(linked.repositoryName, 'music-assistant/server');
    assert.equal((await repository(repo.id)).installedVersion, '2.10.14');
  });
});
