import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { map, Observable } from 'rxjs';
import {
  AddRepositoryRequest,
  AdvisoryPage,
  AdvisoryQuery,
  AppSettings,
  AppStatus,
  BackupFile,
  BackupStorage,
  CheckResult,
  Container,
  ContainerApp,
  ContainerAppRequest,
  DetectedApp,
  DiscoveredContainer,
  DockerContainer,
  DockerContainerRequest,
  DockerEndpoint,
  DockerEndpointRequest,
  DockerOverview,
  HomeAssistantComponent,
  HomeAssistantConnection,
  HomeAssistantConnectionRequest,
  HomeAssistantOverview,
  HeaderInput,
  Host,
  HostInput,
  ImportMode,
  ImportResponse,
  InstalledVersionLocator,
  InstalledVersionTestResult,
  MachineAppGroup,
  Notifier,
  RateLimit,
  Run,
  RunHistoryPage,
  RunPage,
  SecurityAdvisory,
  SelfhstIcon,
  SettingsPatch,
  SshKey,
  GitHostToken,
  GitHostTokenInput,
  TestNotificationResult,
  UpdateContainerRequest,
  RepositoryGroup,
  UpdateRepositoryGroupRequest,
  UpdateRepositoryRequest,
  WatchedRepository,
  WebSourcePreview,
  WebSourcePreviewRequest,
  AppStore,
} from './models';

/** Icon list of https://github.com/selfhst/icons, served by jsDelivr (CORS enabled) – loaded by the browser. */
export const SELFHST_INDEX_URL = 'https://cdn.jsdelivr.net/gh/selfhst/icons/index.json';

interface SelfhstIndexEntry {
  Name?: string;
  Reference?: string;
  SVG?: string;
  Light?: string;
  Dark?: string;
  Category?: string;
  Tags?: string;
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/api';

  /** All icons of selfh.st/icons (about 3,000) – an external request, not one to the ReleaseWatcher API. */
  getSelfhstIcons(): Observable<SelfhstIcon[]> {
    const yes = (value: string | undefined) => value?.toLowerCase() === 'yes';
    return this.http.get<SelfhstIndexEntry[]>(SELFHST_INDEX_URL).pipe(
      map((entries) =>
        entries
          .filter((e) => !!e.Reference && !!e.Name)
          .map((e) => ({
            name: e.Name!,
            reference: e.Reference!,
            svg: yes(e.SVG),
            light: yes(e.Light),
            dark: yes(e.Dark),
            category: e.Category ?? '',
            tags: (e.Tags ?? '')
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
          })),
      ),
    );
  }

  getRepositories(): Observable<WatchedRepository[]> {
    return this.http.get<WatchedRepository[]>(`${this.baseUrl}/repositories`);
  }

  addRepository(request: AddRepositoryRequest): Observable<WatchedRepository> {
    return this.http.post<WatchedRepository>(`${this.baseUrl}/repositories`, request);
  }

  updateRepository(id: number, request: UpdateRepositoryRequest): Observable<WatchedRepository> {
    return this.http.put<WatchedRepository>(`${this.baseUrl}/repositories/${id}`, request);
  }

  /** Reads a web page, feed or JSON API with the given settings and lists the versions found (nothing is saved). */
  previewWebSource(request: WebSourcePreviewRequest): Observable<WebSourcePreview> {
    return this.http.post<WebSourcePreview>(`${this.baseUrl}/web-sources/preview`, request);
  }

  /** Apps on machines a repository can read its installed version from. */
  machineApps(): Observable<MachineAppGroup[]> {
    return this.http.get<MachineAppGroup[]>(`${this.baseUrl}/machine-apps`);
  }

  /** Sets the installed version (entered by hand) to the latest release. */
  markRepositoryInstalled(id: number): Observable<WatchedRepository> {
    return this.http.post<WatchedRepository>(
      `${this.baseUrl}/repositories/${id}/mark-installed`,
      {},
    );
  }

  deleteRepository(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/repositories/${id}`);
  }

  getRepositoryGroups(): Observable<RepositoryGroup[]> {
    return this.http.get<RepositoryGroup[]>(`${this.baseUrl}/repository-groups`);
  }

  updateRepositoryGroup(
    id: number,
    request: UpdateRepositoryGroupRequest,
  ): Observable<RepositoryGroup> {
    return this.http.put<RepositoryGroup>(`${this.baseUrl}/repository-groups/${id}`, request);
  }

  deleteRepositoryGroup(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/repository-groups/${id}`);
  }

  /** One page of the advisories of all repositories (filters applied by the server). */
  getAdvisoryPage(query: AdvisoryQuery = {}): Observable<AdvisoryPage> {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '' && value !== 'all') {
        params = params.set(key, String(value));
      }
    }
    return this.http.get<AdvisoryPage>(`${this.baseUrl}/advisories`, { params });
  }

  getAdvisories(id: number): Observable<SecurityAdvisory[]> {
    return this.http.get<SecurityAdvisory[]>(`${this.baseUrl}/repositories/${id}/advisories`);
  }

  checkNow(id: number): Observable<CheckResult> {
    return this.http.post<CheckResult>(`${this.baseUrl}/repositories/${id}/check`, {});
  }

  checkAll(): Observable<AppStatus> {
    return this.http.post<AppStatus>(`${this.baseUrl}/check-all`, {});
  }

  getStatus(): Observable<AppStatus> {
    return this.http.get<AppStatus>(`${this.baseUrl}/status`);
  }

  getNotifiers(): Observable<Notifier[]> {
    return this.http.get<Notifier[]>(`${this.baseUrl}/notifiers`);
  }

  /** Sends a sample release to every enabled channel, or only to `notifier` (e.g. "email"). */
  sendTestNotification(notifier?: string): Observable<TestNotificationResult> {
    return this.http.post<TestNotificationResult>(
      `${this.baseUrl}/notifiers/test`,
      notifier ? { notifier } : {},
    );
  }

  getSettings(): Observable<AppSettings> {
    return this.http.get<AppSettings>(`${this.baseUrl}/settings`);
  }

  updateSettings(patch: SettingsPatch): Observable<AppSettings> {
    return this.http.put<AppSettings>(`${this.baseUrl}/settings`, patch);
  }

  testInstalledVersion(
    url: string,
    locator: InstalledVersionLocator,
    headers: HeaderInput[],
    repositoryId: number | null,
  ): Observable<InstalledVersionTestResult> {
    return this.http.post<InstalledVersionTestResult>(`${this.baseUrl}/installed-version/test`, {
      url,
      ...locator,
      headers,
      repositoryId,
    });
  }

  getRateLimit(): Observable<RateLimit | null> {
    return this.http.get<RateLimit | null>(`${this.baseUrl}/github/rate-limit`);
  }

  /* ---------- Tokens of Gitea/Forgejo and GitLab hosts ---------- */

  getGitHostTokens(): Observable<GitHostToken[]> {
    return this.http.get<GitHostToken[]>(`${this.baseUrl}/git-host-tokens`);
  }

  addGitHostToken(
    input: Required<Pick<GitHostTokenInput, 'provider' | 'host'>> & { token: string },
  ): Observable<GitHostToken> {
    return this.http.post<GitHostToken>(`${this.baseUrl}/git-host-tokens`, input);
  }

  updateGitHostToken(id: number, input: GitHostTokenInput): Observable<GitHostToken> {
    return this.http.put<GitHostToken>(`${this.baseUrl}/git-host-tokens/${id}`, input);
  }

  deleteGitHostToken(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/git-host-tokens/${id}`);
  }

  /* ---------- SSH keys and hosts ---------- */

  getSshKeys(): Observable<SshKey[]> {
    return this.http.get<SshKey[]>(`${this.baseUrl}/ssh-keys`);
  }

  addSshKey(name: string, privateKey: string): Observable<SshKey> {
    return this.http.post<SshKey>(`${this.baseUrl}/ssh-keys`, { name, privateKey });
  }

  /** Creates a new Ed25519 key pair on the server; only the public key is returned. */
  generateSshKey(name: string): Observable<SshKey> {
    return this.http.post<SshKey>(`${this.baseUrl}/ssh-keys/generate`, { name });
  }

  renameSshKey(id: number, name: string): Observable<SshKey> {
    return this.http.put<SshKey>(`${this.baseUrl}/ssh-keys/${id}`, { name });
  }

  deleteSshKey(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/ssh-keys/${id}`);
  }

  getHosts(): Observable<Host[]> {
    return this.http.get<Host[]>(`${this.baseUrl}/hosts`);
  }

  addHost(input: HostInput): Observable<Host> {
    return this.http.post<Host>(`${this.baseUrl}/hosts`, input);
  }

  updateHost(id: number, input: HostInput): Observable<Host> {
    return this.http.put<Host>(`${this.baseUrl}/hosts/${id}`, input);
  }

  deleteHost(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/hosts/${id}`);
  }

  testHost(id: number): Observable<{ output: string }> {
    return this.http.post<{ output: string }>(`${this.baseUrl}/hosts/${id}/test`, {});
  }

  forgetHostKey(id: number): Observable<void> {
    return this.http.post<void>(`${this.baseUrl}/hosts/${id}/forget-host-key`, {});
  }

  /* ---------- Docker ---------- */

  /** Docker endpoints and the containers of every source (endpoints and machines). */
  getDocker(): Observable<DockerOverview> {
    return this.http.get<DockerOverview>(`${this.baseUrl}/docker`);
  }

  /** Lists the endpoints again and asks the registries for every image (runs in the background). */
  checkDocker(): Observable<DockerOverview> {
    return this.http.post<DockerOverview>(`${this.baseUrl}/docker/check`, {});
  }

  /** The configuration without secrets (Settings → Backup). */
  exportBackup(): Observable<BackupFile> {
    return this.http.get<BackupFile>(`${this.baseUrl}/backup/export`);
  }

  /** Imports a backup file; `dryRun` only returns the preview. */
  importBackup(backup: unknown, mode: ImportMode, dryRun: boolean): Observable<ImportResponse> {
    return this.http.post<ImportResponse>(`${this.baseUrl}/backup/import`, {
      backup,
      mode,
      dryRun,
    });
  }

  getDockerEndpoints(): Observable<DockerEndpoint[]> {
    return this.http.get<DockerEndpoint[]>(`${this.baseUrl}/docker/endpoints`);
  }

  addDockerEndpoint(request: DockerEndpointRequest): Observable<DockerEndpoint> {
    return this.http.post<DockerEndpoint>(`${this.baseUrl}/docker/endpoints`, request);
  }

  updateDockerEndpoint(id: number, request: DockerEndpointRequest): Observable<DockerEndpoint> {
    return this.http.put<DockerEndpoint>(`${this.baseUrl}/docker/endpoints/${id}`, request);
  }

  deleteDockerEndpoint(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/docker/endpoints/${id}`);
  }

  /** Reads the endpoint once without saving it. */
  testDockerEndpoint(url: string): Observable<{ engine: string; containers: number }> {
    return this.http.post<{ engine: string; containers: number }>(
      `${this.baseUrl}/docker/endpoints/test`,
      { url },
    );
  }

  checkDockerEndpoint(id: number): Observable<DockerEndpoint> {
    return this.http.post<DockerEndpoint>(`${this.baseUrl}/docker/endpoints/${id}/check`, {});
  }

  updateDockerContainer(id: number, request: DockerContainerRequest): Observable<DockerContainer> {
    return this.http.put<DockerContainer>(`${this.baseUrl}/docker/containers/${id}`, request);
  }

  /* ---------- Home Assistant ---------- */

  /** Home Assistant connections and the components read from them. */
  getHomeAssistant(): Observable<HomeAssistantOverview> {
    return this.http.get<HomeAssistantOverview>(`${this.baseUrl}/home-assistant`);
  }

  /** Reads every enabled connection now. */
  checkHomeAssistant(): Observable<HomeAssistantOverview> {
    return this.http.post<HomeAssistantOverview>(`${this.baseUrl}/home-assistant/check`, {});
  }

  getHomeAssistantConnections(): Observable<HomeAssistantConnection[]> {
    return this.http.get<HomeAssistantConnection[]>(`${this.baseUrl}/home-assistant/connections`);
  }

  addHomeAssistantConnection(
    request: HomeAssistantConnectionRequest,
  ): Observable<HomeAssistantConnection> {
    return this.http.post<HomeAssistantConnection>(
      `${this.baseUrl}/home-assistant/connections`,
      request,
    );
  }

  updateHomeAssistantConnection(
    id: number,
    request: HomeAssistantConnectionRequest,
  ): Observable<HomeAssistantConnection> {
    return this.http.put<HomeAssistantConnection>(
      `${this.baseUrl}/home-assistant/connections/${id}`,
      request,
    );
  }

  deleteHomeAssistantConnection(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/home-assistant/connections/${id}`);
  }

  /** Reads a Home Assistant without saving anything; `id` = use the saved token of that connection when none is given. */
  testHomeAssistantConnection(request: {
    url: string;
    token?: string | null;
    id?: number | null;
  }): Observable<{ components: number }> {
    return this.http.post<{ components: number }>(
      `${this.baseUrl}/home-assistant/connections/test`,
      request,
    );
  }

  /** Installs the update Home Assistant offers for a component (`backup` = ask for a backup first). */
  installHomeAssistantComponent(id: number, backup: boolean): Observable<HomeAssistantComponent> {
    return this.http.post<HomeAssistantComponent>(
      `${this.baseUrl}/home-assistant/components/${id}/install`,
      { backup },
    );
  }

  /** Asks Home Assistant to look for a new version of a component now; returns the component as read afterwards. */
  refreshHomeAssistantComponent(id: number): Observable<HomeAssistantComponent> {
    return this.http.post<HomeAssistantComponent>(
      `${this.baseUrl}/home-assistant/components/${id}/refresh`,
      {},
    );
  }

  /** Restarts Home Assistant (only with installing switched on for the connection). */
  /** Installs several updates of a connection one after another (all that can be installed, or `ids`). */
  installHomeAssistantUpdates(
    connectionId: number,
    ids: number[],
    backup: boolean,
  ): Observable<HomeAssistantConnection> {
    return this.http.post<HomeAssistantConnection>(
      `${this.baseUrl}/home-assistant/connections/${connectionId}/update`,
      { ids, backup },
    );
  }

  restartHomeAssistant(id: number): Observable<HomeAssistantConnection> {
    return this.http.post<HomeAssistantConnection>(
      `${this.baseUrl}/home-assistant/connections/${id}/restart`,
      {},
    );
  }

  checkHomeAssistantConnection(id: number): Observable<HomeAssistantConnection> {
    return this.http.post<HomeAssistantConnection>(
      `${this.baseUrl}/home-assistant/connections/${id}/check`,
      {},
    );
  }

  /* ---------- Proxmox containers ---------- */

  /** Guests of a Proxmox node (null = the default node). */
  discoverContainers(hostId: number | null = null): Observable<DiscoveredContainer[]> {
    return this.http.get<DiscoveredContainer[]>(
      `${this.baseUrl}/proxmox/guests${hostQuery(hostId)}`,
    );
  }

  /** Storages of a Proxmox node that accept backups (null = the default node). */
  getBackupStorages(hostId: number | null = null): Observable<BackupStorage[]> {
    return this.http.get<BackupStorage[]>(`${this.baseUrl}/proxmox/storages${hostQuery(hostId)}`);
  }

  getContainers(): Observable<Container[]> {
    return this.http.get<Container[]>(`${this.baseUrl}/targets`);
  }

  getContainer(id: number): Observable<Container> {
    return this.http.get<Container>(`${this.baseUrl}/targets/${id}`);
  }

  addContainer(
    vmid: number,
    name: string | null = null,
    hostId: number | null = null,
  ): Observable<Container> {
    return this.http.post<Container>(
      `${this.baseUrl}/targets`,
      hostId === null ? { vmid, name } : { vmid, name, hostId },
    );
  }

  updateContainer(id: number, request: UpdateContainerRequest): Observable<Container> {
    return this.http.put<Container>(`${this.baseUrl}/targets/${id}`, request);
  }

  deleteContainer(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/targets/${id}`);
  }

  /** Adds the Proxmox host itself as a target (apt check and dist-upgrade). */
  addNode(hostId: number | null = null): Observable<Container> {
    return this.http.post<Container>(`${this.baseUrl}/targets/node${hostQuery(hostId)}`, {});
  }

  /** Adds every container of the node that has not been added yet; returns the added ones. */
  addAllContainers(hostId: number | null = null): Observable<Container[]> {
    return this.http.post<Container[]>(`${this.baseUrl}/targets/add-all${hostQuery(hostId)}`, {});
  }

  checkAllContainers(): Observable<{ queued: number }> {
    return this.http.post<{ queued: number }>(`${this.baseUrl}/targets/check-all`, {});
  }

  /**
   * Updates every container with pending updates, one after another (not the Proxmox host).
   * `backup: false` skips backups; `true` backs up the containers set to back up before updates.
   */
  /** Updates the containers in `ids` (omitted = every container with pending updates) one after another. */
  updateAllContainers(
    backup: boolean,
    ids?: number[],
  ): Observable<{ targets: number; updates: number }> {
    return this.http.post<{ targets: number; updates: number }>(
      `${this.baseUrl}/targets/update-all`,
      ids ? { backup, ids } : { backup },
    );
  }

  /**
   * Runs every pending update of one container (apt, then applications) one after another.
   * `backup` decides about one backup (vzdump) before the first update.
   */
  runContainerUpdates(
    id: number,
    backup: boolean,
  ): Observable<{ targets: number; updates: number }> {
    return this.http.post<{ targets: number; updates: number }>(
      `${this.baseUrl}/targets/${id}/update-all`,
      { backup },
    );
  }

  checkContainer(id: number): Observable<Run> {
    return this.http.post<Run>(`${this.baseUrl}/targets/${id}/check`, {});
  }

  /** Restarts a container, or schedules a restart of the Proxmox host. */
  restartContainer(id: number): Observable<Run> {
    return this.http.post<Run>(`${this.baseUrl}/targets/${id}/restart`, {});
  }

  /** Updates every Flatpak / Snap application of a machine; `backup` decides about a backup (vzdump) first. */
  updateAppStore(id: number, store: AppStore, backup: boolean): Observable<Run> {
    return this.http.post<Run>(`${this.baseUrl}/targets/${id}/${store}-update`, { backup });
  }

  /** `backup` decides about a backup (vzdump) before this update. */
  upgradePackages(id: number, backup: boolean): Observable<Run> {
    return this.http.post<Run>(`${this.baseUrl}/targets/${id}/packages-upgrade`, { backup });
  }

  /**
   * Installs Home Assistant updates of a Home Assistant OS virtual machine: `ids` selects them (omitted = every one
   * that can be installed from here). `backup` decides about a backup (vzdump) first.
   */
  updateHomeAssistant(id: number, backup: boolean, ids?: string[]): Observable<Run> {
    return this.http.post<Run>(`${this.baseUrl}/targets/${id}/home-assistant-update`, {
      backup,
      ...(ids ? { ids } : {}),
    });
  }

  /** Applications found in a running container with their GitHub repository (suggestions, nothing is saved). */
  detectContainerApps(containerId: number): Observable<DetectedApp[]> {
    return this.http.post<DetectedApp[]>(`${this.baseUrl}/targets/${containerId}/detect-apps`, {});
  }

  addContainerApp(containerId: number, request: ContainerAppRequest): Observable<ContainerApp> {
    return this.http.post<ContainerApp>(`${this.baseUrl}/targets/${containerId}/apps`, request);
  }

  updateContainerApp(
    containerId: number,
    appId: number,
    request: ContainerAppRequest,
  ): Observable<ContainerApp> {
    return this.http.put<ContainerApp>(
      `${this.baseUrl}/targets/${containerId}/apps/${appId}`,
      request,
    );
  }

  /** Sets the installed version of an app without a version command to its latest version. */
  markAppInstalled(containerId: number, appId: number): Observable<ContainerApp> {
    return this.http.post<ContainerApp>(
      `${this.baseUrl}/targets/${containerId}/apps/${appId}/mark-installed`,
      {},
    );
  }

  deleteContainerApp(containerId: number, appId: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/targets/${containerId}/apps/${appId}`);
  }

  /** `backup` decides about a backup (vzdump) before this update. */
  updateApp(containerId: number, appId: number, backup: boolean): Observable<Run> {
    return this.http.post<Run>(`${this.baseUrl}/targets/${containerId}/apps/${appId}/update`, {
      backup,
    });
  }

  /** `cursor` = `nextCursor` of the previous page (null for the newest runs). */
  getContainerRuns(containerId: number, cursor: string | null = null): Observable<RunHistoryPage> {
    return this.http.get<RunHistoryPage>(
      `${this.baseUrl}/targets/${containerId}/runs`,
      cursor ? { params: { cursor } } : {},
    );
  }

  /** `after` = `outputCursor` of the previous answer: only output written since then is returned. */
  getRun(id: number, after: string | null = null): Observable<RunPage> {
    return this.http.get<RunPage>(`${this.baseUrl}/runs/${id}`, after ? { params: { after } } : {});
  }
}

/** Extracts a human readable message from a problem-details response. */
/** `?hostId=…` for requests about one Proxmox node; empty for the default node. */
const hostQuery = (hostId: number | null): string => (hostId === null ? '' : `?hostId=${hostId}`);

export function describeError(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    const problem = error.error as {
      title?: string;
      detail?: string;
      errors?: Record<string, string[]>;
    } | null;
    const validation = problem?.errors ? Object.values(problem.errors).flat().join(' ') : null;
    return validation || problem?.detail || problem?.title || error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Field validation errors of a problem-details response (`errors`), one message per field; null when none. */
export function fieldErrors(error: unknown): Record<string, string> | null {
  const errors = (error as { error?: { errors?: Record<string, string[]> } } | null)?.error?.errors;
  return errors
    ? Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, v.join(' ')]))
    : null;
}
