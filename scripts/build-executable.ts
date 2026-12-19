// Builds the server and the built UI into a single self-contained executable (Bun runtime included, nothing else
// needed on the target machine), compiled ahead of time to machine code: `Bun.build({ compile: { aot, trim } })`,
// the same as `bun compile --trim`. Build the UI first (`bun run build`).
//
// Ahead-of-time compilation only builds for the platform it runs on: an x64 machine builds bun-linux-x64 and
// bun-linux-x64-baseline, an arm64 machine bun-linux-arm64 – the release workflow uses a runner of each architecture.
//
// Usage: bun scripts/build-executable.ts [--target=bun-linux-x64-baseline] [--outfile=dist/releasewatcher] [--version=1.2.3]
//   --target   a `Bun.build` compile target of this machine's platform; defaults to the current one.
//   --version  version shown in the UI (a leading `v` is dropped); defaults to package.json.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');

/** Path of the generated entry point; it exists only in memory (`Bun.build({ files })`). */
const ENTRY = join(root, 'scripts', 'executable-entry.ts');

/**
 * Source of the entry point: embeds every file of `public/` (`with { type: 'file' }`), registers them in
 * `embeddedUi` and only then loads `src/main.ts` (dynamic import, so it runs after the map is filled and after the
 * polyfills).
 */
async function entrySource(): Promise<string> {
  const files = (await Array.fromAsync(new Bun.Glob('**/*').scan({ cwd: join(root, 'public') })))
    .map((file) => file.replaceAll('\\', '/'))
    .sort();
  const lines = [
    // Polyfill needed by @simplewebauthn/server → @peculiar/x509 → tsyringe. It is CommonJS, which the bundler
    // initialises lazily at its import site – inside the library that comes too late (the ESM modules that need
    // it are hoisted before it), so load it here, before main.ts.
    "import 'reflect-metadata';",
    "import { embeddedUi } from '../src/embedded-ui.ts';",
    ...files.map((file, i) => `import f${i} from ${JSON.stringify(`../public/${file}`)} with { type: 'file' };`),
    ...files.map((file, i) => `embeddedUi.set(${JSON.stringify(`/${file}`)}, f${i});`),
    "await import('../src/main.ts');",
  ];
  return lines.join('\n') + '\n';
}

export async function buildExecutable(options: {
  outfile: string;
  target?: string | undefined;
  version?: string | undefined;
}): Promise<void> {
  if (!existsSync(join(root, 'public', 'index.html'))) {
    console.error('public/index.html is missing, run `bun run build` first.');
    process.exit(1);
  }
  const result = await Bun.build({
    entrypoints: [ENTRY],
    files: { [ENTRY]: await entrySource() },
    compile: {
      outfile: options.outfile,
      ...(options.target ? { target: options.target as Bun.Build.CompileTarget } : {}),
      aot: true,
      // Leaves out the Bun and Node.js APIs the server never uses (about 70 MB). Calling one of them throws
      // ERR_FEATURE_REMOVED – `bun test` can't see that, scripts/check-executable.ts runs the executable itself.
      trim: true,
      // src/main.ts relies on Bun reading `.env` from the working directory, as it does under `bun run`.
      autoloadDotenv: true,
    },
    // Read by src/app-version.ts.
    ...(options.version
      ? { define: { 'process.env.RELEASEWATCHER_VERSION': JSON.stringify(options.version.replace(/^v/, '')) } }
      : {}),
    throw: false,
  });
  for (const log of result.logs) {
    console.error(log);
  }
  if (!result.success) {
    process.exit(1);
  }
}

if (import.meta.main) {
  const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  await buildExecutable({
    outfile: option('outfile') ?? 'dist/releasewatcher',
    target: option('target'),
    version: option('version'),
  });
}
