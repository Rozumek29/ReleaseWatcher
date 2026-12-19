// Smoke test of a built executable (`bun run build:executable`): starts it with an empty database and checks that it
// serves the API and the embedded UI. `bun test` runs the sources, so it can't see what only the executable can get
// wrong – an API that `--trim` removed (ERR_FEATURE_REMOVED), a file the build did not embed, a polyfill loaded in
// the wrong order.
//
// Usage: bun scripts/check-executable.ts [path]   (default: dist/releasewatcher, with .exe on Windows)
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = join(import.meta.dir, '..');
// Absolute, because the server is started in a temporary working directory, where a relative path would not resolve.
const executable = resolve(
  process.argv[2] ?? join(root, 'dist', process.platform === 'win32' ? 'releasewatcher.exe' : 'releasewatcher'),
);

const fail = (message: string): never => {
  console.error(`✗ ${message}`);
  process.exit(1);
};

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No port')),
      );
    });
  });

const version = Bun.spawnSync([executable, '--version'], { stdout: 'pipe', stderr: 'pipe' });
if (version.exitCode !== 0) fail(`--version exited with ${version.exitCode}: ${version.stderr.toString().trim()}`);
console.log(`✓ --version: ${version.stdout.toString().trim()}`);

const dataDir = mkdtempSync(join(tmpdir(), 'releasewatcher-check-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const child = Bun.spawn([executable], {
  cwd: dataDir,
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATABASE_PATH: join(dataDir, 'releasewatcher.db') },
  stdout: 'pipe',
  stderr: 'pipe',
});
const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]).then((parts) =>
  parts.join(''),
);

try {
  const started = Date.now();
  for (;;) {
    if (child.exitCode !== null) fail(`The executable exited with ${child.exitCode}:\n${await output}`);
    const health = await fetch(`${base}/health`).catch(() => null);
    if (health?.ok) break;
    if (Date.now() - started > 30_000) fail(`No answer from /health within 30 s:\n${await output}`);
    await Bun.sleep(200);
  }
  console.log('✓ /health');

  for (const path of ['/api/version', '/api/auth/state']) {
    const response = await fetch(`${base}${path}`);
    if (!response.ok) fail(`${path} answered ${response.status}: ${await response.text()}`);
    await response.json();
    console.log(`✓ ${path}`);
  }
  // Passkeys load @simplewebauthn/server and its reflect-metadata polyfill.
  const passkey = await fetch(`${base}/api/auth/passkey/options`, { method: 'POST', headers: { origin: base } });
  if (passkey.status >= 500) fail(`/api/auth/passkey/options answered ${passkey.status}: ${await passkey.text()}`);
  console.log(`✓ /api/auth/passkey/options (${passkey.status})`);

  // Every file of the UI, byte for byte.
  const files = await Array.fromAsync(new Bun.Glob('**/*').scan({ cwd: join(root, 'public') }));
  if (files.length === 0) fail('public/ is empty – run `bun run build` first.');
  for (const file of files) {
    const path = `/${file.replaceAll('\\', '/')}`;
    const response = await fetch(`${base}${path}`);
    const served = new Uint8Array(await response.arrayBuffer());
    if (!response.ok || !Buffer.from(served).equals(readFileSync(join(root, 'public', file)))) {
      fail(`${path} is not served as built (status ${response.status}).`);
    }
  }
  const page = await fetch(`${base}/repositories`);
  if (!(await page.text()).includes('<app-root')) fail('/repositories does not serve the UI.');
  console.log(`✓ UI (${files.length} files, SPA fallback)`);

  const logged = await (child.kill(), output);
  if (/ERR_FEATURE_REMOVED|"level":"error"/.test(logged)) fail(`The executable logged an error:\n${logged}`);
  console.log('✓ no errors logged');
} finally {
  child.kill();
  await child.exited;
  rmSync(dataDir, { recursive: true, force: true });
}
