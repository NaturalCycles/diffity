import { build } from 'esbuild';
import { copyFileSync, cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, 'dist');
const uiSource = join(here, '../ui/dist/client');
const { version: packageVersion } = JSON.parse(readFileSync(join(here, '../../package.json'), 'utf8')) as { version: string };
// The deploy passes the commit, so every deploy has its own version and open pages notice it.
const commit = process.env.DIFFITY_COMMIT?.trim() ?? '';
if (commit && !/^[0-9a-f]{7,40}$/.test(commit)) {
  throw new Error(`DIFFITY_COMMIT must be a git commit sha, not ${JSON.stringify(commit)}`);
}
const version = commit ? `${packageVersion}+${commit.slice(0, 12)}` : packageVersion;

if (!existsSync(join(uiSource, 'index.html'))) {
  throw new Error(`${uiSource} is missing: build @diffity/ui first (pnpm build at the repository root)`);
}

rmSync(distDir, { recursive: true, force: true });

await build({
  entryPoints: [join(here, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'esm',
  outfile: join(distDir, 'index.js'),
  banner: { js: '#!/usr/bin/env node' },
  // Installed as the package's own dependencies; the workspace packages are bundled in.
  packages: 'external',
  alias: {
    '@diffity/api': join(here, '../api/src/index.ts'),
    '@diffity/parser': join(here, '../parser/src/index.ts'),
  },
  define: { __DIFFITY_VERSION__: JSON.stringify(version) },
  minifySyntax: true,
  treeShaking: true,
});

for (const prompt of ['review-steps.md', 'review-update-steps.md', 'review-prompt.md', 'attendant-method.md', 'routine-prompt.md']) {
  copyFileSync(join(here, 'src', prompt), join(distDir, prompt));
}
cpSync(uiSource, join(distDir, 'ui'), { recursive: true });
