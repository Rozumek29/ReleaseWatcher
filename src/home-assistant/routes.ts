import type { CronJob } from '../cron-job.ts';
import { errorMessage } from '../errors.ts';
import { problem, validationProblem } from '../http.ts';
import { normalizeHomeAssistantUrl } from '../proxmox/home-assistant.ts';
import { maskSecret } from '../settings.ts';
import { body, parseId, readBody, z } from '../validation.ts';
import { type HomeAssistantConnection, MAX_NAME_LENGTH, MAX_TOKEN_LENGTH } from './domain.ts';
import { ConnectionBusyError, type HomeAssistantService, InstallBlockedError } from './service.ts';
import type { HomeAssistantStore } from './store.ts';

export interface HomeAssistantRoutesDeps {
  store: HomeAssistantStore;
  service: HomeAssistantService;
  /** Scheduled run (`homeAssistantCheckCron`). */
  job: CronJob;
}

const MAX_URL_LENGTH = 500;

const connectionSchema = body({
  name: z.string().max(MAX_NAME_LENGTH),
  url: z.string().max(MAX_URL_LENGTH),
  /** Omitted or empty when editing = keep the saved token. */
  token: z.string().max(MAX_TOKEN_LENGTH).nullish(),
  isEnabled: z.boolean().optional(),
  /** Allow installing updates from ReleaseWatcher (off by default). */
  installEnabled: z.boolean().optional(),
});

const installSchema = body({
  /** Ask Home Assistant for a backup first (ignored when the entity does not support it). */
  backup: z.boolean().optional(),
});

const updateSchema = body({
  /** Components to install (default: every update that can be installed from here). */
  ids: z.array(z.int().min(1)).max(1000).optional(),
  /** Ask Home Assistant for a backup first where the entity supports it. */
  backup: z.boolean().optional(),
});

const testSchema = body({
  url: z.string().max(MAX_URL_LENGTH),
  token: z.string().max(MAX_TOKEN_LENGTH).nullish(),
  /** Connection whose saved token is used when none is given. */
  id: z.int().min(1).nullish(),
});

/** Validates name and URL of a connection; returns the normalized values or a problem response. */
function readConnection(body: { name: string; url: string }): { name: string; url: string } | Response {
  const name = body.name.trim();
  if (!name) {
    return validationProblem('name', 'Enter a name for the Home Assistant connection.');
  }
  const parsed = normalizeHomeAssistantUrl(body.url);
  if ('error' in parsed) {
    return validationProblem('url', parsed.error);
  }
  return { name, url: parsed.url };
}

const TOKEN_HINT = 'Enter a long-lived access token (Home Assistant: your profile → Security).';

/** HTTP routes of Home Assistant connections and their components (registered by `buildApp`). */
export function homeAssistantRoutes(deps: HomeAssistantRoutesDeps) {
  const { store, service, job } = deps;

  /** A connection as returned by the API: never the token itself. */
  const connectionDto = (c: HomeAssistantConnection) => ({
    id: c.id,
    name: c.name,
    url: c.url,
    tokenMasked: maskSecret(c.token, 4),
    isEnabled: c.isEnabled,
    installEnabled: c.installEnabled,
    lastCheckedAt: c.lastCheckedAt,
    lastError: c.lastError,
    createdAt: c.createdAt,
    isChecking: service.isChecking(c.id),
    isRestarting: service.isRestarting(c.id),
    pendingRestarts: service.pendingRestarts(c.id),
    queuedUpdates: service.queuedUpdates(c.id),
  });

  const overview = () => ({
    connections: store.listConnections().map(connectionDto),
    components: service.describe(store.listComponents()),
    check: job.status,
  });

  const findConnection = (rawId: string) => store.getConnection(parseId(rawId));

  return {
    '/api/home-assistant': {
      GET: () => Response.json(overview()),
    },
    // Reads every enabled connection right away.
    '/api/home-assistant/check': {
      POST: () => {
        if (!job.status.isRunning) {
          void job.runNow();
        }
        return Response.json(overview(), { status: 202 });
      },
    },
    '/api/home-assistant/connections': {
      GET: () => Response.json(store.listConnections().map(connectionDto)),
      POST: async (req: Request) => {
        const body = await readBody(req, connectionSchema);
        const input = readConnection(body);
        if (input instanceof Response) return input;
        const token = body.token?.trim();
        if (!token) return validationProblem('token', TOKEN_HINT);
        const connection = store.addConnection(input.name, input.url, token);
        if (body.installEnabled) {
          connection.installEnabled = true;
          store.saveConnection(connection);
        }
        service.startCheck(connection);
        return Response.json(connectionDto(connection), {
          status: 201,
          headers: { Location: `/api/home-assistant/connections/${connection.id}` },
        });
      },
    },
    '/api/home-assistant/connections/test': {
      POST: async (req: Request) => {
        const body = await readBody(req, testSchema);
        const parsed = normalizeHomeAssistantUrl(body.url);
        if ('error' in parsed) {
          return validationProblem('url', parsed.error);
        }
        const saved = body.id ? store.getConnection(body.id) : null;
        // The saved token is only ever sent to the address it was saved for.
        const token = body.token?.trim() || (saved?.url === parsed.url ? saved.token : null);
        if (!token) return validationProblem('token', TOKEN_HINT);
        try {
          const components = await service.read({ url: parsed.url, token });
          return Response.json({ components: components.length });
        } catch (error) {
          return problem(502, 'Home Assistant could not be read.', { detail: errorMessage(error) });
        }
      },
    },
    '/api/home-assistant/connections/:id': {
      PUT: async (req: Bun.BunRequest<'/api/home-assistant/connections/:id'>) => {
        const connection = findConnection(req.params.id);
        const body = await readBody(req, connectionSchema);
        if (!connection) return problem(404, 'Home Assistant connection not found.');
        const input = readConnection(body);
        if (input instanceof Response) return input;
        const token = body.token?.trim() || null;
        const changedUrl = input.url !== connection.url;
        if (changedUrl && !token) {
          // The saved token is only ever sent to the address it was saved for.
          return validationProblem('token', 'Enter the access token again for the new address.');
        }
        const changed = changedUrl || (token !== null && token !== connection.token);
        Object.assign(connection, {
          ...input,
          token: token ?? connection.token,
          isEnabled: body.isEnabled ?? connection.isEnabled,
          installEnabled: body.installEnabled ?? connection.installEnabled,
        });
        if (changedUrl) {
          // Another instance: what was read before is not there.
          Object.assign(connection, { lastError: null, lastCheckedAt: null });
          store.clearComponents(connection.id);
        }
        store.saveConnection(connection);
        if (changed && connection.isEnabled && !service.isChecking(connection.id)) {
          service.startCheck(connection);
        }
        return Response.json(connectionDto(connection));
      },
      DELETE: (req: Bun.BunRequest<'/api/home-assistant/connections/:id'>) => {
        const connection = findConnection(req.params.id);
        if (!connection) return problem(404, 'Home Assistant connection not found.');
        store.deleteConnection(connection.id);
        return new Response(null, { status: 204 });
      },
    },
    // Installs the update Home Assistant offers for a component (only with installing switched on for its connection).
    '/api/home-assistant/components/:id/install': {
      POST: async (req: Bun.BunRequest<'/api/home-assistant/components/:id/install'>) => {
        const component = store.getComponent(parseId(req.params.id));
        const body = await readBody(req, installSchema);
        const connection = component ? store.getConnection(component.connectionId) : null;
        if (!component || !connection) return problem(404, 'Home Assistant component not found.');
        try {
          service.startInstall(connection, component, body.backup ?? false);
        } catch (error) {
          if (error instanceof InstallBlockedError || error instanceof ConnectionBusyError)
            return problem(409, error.message);
          throw error;
        }
        const [view] = service.describe([component]);
        return Response.json(view, { status: 202 });
      },
    },
    // Asks Home Assistant to look for a new version of the component now, then reads the connection again.
    '/api/home-assistant/components/:id/refresh': {
      POST: async (req: Bun.BunRequest<'/api/home-assistant/components/:id/refresh'>) => {
        const component = store.getComponent(parseId(req.params.id));
        const connection = component ? store.getConnection(component.connectionId) : null;
        if (!component || !connection) return problem(404, 'Home Assistant component not found.');
        try {
          await service.refresh(connection, component);
        } catch (error) {
          if (error instanceof ConnectionBusyError || error instanceof InstallBlockedError)
            return problem(409, error.message);
          return problem(502, 'Home Assistant could not check the component.', { detail: errorMessage(error) });
        }
        const updated = store.getComponent(component.id);
        if (!updated) return problem(404, 'Home Assistant no longer has this component.');
        const [view] = service.describe([updated]);
        return Response.json(view);
      },
    },
    // Installs several updates one after another ("Update"; Core last, never the operating system).
    '/api/home-assistant/connections/:id/update': {
      POST: async (req: Bun.BunRequest<'/api/home-assistant/connections/:id/update'>) => {
        const connection = findConnection(req.params.id);
        const body = await readBody(req, updateSchema);
        if (!connection) return problem(404, 'Home Assistant connection not found.');
        try {
          service.startUpdates(connection, body.ids, body.backup ?? false);
        } catch (error) {
          if (error instanceof InstallBlockedError || error instanceof ConnectionBusyError)
            return problem(409, error.message);
          throw error;
        }
        return Response.json(connectionDto(connection), { status: 202 });
      },
    },
    // Restarts Home Assistant (only with installing switched on for the connection).
    '/api/home-assistant/connections/:id/restart': {
      POST: (req: Bun.BunRequest<'/api/home-assistant/connections/:id/restart'>) => {
        const connection = findConnection(req.params.id);
        if (!connection) return problem(404, 'Home Assistant connection not found.');
        try {
          service.startRestart(connection);
        } catch (error) {
          if (error instanceof InstallBlockedError || error instanceof ConnectionBusyError)
            return problem(409, error.message);
          throw error;
        }
        return Response.json(connectionDto(connection), { status: 202 });
      },
    },
    '/api/home-assistant/connections/:id/check': {
      POST: (req: Bun.BunRequest<'/api/home-assistant/connections/:id/check'>) => {
        const connection = findConnection(req.params.id);
        if (!connection) return problem(404, 'Home Assistant connection not found.');
        try {
          service.startCheck(connection, true);
        } catch (error) {
          if (error instanceof ConnectionBusyError) return problem(409, error.message);
          throw error;
        }
        return Response.json(connectionDto(connection), {
          status: 202,
          headers: { Location: `/api/home-assistant/connections/${connection.id}` },
        });
      },
    },
  };
}
