import { compareVersions } from '../version.ts';
import { type HomeAssistantState, type InstallContext, installableUpdates } from './home-assistant.ts';

export const TARGET_KINDS = ['lxc', 'vm', 'node', 'server'] as const;
/**
 * `lxc` = a container managed through `pct exec`; `vm` = a virtual machine reached through the QEMU guest agent
 * (`qm guest exec`); `node` = the Proxmox host itself (apt only); `server` = a plain Linux machine reached over SSH
 * (system packages and applications, commands run directly).
 */
export type TargetKind = (typeof TARGET_KINDS)[number];
export const GUEST_KINDS = ['lxc', 'vm'] as const satisfies readonly TargetKind[];
/** A guest on the node: a container or a virtual machine. */
export type GuestKind = (typeof GUEST_KINDS)[number];
/** True for a guest on a Proxmox node (commands run through `pct exec` / `qm guest exec`). */
export const isGuestKind = (kind: TargetKind): kind is GuestKind =>
  (GUEST_KINDS as readonly TargetKind[]).includes(kind);

/**
 * What ReleaseWatcher can do with a target of one kind. Code branches on these instead of on `kind`, so a new kind
 * only has to describe itself here (and in {@link TARGET_CAPABILITIES}).
 */
export interface TargetCapabilities {
  /** How the target is backed up before updates; null = it cannot be backed up. */
  backup: 'vzdump' | null;
  /** The target can be started and shut down (status checks, "start when stopped"). */
  power: boolean;
  /** The system packages can be switched off (false = the entry exists for them, so they are always checked). */
  packagesOptional: boolean;
  /** CPU cores and memory can be raised for updates (`pct set`). */
  updateResources: boolean;
  /** Applications with version and update commands can be added (and detected). */
  apps: boolean;
  /** Home Assistant OS may run here (checked and updated through the QEMU guest agent). */
  homeAssistant: boolean;
  /** Included in "update all" (false = updated by hand only). */
  updateAll: boolean;
  /**
   * `guest` = rebooted by the node (`pct`/`qm reboot`), the run waits for it; `machine` = the machine the SSH
   * connection goes to reboots itself – the restart is only scheduled and nothing else may run on it.
   */
  restart: 'guest' | 'machine';
}

export const TARGET_CAPABILITIES: Readonly<Record<TargetKind, TargetCapabilities>> = {
  lxc: {
    backup: 'vzdump',
    power: true,
    packagesOptional: true,
    updateResources: true,
    apps: true,
    homeAssistant: false,
    updateAll: true,
    restart: 'guest',
  },
  vm: {
    backup: 'vzdump',
    power: true,
    packagesOptional: true,
    // A virtual machine would need CPU/memory hotplug.
    updateResources: false,
    apps: true,
    homeAssistant: true,
    updateAll: true,
    restart: 'guest',
  },
  node: {
    // vzdump backs up guests only.
    backup: null,
    power: false,
    packagesOptional: false,
    updateResources: false,
    apps: false,
    homeAssistant: false,
    updateAll: false,
    restart: 'machine',
  },
  server: {
    backup: null,
    power: false,
    packagesOptional: true,
    updateResources: false,
    apps: true,
    homeAssistant: false,
    updateAll: true,
    restart: 'machine',
  },
};

/** Capabilities of a target kind (see {@link TargetCapabilities}). */
export const capabilities = (kind: TargetKind): TargetCapabilities => TARGET_CAPABILITIES[kind];

/** The guest an entry stands for; null when commands run directly on the machine the SSH connection goes to. */
export const guestOf = (c: Pick<Container, 'kind' | 'vmid'>): GuestTarget | null =>
  isGuestKind(c.kind) ? { kind: c.kind, vmid: c.vmid } : null;

/** Proxmox CLI managing a guest: `pct` for containers, `qm` for virtual machines. */
export const guestCli = (kind: GuestKind): 'pct' | 'qm' => (kind === 'vm' ? 'qm' : 'pct');

/** vmid stored for the Proxmox host entry (real container IDs start at 100). */
export const NODE_VMID = 0;

/** An LXC container on the Proxmox node, managed through `pct exec` – or the node itself (`kind: 'node'`). */
export interface Container {
  id: number;
  /** Host (Proxmox node) the target is reached through; null = saved before hosts existed and not assigned yet. */
  hostId: number | null;
  kind: TargetKind;
  /** Proxmox container ID (e.g. 101); {@link NODE_VMID} for the host. */
  vmid: number;
  name: string;
  /** Disabled containers are skipped by scheduled checks. */
  isEnabled: boolean;
  /** Check (and allow upgrading) the system packages (apt, dnf, zypper, apk, pacman …). */
  packagesEnabled: boolean;
  /** Package manager found by the last package check; null = not checked yet (or none found). */
  packageManager: PackageManager | null;
  /** Back up (vzdump) before updates by default; null = use the global setting. */
  backupBeforeUpdate: boolean | null;
  /** Start the container for checks and updates when it is stopped, and shut it down again afterwards. */
  startWhenStopped: boolean;
  /** Cron expression overriding the global check schedule; null = use the global one. */
  checkCron: string | null;
  /** CPU cores during updates (raised with `pct set`, restored afterwards); null = unchanged. */
  updateCores: number | null;
  /** Memory in MiB during updates (raised with `pct set`, restored afterwards); null = unchanged. */
  updateMemoryMb: number | null;
  /** Resources raised for an update that still have to be restored (survives a restart). */
  resourcesToRestore: ResourceChange | null;
  /** Last status reported by `pct status` (running, stopped, …). */
  status: string | null;
  packageUpdates: PackageUpdate[];
  /** Why the container (or host) should be restarted, from the last check; empty = no restart needed. */
  restartReasons: string[];
  /** Operating system read by the last successful check; null = not read yet. */
  osRelease: OsRelease | null;
  /** Home Assistant OS found in this virtual machine by the last check (its pending updates); null = not HAOS. */
  homeAssistant: HomeAssistantState | null;
  /** Flatpak / Snap found by the last check, with their pending updates (a store not installed is missing). */
  appStores: AppStoreUpdates;
  /** Base URL of Home Assistant for the REST API (live checks, integration updates); null = not configured. */
  homeAssistantUrl: string | null;
  /** Long-lived access token for the REST API (secret, encrypted at rest); null = read saved states without it. */
  homeAssistantToken: string | null;
  /** Install Home Assistant updates from ReleaseWatcher; false (default) = only check and report them. */
  homeAssistantInstall: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** Fingerprint of the pending updates already notified about (prevents repeated notifications). */
  notifiedSignature: string | null;
  /** List Docker / Podman containers during checks (when either is installed). */
  dockerEnabled: boolean;
  /** Container runtime found by the last check ("docker 27.3.1"); null = none found (or not checked). */
  dockerEngine: string | null;
  /** Why the containers could not be listed by the last check; null = listed (or no runtime). */
  dockerError: string | null;
  createdAt: string;
}

export interface PackageUpdate {
  name: string;
  currentVersion: string | null;
  newVersion: string;
  /**
   * Set when unattended-upgrades on the target will install this version by itself: when a check first saw it pending
   * (ISO time). Such updates are not reported until they are overdue ({@link packagesToReport}).
   */
  automaticSince?: string;
}

export const LATEST_SOURCES = ['none', 'repository', 'command'] as const;
/** Where the newest available version of an application comes from. */
export type LatestSource = (typeof LATEST_SOURCES)[number];

/** An application inside a container with its own version check and update command. */
export interface ContainerApp {
  id: number;
  containerId: number;
  name: string;
  /** Prints the installed version, e.g. `cat /opt/vaultwarden_version.txt`. */
  versionCommand: string | null;
  latestSource: LatestSource;
  /** Watched repository whose newest release is the latest version (latestSource = repository). */
  repositoryId: number | null;
  /** Prints the newest available version (latestSource = command). Runs inside the container. */
  latestCommand: string | null;
  /** Updates the application, e.g. `update` (community-scripts) or `cd /opt/app && ./pull.sh`. */
  updateCommand: string | null;
  /** Run the update with a pseudo-terminal (needed by some interactive scripts). */
  useTty: boolean;
  timeoutSeconds: number;
  installedVersion: string | null;
  latestVersion: string | null;
  checkedAt: string | null;
  error: string | null;
  createdAt: string;
}

export const RUN_KINDS = [
  'check',
  'packages-upgrade',
  'app-update',
  'restart',
  'home-assistant-update',
  'flatpak-update',
  'snap-update',
] as const;
export type RunKind = (typeof RUN_KINDS)[number];
export type RunStatus = 'running' | 'succeeded' | 'failed';
export type RunTrigger = 'manual' | 'schedule';

/** One execution (check or update) with its console output. */
export interface Run {
  id: number;
  containerId: number;
  appId: number | null;
  kind: RunKind;
  trigger: RunTrigger;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  output: string;
}

/** A detached step of a run still executing on the node – lets a restarted ReleaseWatcher re-attach to it. */
export interface RunResume {
  unit: string;
  step: DetachedStep;
  timeoutSeconds: number;
  /** The container was started for this run and has to be shut down again afterwards. */
  startedContainer: boolean;
}

/**
 * How many runs are kept per container (older ones are pruned). Checks (mostly scheduled, short output) are counted
 * separately from updates, upgrades and restarts, so frequent checks never push the logs of the last updates out.
 */
export interface RunHistoryLimits {
  /** null = keep all. */
  checks: number | null;
  /** null = keep all. */
  others: number | null;
}

/** By default every run is kept; limits are opt-in (Settings → Containers). */
export const DEFAULT_RUN_HISTORY: RunHistoryLimits = { checks: null, others: null };
export const MIN_RUN_HISTORY = 1;
export const MAX_RUN_HISTORY = 500;

export const DEFAULT_APP_TIMEOUT_SECONDS = 30 * 60;
export const MIN_APP_TIMEOUT_SECONDS = 10;
export const MAX_APP_TIMEOUT_SECONDS = 6 * 60 * 60;

/** A git commit hash (full or abbreviated, at least 7 hex digits). */
const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;

/**
 * True/false when both versions are known, otherwise null. Non-comparable versions differ → update.
 * Two commit hashes are compared as opaque values (an abbreviated hash matches the full one).
 */
export function appUpdateAvailable(app: Pick<ContainerApp, 'installedVersion' | 'latestVersion'>): boolean | null {
  if (!app.installedVersion || !app.latestVersion) {
    return null;
  }
  const installed = app.installedVersion.trim().toLowerCase();
  const latest = app.latestVersion.trim().toLowerCase();
  if (COMMIT_HASH_PATTERN.test(installed) && COMMIT_HASH_PATTERN.test(latest)) {
    return !(installed.startsWith(latest) || latest.startsWith(installed));
  }
  const diff = compareVersions(app.latestVersion, app.installedVersion);
  return diff === null ? app.latestVersion.trim() !== app.installedVersion.trim() : diff > 0;
}

/** One update of a container started by "update all". */
export type PendingUpdate =
  | { kind: 'packages-upgrade' }
  | { kind: 'flatpak-update' | 'snap-update'; store: AppStore }
  | { kind: 'app-update'; appId: number }
  | { kind: 'home-assistant-update' };

/** True when the Home Assistant API can be used (URL and token configured). */
export const hasHomeAssistantApi = (c: Pick<Container, 'homeAssistantUrl' | 'homeAssistantToken'>): boolean =>
  c.homeAssistantUrl !== null && c.homeAssistantToken !== null;

/** Whether (and which) Home Assistant updates of a guest may be installed from ReleaseWatcher. */
export const homeAssistantInstallContext = (
  c: Pick<Container, 'homeAssistantUrl' | 'homeAssistantToken' | 'homeAssistantInstall'>,
): InstallContext => ({ enabled: c.homeAssistantInstall, hasApi: hasHomeAssistantApi(c) });

/**
 * Updates "update all" runs in a container, in order: system packages first, then Flatpak and Snap, then every application with a known newer
 * version and an update command, then the Home Assistant updates that can be installed from here. The Proxmox host, disabled containers and stopped containers that may not be
 * started are left out (they are updated by hand).
 */
export function pendingUpdates(container: Container, apps: readonly ContainerApp[]): PendingUpdate[] {
  if (!capabilities(container.kind).updateAll || !container.isEnabled) {
    return [];
  }
  if (container.status === 'stopped' && !container.startWhenStopped) {
    return [];
  }
  const updates: PendingUpdate[] = [];
  if (container.packagesEnabled && container.packageUpdates.length > 0) {
    updates.push({ kind: 'packages-upgrade' });
  }
  for (const store of APP_STORES) {
    if ((container.appStores[store]?.length ?? 0) > 0) {
      updates.push({ kind: appStoreRunKind(store), store });
    }
  }
  for (const app of apps) {
    if (app.updateCommand && appUpdateAvailable(app) === true) {
      updates.push({ kind: 'app-update', appId: app.id });
    }
  }
  if (installableUpdates(container.homeAssistant, homeAssistantInstallContext(container)).length > 0) {
    updates.push({ kind: 'home-assistant-update' });
  }
  return updates;
}

/** Quotes a string for a POSIX shell. */
export const shQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** Command run on the node that executes `script` inside a container. */
export const pctExec = (vmid: number, script: string): string =>
  `pct exec ${vmid} -- sh -c ${shQuote(`${QUIET_PROFILE}\n${script}`)}`;

/**
 * Command run on the node that executes `script` inside a virtual machine through the QEMU guest agent. `qm guest
 * exec` waits up to `timeoutSeconds` and then prints the result as JSON ({@link parseGuestExecResult}); stderr is
 * merged into stdout so the output keeps its order.
 */
export const qmGuestExec = (vmid: number, script: string, timeoutSeconds: number): string =>
  `qm guest exec ${vmid} --timeout ${Math.max(1, Math.round(timeoutSeconds))} -- sh -c ${shQuote(`exec 2>&1\n${QUIET_PROFILE}\n${script}`)}`;

/**
 * Command that runs `script` directly on the machine the SSH connection goes to (a server), with the same login
 * environment as {@link pctExec}.
 */
export const machineExec = (script: string): string => `sh -c ${shQuote(`${QUIET_PROFILE}\n${script}`)}`;

/** Command run on the node that executes `script` inside a container or virtual machine. */
export const guestExec = (target: { kind: GuestKind; vmid: number }, script: string, timeoutSeconds: number): string =>
  target.kind === 'vm' ? qmGuestExec(target.vmid, script, timeoutSeconds) : pctExec(target.vmid, script);

/** Result of `qm guest exec`. */
export interface GuestExecResult {
  exitCode: number;
  output: string;
  /** The command was still running when `qm guest exec` stopped waiting (it keeps running in the guest). */
  timedOut: boolean;
}

/**
 * Parses the JSON printed by `qm guest exec` (`exitcode`, `exited`, `out-data`, `err-data`, `*-truncated`).
 * Returns null when the output holds no such JSON, e.g. "QEMU guest agent is not running".
 */
export function parseGuestExecResult(output: string): GuestExecResult | null {
  const start = output.indexOf('{');
  const end = output.lastIndexOf('}');
  if (start === -1 || end < start) {
    return null;
  }
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(output.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || !('exited' in json || 'pid' in json)) {
    return null;
  }
  const text = (key: string) => (typeof json[key] === 'string' ? json[key] : '');
  let combined = text('out-data') + text('err-data');
  if (json['out-truncated'] === 1 || json['err-truncated'] === 1 || json['out-truncated'] === true) {
    combined += '\n[output truncated by the QEMU guest agent]\n';
  }
  if (json['exited'] !== 1 && json['exited'] !== true) {
    return { exitCode: -1, output: combined, timedOut: true };
  }
  return { exitCode: typeof json['exitcode'] === 'number' ? json['exitcode'] : -1, output: combined, timedOut: false };
}

/**
 * Sets the user's login variables: `pct exec` clears the environment (and the detached systemd unit has no `HOME`
 * either), so without them git cannot read `~/.gitconfig` – e.g. the credential helper of `gh auth login` – and
 * private repositories fail with "could not read Username".
 */
const LOGIN_ENV = [
  'USER=$(id -un 2>/dev/null || echo root)',
  'HOME=$(getent passwd "$USER" 2>/dev/null | cut -d: -f6)',
  'if [ -z "$HOME" ]; then HOME=$(awk -F: -v u="$USER" \'$1 == u { print $6; exit }\' /etc/passwd 2>/dev/null); fi',
  'if [ -z "$HOME" ]; then HOME=/root; fi',
  'LOGNAME=$USER',
  'export USER LOGNAME HOME',
].join('\n');

/**
 * Loads the login environment (HOME, PATH etc.) like `sh -l`, but without its output: Proxmox community-script
 * containers print a banner from `/etc/profile.d` (with `echo -e`, shown as "-e …" by dash) on every login shell.
 */
const QUIET_PROFILE = `${LOGIN_ENV}\n{ if [ -r /etc/profile ]; then . /etc/profile; fi; if [ -r "$HOME/.profile" ]; then . "$HOME/.profile"; fi; } </dev/null >/dev/null 2>&1`;

/** Directory on the node holding the output and exit code of detached commands (removed after reading). */
export const DETACHED_DIR = '/var/tmp/releasewatcher';

/** Steps of an update that run detached on the node. */
export type DetachedStep = 'backup' | 'update' | 'restart';

/** Name of the transient systemd unit (and its directory) of one detached step. */
export const detachedUnit = (runId: number, step: DetachedStep): string => `releasewatcher-run-${runId}-${step}`;

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

/**
 * Node command that starts `command` (a node command such as `pct exec …` or `vzdump …`) as a transient systemd unit,
 * detached from the SSH session: it keeps running when the connection drops or ReleaseWatcher restarts, and
 * {@link detachedFollowCommand} reads its output (again, after a reconnect). Output goes to `<dir>/log`, the exit
 * code to `<dir>/rc`. With `tty` the command runs in a pseudo-terminal (`script` from util-linux) for interactive
 * scripts that write to /dev/tty. systemd stops it after `timeoutSeconds`. Directories older than a week are pruned.
 * A machine without systemd (e.g. an Alpine server with OpenRC) starts it in a session of its own (`setsid`) under
 * a small supervisor whose process ID goes to `<dir>/pid`: like systemd it stops the whole process group after
 * `timeoutSeconds` and, when the command has finished, whatever it left running.
 */
export function detachedStartCommand(
  unit: string,
  command: string,
  options: { tty: boolean; timeoutSeconds: number },
): string {
  const dir = `${DETACHED_DIR}/${unit}`;
  const seconds = Math.max(1, Math.round(options.timeoutSeconds));
  const run = options.tty ? `script -qefc 'sh ${dir}/command' /dev/null` : `sh ${dir}/command`;
  const wrapper = [`${run} </dev/null >${dir}/log 2>&1`, `echo $? >${dir}/rc.tmp && mv ${dir}/rc.tmp ${dir}/rc`].join(
    '\n',
  );
  // `$$` is the supervisor, the leader of the process group setsid created.
  const supervisor = [
    `/bin/sh ${dir}/run &`,
    'r=$!',
    `(sleep ${seconds}; kill -TERM -$$) 2>/dev/null &`,
    'wait "$r"',
    'kill -TERM -$$ 2>/dev/null',
  ].join('\n');
  return [
    `# releasewatcher detached ${unit}`,
    `find ${DETACHED_DIR} -mindepth 1 -maxdepth 1 -mtime +7 -exec rm -rf {} + 2>/dev/null`,
    `mkdir -p ${dir} && : >${dir}/log && rm -f ${dir}/rc || exit $?`,
    `printf %s '${base64(command)}' | base64 -d >${dir}/command || exit $?`,
    `printf %s '${base64(wrapper)}' | base64 -d >${dir}/run || exit $?`,
    `if [ -d /run/systemd/system ]; then`,
    `  systemd-run --quiet --collect --unit=${unit} -p RuntimeMaxSec=${seconds} /bin/sh ${dir}/run`,
    `else`,
    `  printf %s '${base64(supervisor)}' | base64 -d >${dir}/supervise || exit $?`,
    `  setsid /bin/sh ${dir}/supervise </dev/null >/dev/null 2>&1 &`,
    `  echo $! >${dir}/pid`,
    `fi`,
  ].join('\n');
}

/**
 * Node command printing the whole output of a detached unit – live until it finishes – followed by a
 * `<token> exit <code>` line (`exit lost` when it ended without an exit code, e.g. stopped by its timeout;
 * `<token> missing` when its directory does not exist).
 */
export function detachedFollowCommand(unit: string, token: string): string {
  const dir = `${DETACHED_DIR}/${unit}`;
  return [
    `# releasewatcher follow ${unit}`,
    `[ -d ${dir} ] || { printf '\\n%s missing\\n' '${token}'; exit 0; }`,
    `pid=$(systemctl show -p MainPID --value ${unit} 2>/dev/null)`,
    // Started without systemd: the process ID from the pid file, while the process runs.
    `if [ "\${pid:-0}" = 0 ] && [ -f ${dir}/pid ]; then pid=$(cat ${dir}/pid); kill -0 "$pid" 2>/dev/null || pid=0; fi`,
    `if [ "\${pid:-0}" = 0 ]; then cat ${dir}/log`,
    `elif tail --pid=1 -c 0 /dev/null >/dev/null 2>&1; then tail -c +1 -f --pid="$pid" ${dir}/log`,
    // BusyBox tail cannot follow until a process ends: wait for it, then print the whole output.
    `else while kill -0 "$pid" 2>/dev/null; do sleep 1; done; cat ${dir}/log; fi`,
    `if [ -f ${dir}/rc ]; then printf '\\n%s exit %s\\n' '${token}' "$(cat ${dir}/rc)"; else printf '\\n%s exit lost\\n' '${token}'; fi`,
  ].join('\n');
}

/**
 * Node command stopping a detached unit (e.g. one stuck at an interactive prompt); its output stays readable. Without
 * systemd the session started by `setsid` is stopped (its whole process group).
 */
export const detachedStopCommand = (unit: string): string =>
  `# releasewatcher stop ${unit}\nsystemctl stop ${unit} 2>/dev/null\n` +
  `if [ -f ${DETACHED_DIR}/${unit}/pid ]; then kill -TERM "-$(cat ${DETACHED_DIR}/${unit}/pid)" 2>/dev/null; fi\ntrue`;

/**
 * Environment set before every application update command so that scripts take their non-interactive path:
 * Proxmox VE Helper Scripts (community-scripts) skip their "Silent / Verbose / Cancel" menu when `PHS_SILENT=1`
 * (note the spelling: Proxmox Helper Scripts), and apt/debconf do not ask questions.
 */
export const NON_INTERACTIVE_ENV = 'export PHS_SILENT=1 DEBIAN_FRONTEND=noninteractive';

/** Script running an application update command non-interactively (see {@link NON_INTERACTIVE_ENV}). */
export const appUpdateScript = (command: string): string => `${NON_INTERACTIVE_ENV}\n${command}`;

/**
 * Removes terminal escape sequences (colours, cursor movement, charset switches – `Bun.stripANSI`) and the shift
 * in/out characters of line-drawing charsets from command output.
 */
export function stripTerminalCodes(text: string): string {
  // eslint-disable-next-line no-control-regex -- these control characters are what it removes
  return Bun.stripANSI(text).replace(/[\x0e\x0f]/g, '');
}

/** Number of characters at the end of the output that {@link detectInteractivePrompt} looks at. */
export const PROMPT_TAIL_LENGTH = 4000;

/**
 * Recognises output that ends at a prompt waiting for input: a whiptail/dialog screen (buttons like `<Ok>`), a
 * yes/no question (`[Y/n]`, `(y/N)`), a dpkg config-file question (`[default=N] ?`) or "Press Enter". Returns a short
 * description of the prompt, or null. Only meaningful when the output has not changed for a while.
 */
export function detectInteractivePrompt(output: string): string | null {
  const text = stripTerminalCodes(output.slice(-PROMPT_TAIL_LENGTH));
  if (/<\s*(?:Ok|Yes|No|Cancel|Exit[- ]Script)\s*>/i.test(text)) {
    return 'an interactive menu (whiptail/dialog)';
  }
  const end =
    text
      .replace(/\s+$/, '')
      .split(/[\r\n]/)
      .at(-1) ?? '';
  if (/[[(]\s*y(?:es)?\s*\/\s*n(?:o)?\s*[\])]\s*[:?]?$/i.test(end) || /\[default=\w+\]\s*\?$/i.test(end)) {
    return `a question waiting for an answer ("${end.trim().slice(-120)}")`;
  }
  if (/press (?:enter|return|any key)/i.test(end)) {
    return `a prompt waiting for a key press ("${end.trim().slice(-120)}")`;
  }
  return null;
}

/** Node command removing the files of a finished detached unit. */
export const detachedCleanupCommand = (unit: string): string =>
  `# releasewatcher cleanup ${unit}\nrm -rf ${DETACHED_DIR}/${unit}`;

export interface DetachedOutput {
  /** `incomplete` = the connection ended before the end marker (reconnect and read again). */
  state: 'finished' | 'lost' | 'missing' | 'incomplete';
  exitCode: number | null;
  /** Output of the command, without the end marker. */
  output: string;
}

/** Splits the output of {@link detachedFollowCommand} into the command output and its result. */
export function parseDetachedOutput(output: string, token: string): DetachedOutput {
  const at = output.lastIndexOf(`\n${token} `);
  if (at === -1) {
    return { state: 'incomplete', exitCode: null, output };
  }
  const text = output.slice(0, at);
  const marker = output.slice(at + token.length + 2).trim();
  if (marker.startsWith('missing')) {
    return { state: 'missing', exitCode: null, output: text };
  }
  const code = marker.match(/^exit (-?\d+)/)?.[1];
  return code === undefined
    ? { state: 'lost', exitCode: null, output: text }
    : { state: 'finished', exitCode: Number(code), output: text };
}

/** CPU cores and memory of a container (`pct config`); null = not set (all host cores / Proxmox default). */
export interface ContainerResources {
  cores: number | null;
  memoryMb: number | null;
}

/** Values to set with `pct set` – null removes the option (back to the Proxmox default). */
export type ResourceChange = Partial<ContainerResources>;

export const MIN_UPDATE_CORES = 1;
export const MAX_UPDATE_CORES = 512;
export const MIN_UPDATE_MEMORY_MB = 64;
export const MAX_UPDATE_MEMORY_MB = 4 * 1024 * 1024;
/** Memory of a container whose config has no `memory` line (Proxmox default). */
const DEFAULT_MEMORY_MB = 512;

/** Reads `cores` and `memory` from `pct config <vmid>`. */
export function parsePctResources(config: string): ContainerResources {
  const value = (key: string): number | null => {
    const match = config.match(new RegExp(`^${key}:\\s*(\\d+)\\s*$`, 'm'));
    return match ? Number(match[1]) : null;
  };
  return { cores: value('cores'), memoryMb: value('memory') };
}

/**
 * What to change for an update and how to undo it. Resources are only raised, never lowered: a container without a
 * core limit already uses all cores. Returns null when nothing has to change.
 */
export function planResourceRaise(
  current: ContainerResources,
  wanted: ContainerResources,
): { raise: ResourceChange; restore: ResourceChange } | null {
  const raise: ResourceChange = {};
  const restore: ResourceChange = {};
  if (wanted.cores !== null && current.cores !== null && current.cores < wanted.cores) {
    raise.cores = wanted.cores;
    restore.cores = current.cores;
  }
  if (wanted.memoryMb !== null && (current.memoryMb ?? DEFAULT_MEMORY_MB) < wanted.memoryMb) {
    raise.memoryMb = wanted.memoryMb;
    restore.memoryMb = current.memoryMb;
  }
  return Object.keys(raise).length > 0 ? { raise, restore } : null;
}

/** `pct set` command applying a {@link ResourceChange} (works while the container runs). */
export function pctSetResourcesCommand(vmid: number, change: ResourceChange): string {
  const args: string[] = [];
  const remove: string[] = [];
  const add = (option: string, value: number | null | undefined) => {
    if (value === undefined) return;
    if (value === null) remove.push(option);
    else args.push(`--${option} ${Math.round(value)}`);
  };
  add('cores', change.cores);
  add('memory', change.memoryMb);
  if (remove.length > 0) {
    args.push(`--delete ${remove.join(',')}`);
  }
  return `pct set ${vmid} ${args.join(' ')}`;
}

/** Human-readable description of a {@link ResourceChange} for run logs. */
export function describeResources(change: ResourceChange): string {
  const parts: string[] = [];
  if (change.cores !== undefined) parts.push(change.cores === null ? 'cores: unlimited' : `${change.cores} cores`);
  if (change.memoryMb !== undefined)
    parts.push(change.memoryMb === null ? 'memory: default' : `${change.memoryMb} MiB memory`);
  return parts.join(', ');
}

/** Proxmox storage ID (`pvesm` naming rules). */
export const STORAGE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;

/** A storage on the node that accepts backups (`pvesm status --content backup`). */
export interface BackupStorage {
  name: string;
  type: string;
  status: string;
  /** Free space in bytes, when reported. */
  availableBytes: number | null;
}

/** Parses `pvesm status` (Name, Type, Status, Total, Used, Available in KiB, %). */
export function parsePvesmStatus(output: string): BackupStorage[] {
  const storages: BackupStorage[] = [];
  for (const line of output.split('\n')) {
    const [name, type, status, , , available] = line.trim().split(/\s+/);
    if (!name || !type || !status || name === 'Name' || !STORAGE_ID_PATTERN.test(name)) {
      continue;
    }
    const kib = Number(available);
    storages.push({ name, type, status, availableBytes: Number.isFinite(kib) && available ? kib * 1024 : null });
  }
  return storages;
}

/** Seconds to wait for a default route after `pct start` (services need the network, e.g. apt). */
export const START_NETWORK_WAIT_SECONDS = 60;
/** Seconds to wait for the QEMU guest agent after `qm start` (a virtual machine boots longer than a container). */
export const START_AGENT_WAIT_SECONDS = 180;
/** Seconds `pct shutdown` / `qm shutdown` waits for a clean shutdown before the guest is stopped forcibly. */
export const SHUTDOWN_TIMEOUT_SECONDS = 120;

/** A guest addressed by node commands. */
export type GuestTarget = { kind: GuestKind; vmid: number };

/** Seconds {@link waitUntilReadyLines} may wait for a guest. */
export const readyWaitSeconds = (target: GuestTarget): number =>
  target.kind === 'vm' ? START_AGENT_WAIT_SECONDS : START_NETWORK_WAIT_SECONDS;

/**
 * Waits until a running guest can run commands: a container until it has a default route (read from /proc, so no
 * tools are needed inside), a virtual machine until its guest agent answers. Without it after the wait it continues
 * anyway – the following commands report their errors.
 */
function waitUntilReadyLines(target: GuestTarget): string[] {
  const seconds = readyWaitSeconds(target);
  const probe =
    target.kind === 'vm'
      ? `qm agent ${target.vmid} ping >/dev/null 2>&1`
      : `pct exec ${target.vmid} -- sh -c ${shQuote(`awk '$2 == "00000000" { found = 1 } END { exit !found }' /proc/net/route`)} >/dev/null 2>&1`;
  const what = target.kind === 'vm' ? 'No answer from the QEMU guest agent' : 'No network';
  return [
    `for i in $(seq 1 ${seconds}); do`,
    `  ${probe} && exit 0`,
    `  sleep 1`,
    `done`,
    `echo '${what} after ${seconds} s – continuing anyway.'`,
  ];
}

/** Starts a stopped guest and waits until it is ready. */
export const startGuestCommand = (target: GuestTarget): string =>
  [`${guestCli(target.kind)} start ${target.vmid} || exit $?`, ...waitUntilReadyLines(target)].join('\n');

/** Shuts a guest down cleanly, stopping it forcibly after {@link SHUTDOWN_TIMEOUT_SECONDS}. */
export const shutdownGuestCommand = (target: GuestTarget): string =>
  `${guestCli(target.kind)} shutdown ${target.vmid} --timeout ${SHUTDOWN_TIMEOUT_SECONDS} --forceStop 1`;

/**
 * Restarts a running guest (clean shutdown, stopped forcibly after {@link SHUTDOWN_TIMEOUT_SECONDS}) and waits
 * until it is ready again.
 */
export const restartGuestCommand = (target: GuestTarget): string =>
  [
    `${guestCli(target.kind)} reboot ${target.vmid} --timeout ${SHUTDOWN_TIMEOUT_SECONDS} || exit $?`,
    ...waitUntilReadyLines(target),
  ].join('\n');

/** Seconds between scheduling a restart of the Proxmox host and the restart itself. */
export const NODE_RESTART_DELAY_SECONDS = 15;

/**
 * Schedules a restart of the Proxmox host as a transient systemd timer, so the SSH command returns before the
 * connection drops (ReleaseWatcher may itself run in a container on this node). Fails when one is already scheduled.
 */
export const NODE_RESTART_COMMAND =
  `systemd-run --quiet --unit=releasewatcher-host-restart --on-active=${NODE_RESTART_DELAY_SECONDS} ` +
  '--timer-property=AccuracySec=1s systemctl reboot';

/**
 * Schedules a restart of a server: like {@link NODE_RESTART_COMMAND} with systemd, otherwise (e.g. Alpine with OpenRC)
 * `reboot` after the same delay in a session of its own.
 */
export const MACHINE_RESTART_COMMAND = [
  'if [ -d /run/systemd/system ]; then',
  `  ${NODE_RESTART_COMMAND}`,
  'else',
  `  setsid sh -c 'sleep ${NODE_RESTART_DELAY_SECONDS}; reboot' </dev/null >/dev/null 2>&1 &`,
  'fi',
].join('\n');

/** The command scheduling the restart of a target that restarts itself (`restart: 'machine'`). */
export const machineRestartCommand = (kind: TargetKind): string =>
  kind === 'node' ? NODE_RESTART_COMMAND : MACHINE_RESTART_COMMAND;

/**
 * Node command backing up a guest with vzdump (snapshot mode – vzdump falls back to suspend mode when the
 * volumes cannot be snapshotted). zstd compression except on Proxmox Backup Server, which compresses itself.
 * Retention follows the prune settings of the storage.
 */
export function vzdumpCommand(vmid: number, storage: string, note: string): string {
  const id = shQuote(storage);
  return [
    `if pvesm status --storage ${id} 2>/dev/null | awk 'NR > 1 { print $2 }' | grep -qx pbs; then compress=''; else compress='--compress zstd'; fi`,
    `vzdump ${vmid} --storage ${id} --mode snapshot $compress --notes-template ${shQuote(note)}`,
  ].join('\n');
}

/** A container or virtual machine found on the node. */
export interface DiscoveredContainer {
  kind: GuestKind;
  vmid: number;
  status: string;
  name: string;
}

/** Parses the table printed by `pct list` (VMID, Status, optional Lock, Name). */
export function parsePctList(output: string): DiscoveredContainer[] {
  const result: DiscoveredContainer[] = [];
  for (const line of output.split('\n')) {
    const tokens = line.trim().split(/\s+/);
    const vmid = Number(tokens[0]);
    if (!/^\d+$/.test(tokens[0] ?? '') || !Number.isSafeInteger(vmid) || tokens.length < 2) {
      continue; // header or noise
    }
    result.push({ kind: 'lxc', vmid, status: tokens[1]!, name: tokens.length >= 3 ? tokens.at(-1)! : `CT ${vmid}` });
  }
  return result;
}

/** Parses the table printed by `qm list` (VMID, Name, Status, Mem, Bootdisk, PID). */
export function parseQmList(output: string): DiscoveredContainer[] {
  const result: DiscoveredContainer[] = [];
  for (const line of output.split('\n')) {
    const [id, name, status] = line.trim().split(/\s+/);
    const vmid = Number(id);
    if (!/^\d+$/.test(id ?? '') || !Number.isSafeInteger(vmid) || !name || !status) {
      continue; // header or noise
    }
    result.push({ kind: 'vm', vmid, status, name });
  }
  return result;
}

/** Marker between the `pct list` and `qm list` output of {@link DISCOVER_COMMAND}. */
const QM_LIST_MARKER = '---releasewatcher-qm---';

/** Lists containers and virtual machines with one SSH connection. */
export const DISCOVER_COMMAND = `pct list || exit $?\necho '${QM_LIST_MARKER}'\nqm list`;

/** Parses the output of {@link DISCOVER_COMMAND}: containers first, then virtual machines, by VMID. */
export function parseDiscoverOutput(output: string): DiscoveredContainer[] {
  const at = output.indexOf(QM_LIST_MARKER);
  const pct = at === -1 ? output : output.slice(0, at);
  const qm = at === -1 ? '' : output.slice(at + QM_LIST_MARKER.length);
  return [...parsePctList(pct), ...parseQmList(qm)].toSorted((a, b) => a.vmid - b.vmid);
}

/** Parses `pct status <vmid>` ("status: running"). */
export const parsePctStatus = (output: string): string | null => output.match(/status:\s*(\S+)/)?.[1] ?? null;

export const PACKAGE_MANAGERS = ['apt', 'dnf', 'yum', 'zypper', 'apk', 'pacman'] as const;
/**
 * Package manager of a target's system: `apt` (Debian, Ubuntu, Proxmox VE), `dnf` / `yum` (Fedora, RHEL, Rocky,
 * AlmaLinux, CentOS), `zypper` (openSUSE, SLES), `apk` (Alpine) or `pacman` (Arch).
 */
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];
export const isPackageManager = (value: unknown): value is PackageManager =>
  (PACKAGE_MANAGERS as readonly unknown[]).includes(value);

/** Name of the system packages of a target in labels: the package manager, or "System packages" before a check. */
export const packageManagerLabel = (manager: PackageManager | null): string => manager ?? 'System packages';

/**
 * Marker separating the noise of refreshing the package lists from the list itself; the check prints it followed by
 * the package manager (`<marker> apt`). dnf/yum print a second one (`<marker> installed`) before the installed versions,
 * apt one (`<marker> automatic`) before the packages unattended-upgrades will install.
 */
export const PACKAGE_LIST_MARKER = '---releasewatcher-packages---';

const NO_PACKAGE_MANAGER =
  'echo "No supported package manager found (apt, dnf, yum, zypper, apk or pacman)" >&2; exit 127';

/** Sets `dup` on openSUSE Tumbleweed and Slowroll, which are upgraded with `zypper dup` instead of `zypper update`. */
const ZYPPER_DUP = `dup=; case "$(. /etc/os-release 2>/dev/null; echo "$ID")" in *tumbleweed*|*slowroll*) dup=--dup ;; esac`;

/**
 * Lists the pending packages unattended-upgrades will install (`name version`) after an `automatic` marker – only when
 * its periodic run is on. Its own code decides (allowed origins, blacklist, holds, dependencies) without downloading or
 * locking anything; when that fails nothing is listed, so every package is reported. `-B` keeps Python from writing a
 * bytecode file to /usr/bin.
 */
const UNATTENDED_UPGRADES_CHECK = String.raw`rw_uu() {
  command -v unattended-upgrade >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1 || return 0
  enable=1; interval=0
  eval "$(apt-config shell enable APT::Periodic::Enable interval APT::Periodic::Unattended-Upgrade)"
  case "$enable" in 0) return 0 ;; esac
  case "$interval" in ''|0) return 0 ;; esac
  if [ -d /run/systemd/system ] && ! systemctl -q is-active apt-daily-upgrade.timer; then return 0; fi
  echo '${PACKAGE_LIST_MARKER} automatic'
  python3 -IB - 2>/dev/null <<'RW_PY'
import importlib.machinery, importlib.util, types
loader = importlib.machinery.SourceFileLoader("rw_uu", "/usr/bin/unattended-upgrade")
uu = importlib.util.module_from_spec(importlib.util.spec_from_loader("rw_uu", loader))
loader.exec_module(uu)
getattr(uu, "init_distro_info", lambda: None)()  # older versions do it on import
cache = uu.UnattendedUpgradesCache(rootdir="/")
for pkg in uu.calculate_upgradable_pkgs(cache, types.SimpleNamespace(debug=False)):
    allowed = uu.ver_in_allowed_origin(pkg, cache.allowed_origins)
    print(pkg.shortname, min(allowed, pkg.candidate).version)
RW_PY
}`;

/**
 * Finds the package manager, refreshes its package lists and prints the upgradable packages after
 * {@link PACKAGE_LIST_MARKER} ({@link parsePackageCheck}). pacman refreshes a copy of its databases (like
 * `checkupdates`), so the check never leaves the system in a partial upgrade.
 */
export const PACKAGES_CHECK_SCRIPT = String.raw`export LC_ALL=C
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update
  echo '${PACKAGE_LIST_MARKER} apt'
  list=$(apt list --upgradable 2>/dev/null) || exit $?
  printf '%s\n' "$list"
  ${UNATTENDED_UPGRADES_CHECK}
  case "$list" in *'[upgradable from'*) rw_uu ;; esac
  true
elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
  if command -v dnf >/dev/null 2>&1; then pm=dnf; refresh=--refresh; else pm=yum; refresh=; fi
  list=$($pm -q $refresh check-update); rc=$?
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 100 ]; then exit "$rc"; fi
  echo "${PACKAGE_LIST_MARKER} $pm"
  printf '%s\n' "$list"
  echo '${PACKAGE_LIST_MARKER} installed'
  printf '%s\n' "$list" | awk 'NF == 3 && index($1, ".") > 1 { print $1 }' |
    xargs -r rpm -q --qf '%{NAME}.%{ARCH} %|EPOCH?{%{EPOCH}:}:{}|%{VERSION}-%{RELEASE}\n' 2>/dev/null
  true
elif command -v zypper >/dev/null 2>&1; then
  zypper -n -q refresh >/dev/null || exit $?
  ${ZYPPER_DUP}
  echo '${PACKAGE_LIST_MARKER} zypper'
  if [ -n "$dup" ]; then zypper -n -q list-updates --all; else zypper -n -q list-updates; fi
elif command -v apk >/dev/null 2>&1; then
  apk -q update >/dev/null || exit $?
  echo '${PACKAGE_LIST_MARKER} apk'
  apk version -l '<'
elif command -v pacman >/dev/null 2>&1; then
  db=$(mktemp -d) || exit $?
  mkdir -p "$db/sync" && ln -s /var/lib/pacman/local "$db/local" && cp -p /var/lib/pacman/sync/*.db "$db/sync/" 2>/dev/null
  pacman -Sy --dbpath "$db" --logfile /dev/null >/dev/null; rc=$?
  if [ "$rc" -ne 0 ]; then rm -rf "$db"; exit "$rc"; fi
  echo '${PACKAGE_LIST_MARKER} pacman'
  pacman -Qu --dbpath "$db" 2>/dev/null
  rm -rf "$db"
  true
else
  ${NO_PACKAGE_MANAGER}
fi`;

/**
 * Upgrade of the Proxmox host. Proxmox VE must be upgraded with `dist-upgrade` (= `full-upgrade`): a plain
 * `upgrade` holds back packages with new dependencies and can leave PVE half-upgraded.
 */
export const NODE_APT_UPGRADE_SCRIPT = [
  'export DEBIAN_FRONTEND=noninteractive',
  'apt-get update',
  'apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold dist-upgrade',
  'apt-get -y autoremove',
].join(' && ');

/** Prints `file [packages…]` when a package asked for a restart (`/var/run/reboot-required`, Debian/Ubuntu). */
const REBOOT_REQUIRED_FILE_CHECK = String.raw`if [ -f /var/run/reboot-required ]; then
  if [ -s /var/run/reboot-required.pkgs ]; then echo "file $(sort -u /var/run/reboot-required.pkgs | tr '\n' ' ')"; else echo file; fi
fi`;

/**
 * Restart check inside a container: the reboot-required file and processes that still use executables or libraries
 * an upgrade replaced (`(deleted)` mappings, like `needrestart`), printed as `stale <process name>`. Always exits 0.
 */
const STALE_PROCESSES_CHECK = String.raw`for d in /proc/[0-9]*; do
  if grep -qE ' /(usr/)?(s?bin|lib(exec|32|64|x32)?)/[^ ]* \(deleted\)$' "$d/maps" 2>/dev/null; then
    echo "stale $(cat "$d/comm" 2>/dev/null)"
  fi
done | sort -u`;

/**
 * Prints `kernel <running> <newest>` when a newer kernel than the running one is installed in /boot. Only kernels
 * named by their version count – Alpine (`vmlinuz-lts`) and Arch (`vmlinuz-linux`) name the file by flavour, Fedora
 * adds a rescue kernel (`vmlinuz-0-rescue-…`).
 */
const KERNEL_CHECK = String.raw`running=$(uname -r)
newest=$(ls -1 /boot/vmlinuz-* 2>/dev/null | sed 's|^/boot/vmlinuz-||' | grep '^[0-9]' | grep -v rescue | sort -V | tail -n 1)
if [ -n "$newest" ] && [ "$newest" != "$running" ]; then echo "kernel $running $newest"; fi`;

export const RESTART_CHECK_SCRIPT = `${REBOOT_REQUIRED_FILE_CHECK}\n${STALE_PROCESSES_CHECK}\ntrue`;

/** Restart check inside a virtual machine: like a container, plus a newer installed kernel. Always exits 0. */
export const VM_RESTART_CHECK_SCRIPT = `${REBOOT_REQUIRED_FILE_CHECK}\n${KERNEL_CHECK}\n${STALE_PROCESSES_CHECK}\ntrue`;

/**
 * Restart check of the Proxmox host: the reboot-required file and an installed kernel newer than the running one.
 * Processes using replaced files are not reported – on the host the running guests keep such files open until they
 * restart themselves. Always exits 0.
 */
export const NODE_RESTART_CHECK_SCRIPT = `${REBOOT_REQUIRED_FILE_CHECK}\n${KERNEL_CHECK}\ntrue`;

/** The restart check script for a target. */
export const restartCheckScript = (kind: TargetKind): string =>
  kind === 'node'
    ? NODE_RESTART_CHECK_SCRIPT
    : kind === 'vm' || kind === 'server'
      ? VM_RESTART_CHECK_SCRIPT
      : RESTART_CHECK_SCRIPT;

/** Process names listed in a restart reason before the rest is summarised as "and N more". */
const MAX_STALE_NAMES = 8;

/** Turns the output of {@link RESTART_CHECK_SCRIPT} / {@link NODE_RESTART_CHECK_SCRIPT} into readable reasons. */
export function parseRestartCheck(output: string): string[] {
  const reasons: string[] = [];
  const stale = new Set<string>();
  for (const line of output.split('\n')) {
    const [type, ...rest] = line.trim().split(/\s+/);
    if (type === 'file') {
      const packages = [...new Set(rest)];
      reasons.push(
        packages.length > 0
          ? `Requested by ${packages.length === 1 ? 'package' : 'packages'} ${packages.join(', ')}`
          : 'Requested by an upgraded package',
      );
    } else if (type === 'kernel' && rest.length >= 2) {
      reasons.push(`Kernel ${rest[1]} is installed, ${rest[0]} is running`);
    } else if (type === 'stale' && rest.length > 0) {
      stale.add(rest.join(' '));
    }
  }
  if (stale.size > 0) {
    const names = [...stale].toSorted();
    const more = names.length > MAX_STALE_NAMES ? ` and ${names.length - MAX_STALE_NAMES} more` : '';
    reasons.push(`Processes use upgraded files: ${names.slice(0, MAX_STALE_NAMES).join(', ')}${more}`);
  }
  return reasons;
}

/** Operating system of a target, read from `/etc/os-release` by the last check. */
export interface OsRelease {
  /** `ID`: debian, ubuntu, alpine, haos… */
  id: string | null;
  /** `NAME`: "Debian GNU/Linux". */
  name: string | null;
  /** `VERSION_ID`: "12", "24.04"; null on Debian testing/unstable. */
  versionId: string | null;
  /** Point release of Debian from `/etc/debian_version` ("12.8"); null elsewhere. */
  pointVersion: string | null;
  /** `VERSION_CODENAME`: "bookworm". */
  codename: string | null;
  /** `PRETTY_NAME`: "Debian GNU/Linux 12 (bookworm)". */
  prettyName: string | null;
  /** Proxmox VE version from `pveversion` ("9.1.1"); only on a Proxmox node. */
  proxmoxVersion: string | null;
}

/** Prefix of the extra lines {@link OS_CHECK_SCRIPT} prints after the os-release file. */
const OS_EXTRA_PREFIX = 'RW_';

/**
 * Prints the os-release file (`/etc/os-release`, else `/usr/lib/os-release`), the Debian point release and – on a
 * Proxmox node – `pveversion`. Exits 1 when there is no os-release file.
 */
export const OS_CHECK_SCRIPT = String.raw`cat /etc/os-release 2>/dev/null || cat /usr/lib/os-release 2>/dev/null || { echo "no os-release file" >&2; exit 1; }
if [ -r /etc/debian_version ]; then echo "${OS_EXTRA_PREFIX}DEBIAN_VERSION=$(head -n 1 /etc/debian_version)"; fi
if command -v pveversion >/dev/null 2>&1; then echo "${OS_EXTRA_PREFIX}PVE_VERSION=$(pveversion 2>/dev/null | head -n 1)"; fi
true`;

/** Value of an os-release line: unquoted, or in single/double quotes with `\` escapes (os-release(5)). */
function osReleaseValue(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1);
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([\\"$`])/g, '$1');
  }
  return value;
}

/** Parses the output of {@link OS_CHECK_SCRIPT}; null when it names no system at all. */
export function parseOsRelease(output: string): OsRelease | null {
  const values = new Map<string, string>();
  for (const line of output.split('\n')) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)=(.*)$/);
    if (match) {
      const value = osReleaseValue(match[2]!);
      if (value) {
        values.set(match[1]!, value);
      }
    }
  }
  const get = (key: string): string | null => values.get(key) ?? null;
  const id = get('ID');
  const versionId = get('VERSION_ID');
  // /etc/debian_version also exists on Ubuntu ("trixie/sid") and on Debian testing – use it only when it is a point
  // release of the Debian version os-release names.
  const debianVersion = get(`${OS_EXTRA_PREFIX}DEBIAN_VERSION`);
  const pointVersion =
    id === 'debian' &&
    versionId &&
    debianVersion &&
    /^\d+(\.\d+)*$/.test(debianVersion) &&
    (debianVersion === versionId || debianVersion.startsWith(`${versionId}.`))
      ? debianVersion
      : null;
  const pve = get(`${OS_EXTRA_PREFIX}PVE_VERSION`)?.match(/pve-manager\/([^/\s]+)/)?.[1] ?? null;
  const os: OsRelease = {
    id,
    name: get('NAME'),
    versionId,
    pointVersion,
    codename: get('VERSION_CODENAME'),
    prettyName: get('PRETTY_NAME'),
    proxmoxVersion: pve,
  };
  return os.id || os.name || os.prettyName ? os : null;
}

/** Short name of a system: "Debian 12.8 (bookworm)", "Ubuntu 24.04.1 LTS", "Proxmox VE 9.1.1 · Debian 13.2 (trixie)". */
export function osLabel(os: OsRelease): string {
  const debian = os.id === 'debian' && (os.pointVersion ?? os.versionId);
  const system = debian
    ? `Debian ${debian}${os.codename ? ` (${os.codename})` : ''}`
    : (os.prettyName ?? ([os.name ?? os.id, os.versionId].filter(Boolean).join(' ') || 'Unknown system'));
  return os.proxmoxVersion ? `Proxmox VE ${os.proxmoxVersion} · ${system}` : system;
}

/** Human-readable name of a check/update target in logs and notifications. */
export const targetLabel = (c: Pick<Container, 'kind' | 'vmid' | 'name'>): string =>
  c.kind === 'node'
    ? 'the Proxmox host'
    : c.kind === 'vm'
      ? `VM ${c.vmid}`
      : c.kind === 'server'
        ? c.name
        : `CT ${c.vmid}`;

/** {@link targetLabel} at the start of a sentence ("The Proxmox host", "CT 101"); a server keeps its own name. */
export const targetTitle = (c: Pick<Container, 'kind' | 'vmid' | 'name'>): string => {
  const label = targetLabel(c);
  return c.kind === 'server' ? label : label.charAt(0).toUpperCase() + label.slice(1);
};

/**
 * Package upgrade run directly on a machine: apt `dist-upgrade` on a Proxmox node (required there), otherwise the
 * upgrade of the package manager found on the machine ({@link PACKAGES_UPGRADE_SCRIPT}).
 */
export const machinePackagesUpgradeScript = (kind: TargetKind): string =>
  kind === 'node' ? NODE_APT_UPGRADE_SCRIPT : PACKAGES_UPGRADE_SCRIPT;

export const APT_UPGRADE_SCRIPT = [
  'export DEBIAN_FRONTEND=noninteractive',
  'apt-get update',
  'apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade',
  'apt-get -y autoremove',
].join(' && ');

/**
 * Upgrades every package with the package manager found on the system, without questions: apt `upgrade` (as
 * {@link APT_UPGRADE_SCRIPT}), `dnf upgrade` / `yum update`, `zypper update` (`zypper dup` on Tumbleweed and
 * Slowroll), `apk upgrade` or `pacman -Syu` (keyrings first, so packages signed by new keys install on a system
 * that was not upgraded for a while). Prints the command before running it.
 */
export const PACKAGES_UPGRADE_SCRIPT = String.raw`run() { echo "\$ $*"; "$@"; }
if command -v apt-get >/dev/null 2>&1; then
  echo '$ apt-get update && apt-get upgrade && apt-get autoremove'
  ${APT_UPGRADE_SCRIPT}
elif command -v dnf >/dev/null 2>&1; then
  run dnf -y upgrade --refresh
elif command -v yum >/dev/null 2>&1; then
  run yum -y update
elif command -v zypper >/dev/null 2>&1; then
  ${ZYPPER_DUP}
  run zypper -n refresh && if [ -n "$dup" ]; then run zypper -n dup --auto-agree-with-licenses; else run zypper -n update --auto-agree-with-licenses; fi
elif command -v apk >/dev/null 2>&1; then
  run apk update && run apk upgrade
elif command -v pacman >/dev/null 2>&1; then
  keyrings=$(pacman -Qq 2>/dev/null | grep -- '-keyring$' | tr '\n' ' ')
  if [ -n "$keyrings" ]; then
    run pacman -Sy --needed --noconfirm $keyrings && run pacman -Su --noconfirm
  else
    run pacman -Syu --noconfirm
  fi
else
  ${NO_PACKAGE_MANAGER}
fi`;

const APT_LINE = /^([^\s/]+)\/\S+\s+(\S+)\s+\S+(?:\s+\[upgradable from:\s*([^\]\s]+)\])?/;

/** Parses `apt list --upgradable` (lines like `curl/stable 8.1 amd64 [upgradable from: 8.0]`). */
export function parseAptUpgradable(list: string): PackageUpdate[] {
  const packages: PackageUpdate[] = [];
  for (const line of list.split('\n')) {
    const match = line.trim().match(APT_LINE);
    if (match) {
      packages.push({ name: match[1]!, newVersion: match[2]!, currentVersion: match[3] ?? null });
    }
  }
  return packages;
}

/** Sections ending a `dnf check-update` list (obsoleted packages are upgraded together with their replacements). */
const RPM_LIST_END = /^(Obsoleting packages|Security:)/i;

/**
 * Parses `dnf check-update` / `yum check-update` (`name.arch  version  repository`; yum wraps long names onto their
 * own line) with the installed versions printed by `rpm -q` after the `installed` marker (`name.arch version`).
 */
export function parseRpmUpdates(list: string, installed: string): PackageUpdate[] {
  const current = new Map<string, string>();
  for (const line of installed.split('\n')) {
    const [nameArch, version, ...rest] = line.trim().split(/\s+/);
    if (nameArch && version && rest.length === 0) {
      current.set(nameArch, version);
    }
  }
  const packages: PackageUpdate[] = [];
  const lines = list.split('\n').map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    if (RPM_LIST_END.test(lines[i]!)) {
      break;
    }
    let tokens = lines[i]!.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) {
      const next = (lines[i + 1] ?? '').split(/\s+/).filter(Boolean);
      if (next.length === 2) {
        tokens = [tokens[0]!, ...next];
        i++;
      }
    }
    const [nameArch, version, repository] = tokens;
    const dot = nameArch?.lastIndexOf('.') ?? -1;
    if (tokens.length !== 3 || !nameArch || !version || !repository || dot < 1 || !/\d/.test(version)) {
      continue;
    }
    packages.push({ name: nameArch.slice(0, dot), newVersion: version, currentVersion: current.get(nameArch) ?? null });
  }
  return packages;
}

/**
 * Parses the table of `zypper list-updates` (`S | Repository | Name | Current Version | Available Version | Arch`);
 * the columns are found by their (English, `LC_ALL=C`) headings.
 */
export function parseZypperUpdates(list: string): PackageUpdate[] {
  const rows = list.split('\n').map((line) => line.split('|').map((cell) => cell.trim()));
  const header = rows.find((cells) => cells.includes('Name') && cells.includes('Available Version'));
  if (!header) {
    return [];
  }
  const column = (name: string) => header.indexOf(name);
  const [name, current, available] = [column('Name'), column('Current Version'), column('Available Version')];
  const packages: PackageUpdate[] = [];
  for (const cells of rows) {
    if (cells === header || cells.length !== header.length) {
      continue;
    }
    const pkg = cells[name];
    const newVersion = cells[available];
    if (pkg && newVersion && !/^-+$/.test(pkg)) {
      packages.push({ name: pkg, newVersion, currentVersion: (current === -1 ? null : cells[current]) || null });
    }
  }
  return packages;
}

const APK_LINE = /^(\S+?)-(\d[^-\s]*-r\d+)\s+<\s+(\S+)/;

/** Parses `apk version -l '<'` (lines like `busybox-1.36.1-r15   < 1.36.1-r16`). */
export function parseApkUpdates(list: string): PackageUpdate[] {
  const packages: PackageUpdate[] = [];
  for (const line of list.split('\n')) {
    const match = line.trim().match(APK_LINE);
    if (match) {
      packages.push({ name: match[1]!, currentVersion: match[2]!, newVersion: match[3]! });
    }
  }
  return packages;
}

const PACMAN_LINE = /^(\S+)\s+(\S+)\s+->\s+(\S+)/;

/** Parses `pacman -Qu` (lines like `linux 6.11.1.arch1-1 -> 6.11.2.arch1-1`). */
export function parsePacmanUpdates(list: string): PackageUpdate[] {
  const packages: PackageUpdate[] = [];
  for (const line of list.split('\n')) {
    const match = line.trim().match(PACMAN_LINE);
    if (match) {
      packages.push({ name: match[1]!, currentVersion: match[2]!, newVersion: match[3]! });
    }
  }
  return packages;
}

/** Result of {@link PACKAGES_CHECK_SCRIPT}. */
export interface PackageCheck {
  manager: PackageManager;
  packages: PackageUpdate[];
  /** Packages unattended-upgrades will install, as {@link packageKey}; missing when it is off or not installed. */
  automatic?: ReadonlySet<string>;
}

/** Identifies one version of a package ("curl 8.1"). */
export const packageKey = (p: Pick<PackageUpdate, 'name' | 'newVersion'>): string => `${p.name} ${p.newVersion}`;

/** unattended-upgrades runs daily; an update it has not installed after this time is reported (it failed or is held back). */
export const AUTOMATIC_UPDATE_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

/** Marks the packages unattended-upgrades will install, keeping since when each version has been pending. */
export function markAutomatic(check: PackageCheck, previous: readonly PackageUpdate[], now: Date): PackageUpdate[] {
  const since = new Map(previous.map((p) => [packageKey(p), p.automaticSince]));
  return check.packages.map((p) =>
    check.automatic?.has(packageKey(p)) ? { ...p, automaticSince: since.get(packageKey(p)) ?? now.toISOString() } : p,
  );
}

/** Packages worth a notification: all except those unattended-upgrades is still expected to install. */
export const packagesToReport = (packages: readonly PackageUpdate[], now: Date): PackageUpdate[] =>
  packages.filter(
    (p) => !p.automaticSince || now.getTime() - Date.parse(p.automaticSince) >= AUTOMATIC_UPDATE_GRACE_MS,
  );

/**
 * Parses the output of {@link PACKAGES_CHECK_SCRIPT}: the package manager named by the marker line and its
 * upgradable packages. Null when the output has no marker (the script did not get that far).
 */
export function parsePackageCheck(output: string): PackageCheck | null {
  const markers = [...output.matchAll(new RegExp(`^${PACKAGE_LIST_MARKER} (\\S+)\\s*$`, 'gm'))];
  const first = markers[0];
  const manager = first?.[1];
  if (!first || !isPackageManager(manager)) {
    return null;
  }
  const start = first.index + first[0].length;
  const second = markers[1];
  const list = output.slice(start, second?.index ?? output.length);
  const rest = second ? output.slice(second.index + second[0].length) : '';
  const installed = second?.[1] === 'installed' ? rest : '';
  const automatic = second?.[1] === 'automatic' ? new Set(rest.split('\n').map((l) => l.trim())) : undefined;
  const packages =
    manager === 'apt'
      ? parseAptUpgradable(list)
      : manager === 'dnf' || manager === 'yum'
        ? parseRpmUpdates(list, installed)
        : manager === 'zypper'
          ? parseZypperUpdates(list)
          : manager === 'apk'
            ? parseApkUpdates(list)
            : parsePacmanUpdates(list);
  return automatic ? { manager, packages, automatic } : { manager, packages };
}

export const APP_STORES = ['flatpak', 'snap'] as const;
/** Application stores checked next to the system packages (only where they are installed). */
export type AppStore = (typeof APP_STORES)[number];
export const isAppStore = (value: unknown): value is AppStore => (APP_STORES as readonly unknown[]).includes(value);
export const APP_STORE_LABELS: Readonly<Record<AppStore, string>> = { flatpak: 'Flatpak', snap: 'Snap' };

/** Pending updates per application store installed on a target; a store that is missing is not installed there. */
export type AppStoreUpdates = Partial<Record<AppStore, PackageUpdate[]>>;

/** Run kind updating every application of a store. */
export const appStoreRunKind = (store: AppStore): 'flatpak-update' | 'snap-update' => `${store}-update`;

/** Marker lines of {@link APP_STORES_CHECK_SCRIPT}: `<marker> flatpak`, `<marker> flatpak-installed`, `<marker> flatpak-failed <rc>` … */
export const APP_STORE_MARKER = '---releasewatcher-store---';

/**
 * Lists the pending updates of Flatpak and Snap – each only when it is installed and works (snapd answers; it does
 * not in unprivileged containers) – followed by the installed versions. Flatpak reads the AppStream data first, which
 * holds the versions of the updates. Always exits 0; a failing listing is reported by a `failed` marker.
 */
export const APP_STORES_CHECK_SCRIPT = String.raw`export LC_ALL=C
if command -v flatpak >/dev/null 2>&1 && flatpak --version >/dev/null 2>&1; then
  flatpak update --appstream >/dev/null 2>&1
  echo '${APP_STORE_MARKER} flatpak'
  flatpak remote-ls --updates --columns=application,version,branch,commit,ref || echo "${APP_STORE_MARKER} flatpak-failed $?"
  echo '${APP_STORE_MARKER} flatpak-installed'
  flatpak list --columns=ref,version,active
fi
if command -v snap >/dev/null 2>&1 && snap list >/dev/null 2>&1; then
  echo '${APP_STORE_MARKER} snap'
  snap refresh --list 2>&1 || echo "${APP_STORE_MARKER} snap-failed $?"
  echo '${APP_STORE_MARKER} snap-installed'
  snap list
fi
true`;

/** Updates every installed application of a store without questions. */
export const APP_STORE_UPDATE_SCRIPTS: Readonly<Record<AppStore, string>> = {
  flatpak: "echo '$ flatpak update -y --noninteractive'\nflatpak update -y --noninteractive",
  snap: "echo '$ snap refresh'\nsnap refresh",
};

/** Shows a commit next to equal versions, so an update that only changes the build is visible. */
function withBuild(pkg: { current: string | null; currentBuild: string | null; next: string; nextBuild: string }) {
  if (pkg.current !== null && pkg.current === pkg.next && pkg.currentBuild !== pkg.nextBuild) {
    return {
      currentVersion: `${pkg.current} (${pkg.currentBuild ?? '?'})`,
      newVersion: `${pkg.next} (${pkg.nextBuild})`,
    };
  }
  return { currentVersion: pkg.current, newVersion: pkg.next };
}

/**
 * Parses `flatpak remote-ls --updates --columns=application,version,branch,commit,ref` with the installed refs from
 * `flatpak list --columns=ref,version,active` (tab-separated). Runtimes are named with their branch
 * (`org.gnome.Platform//51`); without a version (most runtimes) the commit stands for it.
 */
export function parseFlatpakUpdates(list: string, installed: string): PackageUpdate[] {
  const current = new Map<string, { version: string | null; commit: string | null }>();
  for (const line of installed.split('\n')) {
    const [ref, version, commit] = line.split('\t').map((c) => c.trim());
    if (ref?.includes('/')) {
      current.set(ref, { version: version || null, commit: commit || null });
    }
  }
  const packages: PackageUpdate[] = [];
  for (const line of list.split('\n')) {
    const [application, version, branch, commit, ref] = line.split('\t').map((c) => c.trim());
    if (!application || !ref || !commit || !ref.includes('/')) {
      continue;
    }
    const installedRef = ref.replace(/^(app|runtime)\//, '');
    const before = current.get(installedRef);
    const short = commit.slice(0, 12);
    packages.push({
      name: ref.startsWith('runtime/') && branch ? `${application}//${branch}` : application,
      ...withBuild({
        current: before ? (before.version ?? before.commit) : null,
        currentBuild: before?.commit ?? null,
        next: version || short,
        nextBuild: short,
      }),
    });
  }
  return packages;
}

/** Parses `snap refresh --list` (`Name Version Rev Size Publisher Notes`) with the installed versions from `snap list`. */
export function parseSnapUpdates(list: string, installed: string): PackageUpdate[] {
  const rows = (text: string) =>
    text
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .filter((cells) => cells.length >= 3 && cells[0] !== 'Name' && /^\d+$/.test(cells[2]!));
  const current = new Map(rows(installed).map(([name, version, rev]) => [name!, { version: version!, rev: rev! }]));
  return rows(list).map(([name, version, rev]) => {
    const before = current.get(name!);
    return {
      name: name!,
      ...withBuild({
        current: before?.version ?? null,
        currentBuild: before ? `rev ${before.rev}` : null,
        next: version!,
        nextBuild: `rev ${rev}`,
      }),
    };
  });
}

/** Result of {@link APP_STORES_CHECK_SCRIPT}: the stores found with their pending updates, and listings that failed. */
export interface AppStoreCheck {
  stores: AppStoreUpdates;
  /** Stores whose listing failed (their previous result is kept), with the output that explains why. */
  failed: Partial<Record<AppStore, string>>;
}

/** Parses the output of {@link APP_STORES_CHECK_SCRIPT}. */
export function parseAppStoreCheck(output: string): AppStoreCheck {
  const sections = new Map<string, string>();
  const markers = [...output.matchAll(new RegExp(`^${APP_STORE_MARKER} (\\S+)(?: (-?\\d+))?\\s*$`, 'gm'))];
  const failedCodes = new Map<string, string>();
  markers.forEach((marker, i) => {
    const end = markers[i + 1]?.index ?? output.length;
    const text = output.slice(marker.index + marker[0].length, end);
    if (marker[1]!.endsWith('-failed')) {
      failedCodes.set(marker[1]!.slice(0, -'-failed'.length), marker[2] ?? '1');
    } else {
      sections.set(marker[1]!, (sections.get(marker[1]!) ?? '') + text);
    }
  });
  const result: AppStoreCheck = { stores: {}, failed: {} };
  for (const store of APP_STORES) {
    const list = sections.get(store);
    if (list === undefined) {
      continue;
    }
    if (failedCodes.has(store)) {
      result.failed[store] = list.trim().slice(-500) || `exit code ${failedCodes.get(store)}`;
      continue;
    }
    const installed = sections.get(`${store}-installed`) ?? '';
    result.stores[store] =
      store === 'flatpak' ? parseFlatpakUpdates(list, installed) : parseSnapUpdates(list, installed);
  }
  return result;
}

/** First non-empty output line – how a version command reports its result. */
export function firstLine(output: string): string | null {
  const line = output
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ? line.slice(0, 200) : null;
}

/** Removes ANSI escape sequences and carriage-return redraws produced by interactive scripts. */
export function cleanOutput(text: string): string {
  return stripTerminalCodes(text)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.split('\r').filter(Boolean).at(-1) ?? '')
    .join('\n');
}

/** Unfinished line kept by {@link OutputCleaner} above which only its last redraw is kept. */
const MAX_PENDING_LINE = 16 * 1024;

/**
 * {@link cleanOutput} for output that arrives in chunks: a spinner redraws its line with `\r` across many chunks,
 * so lines are passed on only once they are complete (or at {@link flush}) – cleaning each chunk on its own would
 * keep one frame per chunk ("⠋ Working⠙ Working⠹ Working…").
 */
export class OutputCleaner {
  private pending = '';

  /** Adds raw output; returns the cleaned lines it completed (empty while the line is still being drawn). */
  push(raw: string): string {
    this.pending += raw;
    const end = this.pending.lastIndexOf('\n');
    if (end === -1) {
      if (this.pending.length > MAX_PENDING_LINE) {
        const redraw = this.pending.lastIndexOf('\r');
        if (redraw > 0) {
          this.pending = this.pending.slice(redraw);
        }
      }
      return '';
    }
    const complete = this.pending.slice(0, end + 1);
    this.pending = this.pending.slice(end + 1);
    return cleanOutput(complete);
  }

  /** Returns the cleaned rest of an unfinished line (end of the output). */
  flush(): string {
    const rest = cleanOutput(this.pending);
    this.pending = '';
    return rest;
  }
}

/** Fingerprint of everything worth reporting in a container; null when there is nothing. */
export function pendingSignature(
  container: Pick<Container, 'packageUpdates' | 'homeAssistant' | 'appStores'>,
  apps: readonly ContainerApp[],
  now: Date,
): string | null {
  const parts = [
    ...packagesToReport(container.packageUpdates, now).map((p) => `pkg:${p.name}=${p.newVersion}`),
    ...APP_STORES.flatMap((store) =>
      (container.appStores[store] ?? []).map((p) => `${store}:${p.name}=${p.newVersion}`),
    ),
    ...(container.homeAssistant?.updates ?? []).map((u) => `ha:${u.id}=${u.latestVersion}`),
    ...apps.filter((a) => appUpdateAvailable(a)).map((a) => `app:${a.id}=${a.latestVersion}`),
  ].toSorted();
  return parts.length > 0 ? parts.join('|') : null;
}

/** One command of a batched container check. */
export interface CheckStep {
  /** Section id in the output (letters, digits, `-`). */
  id: string;
  script: string;
  timeoutSeconds: number;
}

export interface StepResult {
  exitCode: number;
  output: string;
}

export interface CheckBatchResult {
  /** `pct status` / `qm status` result; null when the node was not reached. */
  status: StepResult | null;
  steps: Map<string, StepResult>;
  /** Why the steps did not run in a virtual machine (e.g. "QEMU guest agent is not running"); null otherwise. */
  guestError: string | null;
}

/** Random section marker – command output cannot fake it. */
export const newCheckToken = (): string => `@@RW-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}@@`;

/*
 * `pct status` and `pct exec` are Perl wrappers that take over a second each to start (they load the PVE modules),
 * while the LXC tools they call answer in milliseconds. Checks of containers therefore ask `lxc-info` and run
 * `lxc-attach` directly – exactly what `pct exec` runs (`--keep-env`, without the `SSL_CERT_*` variables PVE sets
 * for itself) – and fall back to `pct` when the LXC tools are missing or do not know the container (its error
 * message then explains why). `rw_lxc` remembers which way the status was read, so the steps use the same one.
 */
const lxcFastStatus = (vmid: number): string =>
  [
    `if command -v lxc-info >/dev/null 2>&1 && command -v lxc-attach >/dev/null 2>&1 && s=$(lxc-info -n ${vmid} -sH 2>/dev/null); then`,
    `  rc=0; rw_lxc=1; s="status: $(printf %s "$s" | tr '[:upper:]' '[:lower:]')"`,
    `else`,
    `  rw_lxc=; s=$(pct status ${vmid} 2>&1); rc=$?`,
    `fi`,
  ].join('\n');

const lxcFastExec = (vmid: number, command: string): string =>
  `if [ -n "$rw_lxc" ]; then (unset SSL_CERT_FILE SSL_CERT_DIR; exec lxc-attach -n ${vmid} --keep-env -- ${command}); ` +
  `else pct exec ${vmid} -- ${command}; fi`;

/** Extra seconds `qm guest exec` waits for a batched check beyond the sum of its step timeouts. */
const GUEST_CHECK_GRACE_SECONDS = 30;

/**
 * Builds a single node command that runs `pct status` / `qm status` and – only for a running guest – all `steps`
 * inside it with one `pct exec` / `qm guest exec` (one SSH connection). `target` null = the steps run on the node
 * itself. Containers are reached through the LXC tools directly when possible (see {@link lxcFastStatus}). Every step gets its own timeout (`timeout` from coreutils/busybox when available) and exit code; output
 * sections are delimited by `<token> begin <id>` / `<token> end <id> <exit code>` lines. The guest script travels
 * base64-encoded, so user commands are quoted only once.
 */
export function buildCheckScript(target: GuestTarget | null, steps: readonly CheckStep[], token: string): string {
  const node = [
    // null = the steps run on the node itself, which is running when this script runs at all.
    target === null
      ? `s='status: running'; rc=0`
      : target.kind === 'lxc'
        ? lxcFastStatus(target.vmid)
        : `s=$(${guestCli(target.kind)} status ${target.vmid} 2>&1); rc=$?`,
    `printf '%s begin status\n%s\n%s end status %s\n' '${token}' "$s" '${token}' "$rc"`,
  ];
  if (steps.length > 0) {
    const inner = [
      'rw_step() {',
      `  printf '%s begin %s\n' '${token}' "$1"`,
      '  if command -v timeout >/dev/null 2>&1; then timeout "$2" sh -c "$3" </dev/null 2>&1; else sh -c "$3" </dev/null 2>&1; fi',
      '  rc=$?',
      `  printf '\n%s end %s %s\n' '${token}' "$1" "$rc"`,
      '}',
      ...steps.map((s) => `rw_step ${s.id} ${Math.max(1, Math.round(s.timeoutSeconds))} ${shQuote(s.script)}`),
    ].join('\n');
    const encoded = Buffer.from(inner, 'utf8').toString('base64');
    const decoded = `"$(printf %s '${encoded}' | base64 -d)"`;
    if (target === null) {
      node.push(`sh -lc ${decoded}`);
    } else {
      const total =
        steps.reduce((sum, s) => sum + Math.max(1, Math.round(s.timeoutSeconds)), 0) + GUEST_CHECK_GRACE_SECONDS;
      const exec =
        target.kind === 'vm'
          ? `qm guest exec ${target.vmid} --timeout ${total} -- sh -lc ${decoded} 2>&1`
          : lxcFastExec(target.vmid, `sh -lc ${decoded}`);
      node.push(`case "$s" in *'status: running'*) ${exec} ;; esac`);
    }
  }
  return node.join('\n');
}

/**
 * Splits the output of {@link buildCheckScript} into its sections. With `guest` (a virtual machine) the steps come
 * from the JSON of `qm guest exec` printed after the status section.
 */
export function parseCheckOutput(output: string, token: string, guest = false): CheckBatchResult {
  if (guest) {
    const marker = output.match(new RegExp(`^${token} end status .*$`, 'm'));
    const statusEnd = marker?.index === undefined ? output.length : marker.index + marker[0].length;
    const { status } = parseSections(output.slice(0, statusEnd), token);
    const rest = output.slice(statusEnd).trim();
    const result = rest ? parseGuestExecResult(rest) : null;
    if (result) {
      const steps = parseSections(result.output, token).steps;
      return { status, steps, guestError: result.timedOut ? 'the check did not finish in time' : null };
    }
    return { status, steps: new Map(), guestError: rest ? rest.slice(0, 500) : null };
  }
  return { ...parseSections(output, token), guestError: null };
}

function parseSections(output: string, token: string): { status: StepResult | null; steps: Map<string, StepResult> } {
  const steps = new Map<string, StepResult>();
  let current: { id: string; lines: string[] } | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith(`${token} begin `)) {
      current = { id: line.slice(token.length + 7).trim(), lines: [] };
      continue;
    }
    if (current && line.startsWith(`${token} end `)) {
      const [id, code] = line
        .slice(token.length + 5)
        .trim()
        .split(' ');
      if (id === current.id) {
        let text = current.lines.join('\n');
        if (current.id !== 'status' && text.endsWith('\n')) {
          text = text.slice(0, -1); // newline printed before the end marker
        }
        steps.set(id, { exitCode: Number(code ?? 1), output: text });
      }
      current = null;
      continue;
    }
    current?.lines.push(line);
  }
  const status = steps.get('status') ?? null;
  steps.delete('status');
  return { status, steps };
}
