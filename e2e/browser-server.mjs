import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const runtimeDir = path.join(e2eDir, '.playwright-runtime');
const homeDir = path.join(runtimeDir, 'home');
const tmpDir = path.join(runtimeDir, 'tmp');
const cacheDir = path.join(runtimeDir, 'cache');
const configDir = path.join(runtimeDir, 'config');
const artifactsDir = path.join(runtimeDir, 'server-artifacts');
const endpointFile = path.join(runtimeDir, 'ws-endpoint');

await Promise.all(
  [homeDir, tmpDir, cacheDir, configDir, artifactsDir].map((directory) =>
    fs.mkdir(directory, { recursive: true }),
  ),
);
await fs.rm(endpointFile, { force: true });

process.env.HOME = homeDir;
process.env.TMPDIR = tmpDir;
process.env.XDG_CACHE_HOME = cacheDir;
process.env.XDG_CONFIG_HOME = configDir;
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(e2eDir, '.playwright-browsers');

const { chromium } = await import('@playwright/test');
const browserServer = await chromium.launchServer({
  artifactsDir,
  headless: true,
  host: '127.0.0.1',
  port: 0,
});

await fs.writeFile(endpointFile, `${browserServer.wsEndpoint()}\n`, { mode: 0o600 });
console.log('Playwright browser server ready. Leave this terminal open while Codex runs the suite.');
console.log(`Endpoint file: ${endpointFile}`);
console.log('Press Ctrl-C to stop.');

let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  await browserServer.close();
};

process.once('SIGINT', () => void close());
process.once('SIGTERM', () => void close());
process.once('SIGHUP', () => void close());

await new Promise((resolve) => browserServer.on('close', resolve));
await fs.rm(endpointFile, { force: true });
