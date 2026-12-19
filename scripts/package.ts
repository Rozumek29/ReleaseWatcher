// Creates the release folder for Bun:
//   release/releasewatcher-<version>/   ready-to-run folder (server sources + production UI + the runtime dependencies
//                                       in node_modules); no `bun install` needed
// The self-contained executables are compiled ahead of time, which only builds for the platform it runs on: the
// release workflow builds them on an x64 and an arm64 runner (`bun run build:executable`).
//
// Usage: bun scripts/package.ts [version] [--skip-build]   (version defaults to package.json "version")
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import pkg from '../package.json';

const root = join(import.meta.dir, '..');
const args = process.argv.slice(2);
const version = (args.find((arg) => !arg.startsWith('--')) ?? pkg.version).replace(/^v/, '');
const name = `releasewatcher-${version}`;
const out = join(root, 'release', name);

if (!args.includes('--skip-build')) {
  const result = Bun.spawnSync([process.execPath, 'run', 'build'], {
    cwd: root,
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// `deploy/` is imported by src/install.ts.
for (const entry of ['src', 'public', 'deploy', 'README.md', '.env.example', 'Dockerfile', 'docker-compose.yml']) {
  cpSync(join(root, entry), join(out, entry), { recursive: true });
}
// Runtime-only package.json: no workspaces, no dev tooling – only the runtime dependencies.
const runtimePkg = {
  name: pkg.name,
  version,
  private: true,
  description: pkg.description,
  type: pkg.type,
  engines: pkg.engines,
  scripts: { start: 'bun src/main.ts', serve: 'bun src/main.ts' },
  dependencies: pkg.dependencies,
};
await Bun.write(join(out, 'package.json'), JSON.stringify(runtimePkg, null, 2) + '\n');
// Ship the dependencies with the folder (plain node_modules layout), so it runs without `bun install`.
const install = Bun.spawnSync([process.execPath, 'install', '--production', '--linker=hoisted', '--no-save'], {
  cwd: out,
  stdio: ['inherit', 'inherit', 'inherit'],
});
if (install.exitCode !== 0) process.exit(install.exitCode ?? 1);

console.log(`\nRelease ready: release/${name}/   run with: bun start   (needs Bun)`);
