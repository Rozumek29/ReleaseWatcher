import type { RepositoryLink } from '../docker/store.ts';
import { fullName, iconUrls, type MachineAppRef, repositoryUrl } from '../domain.ts';
import { errorMessage } from '../errors.ts';
import type { Logger } from '../log.ts';
import { appUpdateAvailable } from '../proxmox/domain.ts';
import { type FetchLike, HomeAssistantApi, HomeAssistantApiError } from '../proxmox/home-assistant-api.ts';
import { addonProjectUrls, pendingRestarts, refreshRepositoryEntity, type SocketFactory } from './websocket.ts';
import {
  componentsFromStates,
  CORE_ENTITY_ID,
  type HomeAssistantComponent,
  type HomeAssistantConnection,
  installBlocker,
  isComparableVersion,
  type ReadComponent,
  updatesToInstall,
} from './domain.ts';
import type { HomeAssistantStore } from './store.ts';

export interface HomeAssistantServiceDeps {
  store: HomeAssistantStore;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
  /** `fetch` for the Home Assistant API (tests pass a fake). */
  fetch?: FetchLike;
  /** WebSocket to Home Assistant (tests pass a fake); defaults to the global `WebSocket`. */
  socket?: SocketFactory;
  /** Watched repositories with what components are compared with (latest release, icon). */
  repositories?: () => readonly RepositoryLink[];
  /** A component names a watched repository and reports a version it can be compared by (`MachineApps.adopt`). */
  onLinked?: (app: MachineAppRef, repositoryId: number) => void;
  /** Pause between two looks at a running installation (tests shorten it). */
  pollMs?: number;
  now?: () => Date;
}

/** Shown while Home Assistant is starting; the components read before are kept. */
export const STARTING_MESSAGE =
  'Home Assistant is still starting – the components read before are kept until it is running.';

/** An installation may take this long (Home Assistant Core downloads an image and restarts). */
const INSTALL_TIMEOUT_MS = 30 * 60_000;

export class ConnectionBusyError extends Error {
  override name = 'ConnectionBusyError';
  constructor() {
    super('This Home Assistant is busy – wait for the check or installation to finish.');
  }
}

/** Shown when Home Assistant refuses `update.install`: only administrators may install updates there. */
export const ADMIN_NEEDED_MESSAGE =
  'Home Assistant refused to install the update – installing needs the access token of a user with administrator rights.';
export const ADMIN_NEEDED_REFRESH_MESSAGE =
  'Home Assistant refused to check for updates – the marketplace allows that to users with administrator rights only.';
export const ADMIN_NEEDED_RESTART_MESSAGE =
  'Home Assistant refused to restart – that needs the access token of a user with administrator rights.';

/** Components a check asks Home Assistant about at most (each refresh makes Home Assistant ask GitHub). */
const MAX_ASKED_PER_CHECK = 10;

/** Home Assistant may take this long to answer again after a restart. */
const RESTART_TIMEOUT_MS = 10 * 60_000;
/** Looks at a restarting Home Assistant that still answers before it is taken as "already back". */
const RESTART_GRACE_POLLS = 6;

/** The update cannot be installed from ReleaseWatcher (see `installBlocker`). */
export class InstallBlockedError extends Error {
  override name = 'InstallBlockedError';
}

/** What the API shows of a component. */
export interface HomeAssistantComponentView extends Omit<
  HomeAssistantComponent,
  'repository' | 'repositoryId' | 'detectedRepository'
> {
  /** Repository of the component, lower-case (`owner/name`, or `host/owner/name` outside GitHub); empty = none. */
  repositoryName: string;
  /** False for a commit hash (a repository without releases): shown, but not compared with releases. */
  versionComparable: boolean;
  /** Home Assistant reports an update for the entity (its state is `on`). */
  homeAssistantUpdate: boolean;
  /** Why that update cannot be installed from ReleaseWatcher; null = it can (or there is none to install). */
  installBlocker: string | null;
  /** The update is being installed right now. */
  isInstalling: boolean;
  /** The watched repository the component names; null = not watched. */
  repository: { id: number; fullName: string; url: string; latestVersion: string | null; iconUrls: string[] } | null;
  /** Repository the component names that is not watched yet (offered as "Watch"); null = already watched. */
  suggestedRepository: string | null;
  /** Release-based: the repository has a newer release than the installed version; null = not watched or not comparable. */
  updateAvailable: boolean | null;
}

/**
 * Home Assistant connections: reads their update entities and stores those that name a repository. Read-only – it
 * never installs anything.
 */
export class HomeAssistantService {
  private readonly deps: HomeAssistantServiceDeps;
  private readonly now: () => Date;
  private readonly busy = new Map<number, Promise<void>>();
  /** Component being installed, by connection (a connection installs one update at a time). */
  private readonly installing = new Map<number, number>();
  /** Connections whose Home Assistant is restarting right now (asked for, or while Core updates). */
  private readonly restarting = new Set<number>();
  /** Updates still waiting after the current one, by connection ("Update" for several at once). */
  private readonly queued = new Map<number, number>();
  /** What waits for a restart, by connection (read with every check; kept in memory). */
  private readonly restartsNeeded = new Map<number, string[]>();
  private readonly pollMs: number;

  constructor(deps: HomeAssistantServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.pollMs = deps.pollMs ?? 5000;
  }

  isRestarting(connectionId: number): boolean {
    return this.restarting.has(connectionId);
  }

  /** Names of what waits for a restart of the connection's Home Assistant (marketplace or HACS repair issues). */
  pendingRestarts(connectionId: number): string[] {
    return this.restartsNeeded.get(connectionId) ?? [];
  }

  /** Updates of an "Update" run still waiting after the one being installed. */
  queuedUpdates(connectionId: number): number {
    return this.queued.get(connectionId) ?? 0;
  }

  isChecking(connectionId: number): boolean {
    return this.busy.has(connectionId);
  }

  /**
   * Reads the components of a Home Assistant without saving anything ("Test connection"). Refuses while Home Assistant
   * is still starting: its update entities are not all loaded then, and storing that list would drop the others.
   */
  async read(connection: Pick<HomeAssistantConnection, 'url' | 'token'>): Promise<ReadComponent[]> {
    const api = new HomeAssistantApi(connection, this.deps.fetch);
    if (!(await api.isRunning())) {
      throw new HomeAssistantApiError(STARTING_MESSAGE);
    }
    const states = await api.states();
    const projectUrls = await addonProjectUrls(connection, {
      timeoutMs: 30_000,
      ...(this.deps.socket ? { socket: this.deps.socket } : {}),
    });
    return componentsFromStates(states, projectUrls);
  }

  /**
   * Starts a check of the connection in the background (see {@link check}); `askFirst` for "Check now" (see
   * {@link askForNewReleases}).
   */
  startCheck(connection: HomeAssistantConnection, askFirst = false): void {
    if (this.busy.has(connection.id)) {
      throw new ConnectionBusyError();
    }
    const run = (askFirst ? this.askForNewReleases(connection) : Promise.resolve())
      .then(() => this.check(connection))
      .catch((err: unknown) => this.deps.log.error({ err, connection: connection.name }, 'Home Assistant check failed'))
      .finally(() => this.busy.delete(connection.id));
    this.busy.set(connection.id, run);
  }

  /** Waits for running checks (tests, shutdown). */
  async idle(): Promise<void> {
    await Promise.all(this.busy.values());
  }

  /** Reads the connection's update entities and stores them; a failure keeps what was read before. */
  async check(connection: HomeAssistantConnection): Promise<void> {
    const { store, log } = this.deps;
    let lastError: string | null = null;
    try {
      const components = await this.read(connection);
      // The connection may have been removed (or pointed elsewhere) while Home Assistant answered.
      if (store.getConnection(connection.id)?.url !== connection.url) return;
      store.replaceComponents(connection.id, components, this.now());
      this.restartsNeeded.set(
        connection.id,
        await pendingRestarts(connection, {
          timeoutMs: 30_000,
          ...(this.deps.socket ? { socket: this.deps.socket } : {}),
        }),
      );
      this.adopt(store.listComponents(connection.id));
      log.info({ connection: connection.name, components: components.length }, 'Read Home Assistant update entities');
    } catch (error) {
      lastError = errorMessage(error).slice(0, 1000);
      log.warn({ connection: connection.name, error: lastError }, 'Reading Home Assistant update entities failed');
    }
    // Saved by id: the connection may have been edited meanwhile.
    const current = store.getConnection(connection.id);
    if (current) {
      store.saveConnection({ ...current, lastError, lastCheckedAt: this.now().toISOString() });
    }
  }

  // --- Installing ---

  /**
   * Starts installing a component's update in the background: `update.install` for its entity (with a backup when
   * asked for and supported), then waits until Home Assistant no longer reports the update and reads the connection
   * again. Only what Home Assistant offers is installed – ReleaseWatcher never picks a version.
   */
  startInstall(connection: HomeAssistantConnection, component: HomeAssistantComponent, backup: boolean): void {
    const blocker = installBlocker(component, connection);
    if (blocker) {
      throw new InstallBlockedError(blocker);
    }
    if (this.busy.has(connection.id)) {
      throw new ConnectionBusyError();
    }
    const run = this.install(connection, component, backup)
      .catch((err: unknown) =>
        this.deps.log.error(
          { err, connection: connection.name, component: component.name },
          'Home Assistant installation failed',
        ),
      )
      .finally(() => {
        this.busy.delete(connection.id);
        this.installing.delete(connection.id);
        this.restarting.delete(connection.id);
      });
    this.busy.set(connection.id, run);
    this.installing.set(connection.id, component.id);
  }

  private async install(
    connection: HomeAssistantConnection,
    component: HomeAssistantComponent,
    backup: boolean,
  ): Promise<void> {
    const { store, log } = this.deps;
    const api = new HomeAssistantApi(connection, this.deps.fetch);
    // Home Assistant Core restarts while it updates: the request may be cut off and the API is away for a while.
    const restarts = component.entityId === CORE_ENTITY_ID;
    const deadline = Date.now() + INSTALL_TIMEOUT_MS;
    let error: string | null = null;
    try {
      await api.install(component.entityId, INSTALL_TIMEOUT_MS, backup && component.supportsBackup);
    } catch (err) {
      if (err instanceof HomeAssistantApiError && err.unauthorized) {
        // Reading works with any user; `update.install` is an admin-only service in Home Assistant.
        error = ADMIN_NEEDED_MESSAGE;
      } else {
        error = restarts ? null : `Installing ${component.name} failed: ${errorMessage(err)}`;
      }
    }
    while (error === null) {
      let state: Awaited<ReturnType<HomeAssistantApi['updateState']>> | null = null;
      try {
        state = await api.updateState(component.entityId);
      } catch (err) {
        if (!restarts) {
          error = `Installing ${component.name} failed: ${errorMessage(err)}`;
          break;
        }
        this.restarting.add(connection.id); // Core is restarting – shown as such
      }
      if (state) {
        this.restarting.delete(connection.id);
      }
      if (state && !state.pending && !state.inProgress) {
        break; // installed
      }
      if (state && !state.inProgress && !restarts) {
        error = `Home Assistant still reports an update of ${component.name} (installed ${state.installed ?? '?'}) – see its log.`;
      } else if (Date.now() >= deadline) {
        error = `The update of ${component.name} did not finish in time.`;
      } else {
        await Bun.sleep(this.pollMs);
      }
    }
    store.setInstallError(component.id, error?.slice(0, 1000) ?? null);
    if (error) {
      log.warn(
        { connection: connection.name, component: component.name, error },
        'Installing a Home Assistant update failed',
      );
    } else {
      log.info(
        { connection: connection.name, component: component.name, version: component.latestVersion },
        'Installed a Home Assistant update',
      );
    }
    const current = store.getConnection(connection.id);
    if (current) {
      await this.check(current);
    }
  }

  /**
   * Starts installing several updates of a connection one after another in the background ("Update"): those
   * `updatesToInstall` picks (Core last, never the operating system), each like {@link startInstall}. Stops when Home
   * Assistant refuses for lack of administrator rights. Returns how many are queued.
   */
  startUpdates(connection: HomeAssistantConnection, ids: readonly number[] | undefined, backup: boolean): number {
    if (!connection.installEnabled) {
      throw new InstallBlockedError(
        'Installing from ReleaseWatcher is switched off for this connection – install the updates in Home Assistant.',
      );
    }
    if (this.busy.has(connection.id)) {
      throw new ConnectionBusyError();
    }
    const updates = updatesToInstall(this.deps.store.listComponents(connection.id), connection, ids);
    if (updates.length === 0) {
      throw new InstallBlockedError('Home Assistant has no update to install from here.');
    }
    const run = this.installAll(connection, updates, backup)
      .catch((err: unknown) =>
        this.deps.log.error({ err, connection: connection.name }, 'Installing Home Assistant updates failed'),
      )
      .finally(() => {
        this.busy.delete(connection.id);
        this.installing.delete(connection.id);
        this.restarting.delete(connection.id);
        this.queued.delete(connection.id);
      });
    this.busy.set(connection.id, run);
    this.installing.set(connection.id, updates[0]!.id);
    this.queued.set(connection.id, updates.length - 1);
    return updates.length;
  }

  private async installAll(
    connection: HomeAssistantConnection,
    updates: readonly HomeAssistantComponent[],
    backup: boolean,
  ): Promise<void> {
    const { store, log } = this.deps;
    for (const [index, planned] of updates.entries()) {
      this.queued.set(connection.id, updates.length - index - 1);
      // Read again: an earlier installation re-read the connection, and Home Assistant may no longer offer this one.
      const component = store.getComponent(planned.id);
      if (!component?.hasUpdate) continue;
      this.installing.set(connection.id, component.id);
      await this.install(connection, component, backup);
      if (store.getComponent(component.id)?.installError === ADMIN_NEEDED_MESSAGE) {
        log.warn(
          { connection: connection.name },
          'Stopped installing Home Assistant updates: an administrator token is needed',
        );
        break;
      }
    }
  }

  /**
   * Asks Home Assistant to look for a new version of one component now, then reads the connection again – for a watched
   * repository with a newer release Home Assistant has not seen yet. An entry of the marketplace (or HACS) is refreshed
   * there (its *Update information*, admin only); any other entity through `homeassistant.update_entity`. Installs nothing.
   */
  async refresh(connection: HomeAssistantConnection, component: HomeAssistantComponent): Promise<void> {
    if (!connection.installEnabled) {
      throw new InstallBlockedError(
        'Installing from ReleaseWatcher is switched off for this connection – check for updates in Home Assistant.',
      );
    }
    if (this.busy.has(connection.id)) {
      throw new ConnectionBusyError();
    }
    let done!: () => void;
    this.busy.set(connection.id, new Promise<void>((resolve) => (done = resolve)));
    try {
      await this.askToLook(connection, component.entityId);
    } catch (error) {
      if (error instanceof HomeAssistantApiError && error.unauthorized) {
        throw new HomeAssistantApiError(ADMIN_NEEDED_REFRESH_MESSAGE);
      }
      throw error;
    } finally {
      this.busy.delete(connection.id);
      done();
    }
    await this.check(connection);
  }

  /**
   * Restarts Home Assistant in the background (`homeassistant.restart`, e.g. to load an updated custom integration),
   * waits until it answers again and reads the connection. Only with installing switched on for the connection.
   */
  startRestart(connection: HomeAssistantConnection): void {
    if (!connection.installEnabled) {
      throw new InstallBlockedError(
        'Installing from ReleaseWatcher is switched off for this connection – restart Home Assistant itself.',
      );
    }
    if (this.busy.has(connection.id)) {
      throw new ConnectionBusyError();
    }
    const run = this.restart(connection)
      .catch((err: unknown) =>
        this.deps.log.error({ err, connection: connection.name }, 'Restarting Home Assistant failed'),
      )
      .finally(() => {
        this.busy.delete(connection.id);
        this.restarting.delete(connection.id);
      });
    this.busy.set(connection.id, run);
    this.restarting.add(connection.id);
  }

  private async restart(connection: HomeAssistantConnection): Promise<void> {
    const { store, log } = this.deps;
    const api = new HomeAssistantApi(connection, this.deps.fetch);
    let error: string | null = null;
    try {
      await api.restart(60_000);
      log.info({ connection: connection.name }, 'Restarting Home Assistant');
      // It still answers for a moment: wait until it was away once (or a few looks passed), then until it is back.
      const deadline = Date.now() + RESTART_TIMEOUT_MS;
      let wasAway = false;
      for (let polls = 1; ; polls++) {
        await Bun.sleep(this.pollMs);
        // Running again, not just answering: while it starts, the API answers before the integrations are loaded.
        const answers = await api.isRunning().catch(() => false);
        wasAway ||= !answers;
        if (answers && (wasAway || polls >= RESTART_GRACE_POLLS)) break;
        if (Date.now() >= deadline) {
          error = 'Home Assistant did not answer again in time after the restart.';
          break;
        }
      }
    } catch (err) {
      error =
        err instanceof HomeAssistantApiError && err.unauthorized
          ? ADMIN_NEEDED_RESTART_MESSAGE
          : `Restarting Home Assistant failed: ${errorMessage(err)}`;
    }
    this.restarting.delete(connection.id);
    const current = store.getConnection(connection.id);
    if (!current) return;
    if (error) {
      log.warn({ connection: connection.name, error }, 'Restarting Home Assistant failed');
      store.saveConnection({ ...current, lastError: error, lastCheckedAt: this.now().toISOString() });
    } else {
      await this.check(current);
    }
  }

  /** Scheduled run and "Check now" for all: every enabled connection, asking about new releases first. */
  async checkAll(signal?: AbortSignal): Promise<void> {
    for (const connection of this.deps.store.listConnections()) {
      if (signal?.aborted) return;
      if (connection.isEnabled && !this.busy.has(connection.id)) {
        await this.askForNewReleases(connection);
        await this.check(connection);
      }
    }
  }

  /**
   * Before a check: asks Home Assistant to look for the new version of the components whose watched repository has a
   * newer release than Home Assistant reports (see {@link refresh}), so the check finds it to install. Only with
   * installing switched on (refreshing marketplace entries is admin-only), at most {@link MAX_ASKED_PER_CHECK} per check.
   * Never fails the check.
   */
  private async askForNewReleases(connection: HomeAssistantConnection): Promise<void> {
    if (!connection.installEnabled) return;
    const stale = this.describe(this.deps.store.listComponents(connection.id))
      .filter((c) => c.updateAvailable === true && !c.homeAssistantUpdate)
      .slice(0, MAX_ASKED_PER_CHECK);
    for (const component of stale) {
      try {
        await this.askToLook(connection, component.entityId);
      } catch (error) {
        this.deps.log.warn(
          { connection: connection.name, component: component.name, error: errorMessage(error) },
          'Asking Home Assistant about a new release failed',
        );
        if (error instanceof HomeAssistantApiError && error.unauthorized) return;
      }
    }
  }

  /** Marketplace (or HACS) entries are refreshed there, any other entity through `homeassistant.update_entity`. */
  private async askToLook(connection: HomeAssistantConnection, entityId: string): Promise<void> {
    const timeoutMs = 120_000;
    const viaStore = await refreshRepositoryEntity(connection, entityId, {
      timeoutMs,
      ...(this.deps.socket ? { socket: this.deps.socket } : {}),
    });
    if (!viaStore) {
      await new HomeAssistantApi(connection, this.deps.fetch).updateEntity(entityId, timeoutMs);
    }
  }

  /**
   * Tells `onLinked` about the components that name a watched repository and report a comparable version, so a
   * repository without another source reads its installed version from Home Assistant.
   */
  adopt(components: readonly HomeAssistantComponent[]): void {
    for (const c of components) {
      if (c.repositoryId !== null && isComparableVersion(c.installedVersion)) {
        this.deps.onLinked?.({ kind: 'home-assistant', id: c.id }, c.repositoryId);
      }
    }
  }

  /** A repository was added: the components that name it become its installed version (see {@link adopt}). */
  adoptRepository(repositoryId: number): void {
    this.adopt(this.deps.store.listLinked(repositoryId));
  }

  describe(components: readonly HomeAssistantComponent[]): HomeAssistantComponentView[] {
    const byId = new Map((this.deps.repositories?.() ?? []).map((r) => [r.id, r]));
    const connections = new Map(this.deps.store.listConnections().map((c) => [c.id, c]));
    return components.map((c) => {
      const connection = connections.get(c.connectionId);
      const pending = c.hasUpdate;
      const repo = c.repositoryId === null ? undefined : byId.get(c.repositoryId);
      const comparable = isComparableVersion(c.installedVersion);
      const { repository: repositoryName, repositoryId: _linked, detectedRepository: _detected, ...rest } = c;
      return {
        ...rest,
        repositoryName,
        versionComparable: comparable,
        homeAssistantUpdate: pending,
        installBlocker: pending && connection ? installBlocker(c, connection) : null,
        isInstalling: this.installing.get(c.connectionId) === c.id,
        repository: repo
          ? {
              id: repo.id,
              fullName: fullName(repo),
              url: repositoryUrl(repo),
              latestVersion: repo.lastSeenTag,
              iconUrls: iconUrls(repo.icon),
            }
          : null,
        suggestedRepository: c.repositoryId === null && c.repository ? c.repository : null,
        updateAvailable:
          repo && comparable
            ? appUpdateAvailable({ installedVersion: c.installedVersion, latestVersion: repo.lastSeenTag })
            : null,
      };
    });
  }
}
