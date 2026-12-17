// Builds a throwaway workspace of real Git repos for the demo recording.
// Repos live in ~/Documents/gitroom-demo (inside the helper's default roots); their remotes are bare repos in the
// temp folder. Running it again wipes and rebuilds both, so every take starts from the same state.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import os from 'node:os';

const HOME = os.homedir();
const ROOT = join(HOME, 'Documents', 'gitroom-demo');
const REMOTES = join(os.tmpdir(), 'gitroom-demo-remotes');
const SCRATCH = join(os.tmpdir(), 'gitroom-demo-scratch');

for (const dir of [ROOT, REMOTES, SCRATCH]) rmSync(dir, { recursive: true, force: true });
for (const dir of [ROOT, REMOTES, SCRATCH]) mkdirSync(dir, { recursive: true });

const PEOPLE = {
  ada: ['Ada Byron', 'ada@example.com'],
  lin: ['Lin Okafor', 'lin@example.com'],
  sam: ['Sam Rivera', 'sam@example.com'],
  kai: ['Kai Nakamura', 'kai@example.com'],
};

let clock = Date.now() - 9 * 24 * 3600 * 1000;
function tick(hours) {
  clock += hours * 3600 * 1000;
  return new Date(clock).toISOString();
}

function git(cwd, args, who = 'ada', when = new Date().toISOString()) {
  const [name, email] = PEOPLE[who];
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: when,
      GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: when,
    },
  });
}

function write(repo, file, text) {
  const path = join(repo, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text.replace(/^\n/, ''));
}

function commit(repo, message, who, hours) {
  git(repo, ['add', '-A'], who);
  git(repo, ['commit', '-q', '-m', message], who, tick(hours));
}

function init(name) {
  const repo = join(ROOT, name);
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  return repo;
}

function remote(repo, name) {
  const bare = join(REMOTES, `${name}.git`);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(repo, ['remote', 'add', 'origin', bare]);
  return bare;
}

/** Writes an RGB PNG whose pixels come from paint(x, y) → [r, g, b]. */
function png(file, size, paint) {
  const rows = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) rows.set(paint(x + 0.5, y + 0.5), y * (size * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])));
    return Buffer.concat([head, data, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

/** The old logo is a small flat square; the new one is a larger badge, so the preview shows a visible change. */
function logo(file, size, before) {
  const s = size;
  if (before) {
    png(file, s, (x, y) => (x > s / 4 && x < s * 0.75 && y > s / 4 && y < s * 0.75 ? [232, 238, 247] : [27, 42, 74]));
    return;
  }
  const side = (ax, ay, bx, by, x, y) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  png(file, s, (x, y) => {
    const dx = x - s / 2, dy = y - s / 2;
    const r = Math.hypot(dx, dy) / (s / 2);
    const [ax, ay, bx, by, cx, cy] = [s * 0.5, s * 0.3, s * 0.68, s * 0.62, s * 0.32, s * 0.62];
    const inTriangle = side(ax, ay, bx, by, x, y) >= 0 && side(bx, by, cx, cy, x, y) >= 0 && side(cx, cy, ax, ay, x, y) >= 0;
    if (inTriangle) return [255, 207, 90];
    if (r < 0.64) return [20, 17, 13];
    const t = Math.min(1, r);
    return [255 - 38 * t, 207 - 135 * t, 90 - 75 * t].map(Math.round);
  });
}

// ── aurora-api: branches, merges, tags, unpushed commits, and working changes ──
{
  const repo = init('aurora-api');
  remote(repo, 'aurora-api');
  write(repo, 'README.md', `
# aurora-api

Small HTTP service that serves telemetry for the Aurora dashboard.
`);
  write(repo, 'package.json', `{\n  "name": "aurora-api",\n  "version": "0.1.0",\n  "type": "module"\n}\n`);
  write(repo, 'src/server.ts', `
import { createServer } from 'node:http';
import { health } from './routes/health.js';

const port = Number(process.env.PORT ?? 8080);

export const server = createServer((req, res) => {
  if (req.url === '/health') return health(req, res);
  res.writeHead(404).end();
});

server.listen(port);
`);
  write(repo, 'src/routes/health.ts', `
import type { IncomingMessage, ServerResponse } from 'node:http';

export function health(_req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
}
`);
  write(repo, 'docs/old-notes.md', `
# Notes

- Move config to env vars.
- Decide on a metrics format.
`);
  mkdirSync(join(repo, 'assets'), { recursive: true });
  logo(join(repo, 'assets', 'logo.png'), 64, true);
  commit(repo, 'Initial scaffold', 'ada', 2);
  write(repo, 'src/config.ts', `export const config = { logLevel: process.env.LOG_LEVEL ?? 'info' };\n`);
  commit(repo, 'Read config from the environment', 'lin', 5);
  git(repo, ['tag', 'v0.1.0']);

  git(repo, ['switch', '-q', '-c', 'feature/auth']);
  write(repo, 'src/auth.ts', `
export function checkToken(header?: string): boolean {
  return !!header && header.startsWith('Bearer ');
}
`);
  commit(repo, 'Add token auth middleware', 'sam', 7);
  write(repo, 'src/auth.test.ts', `
import { checkToken } from './auth.js';

console.assert(checkToken('Bearer abc'));
console.assert(!checkToken());
`);
  commit(repo, 'Cover token auth with tests', 'sam', 4);

  git(repo, ['switch', '-q', 'main']);
  write(repo, 'docs/config.md', `
# Configuration

| Variable | Default |
|---|---|
| PORT | 8080 |
| LOG_LEVEL | info |
`);
  commit(repo, 'Document configuration flags', 'lin', 6);
  git(repo, ['merge', '-q', '--no-ff', 'feature/auth', '-m', 'Merge branch feature/auth'], 'ada', tick(3));
  git(repo, ['tag', 'v1.0.0']);

  git(repo, ['switch', '-q', '-c', 'fix/rate-limit']);
  write(repo, 'src/rate-limit.ts', `
const hits = new Map<string, number>();

export function allow(client: string, limit = 60): boolean {
  const count = (hits.get(client) ?? 0) + 1;
  hits.set(client, count);
  return count <= limit;
}
`);
  commit(repo, 'Throttle bursts per client', 'kai', 9);
  git(repo, ['switch', '-q', 'main']);
  write(repo, 'package.json', `{\n  "name": "aurora-api",\n  "version": "1.0.1",\n  "type": "module"\n}\n`);
  commit(repo, 'Bump version to 1.0.1', 'ada', 5);
  git(repo, ['merge', '-q', '--no-ff', 'fix/rate-limit', '-m', 'Merge branch fix/rate-limit'], 'kai', tick(2));
  git(repo, ['tag', 'v1.1.0']);

  git(repo, ['switch', '-q', '-c', 'experiment/cache']);
  write(repo, 'src/cache.ts', `export const cache = new Map<string, unknown>();\n`);
  commit(repo, 'Sketch an in-memory cache', 'sam', 8);
  git(repo, ['switch', '-q', 'main']);

  git(repo, ['push', '-q', '-u', 'origin', 'main', 'feature/auth', 'experiment/cache', '--tags']);
  git(repo, ['branch', '-q', '--set-upstream-to=origin/main', 'main']);

  write(repo, 'src/logger.ts', `
export function log(level: string, message: string) {
  console.log(\`[\${level}] \${message}\`);
}
`);
  commit(repo, 'Add a structured logger', 'lin', 10);
  write(repo, 'src/config.ts', `export const config = { logLevel: process.env.LOG_LEVEL ?? 'warn' };\n`);
  commit(repo, 'Quiet the default log level', 'ada', 3);

  // Working changes: an edited file, a new route, a deleted note, and a redrawn logo.
  write(repo, 'src/server.ts', `
import { createServer } from 'node:http';
import { health } from './routes/health.js';
import { metrics } from './routes/metrics.js';
import { allow } from './rate-limit.js';

const port = Number(process.env.PORT ?? 8080);

export const server = createServer((req, res) => {
  if (!allow(req.socket.remoteAddress ?? 'unknown')) {
    return res.writeHead(429).end();
  }
  if (req.url === '/health') return health(req, res);
  if (req.url === '/metrics') return metrics(req, res);
  res.writeHead(404).end();
});

server.listen(port, () => console.log(\`aurora-api on :\${port}\`));
`);
  write(repo, 'src/routes/health.ts', `
import type { IncomingMessage, ServerResponse } from 'node:http';

const started = Date.now();

export function health(_req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, uptime: Date.now() - started }));
}
`);
  write(repo, 'src/routes/metrics.ts', `
import type { IncomingMessage, ServerResponse } from 'node:http';

let requests = 0;

export function metrics(_req: IncomingMessage, res: ServerResponse) {
  requests += 1;
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(\`aurora_requests_total \${requests}\\n\`);
}
`);
  rmSync(join(repo, 'docs', 'old-notes.md'));
  logo(join(repo, 'assets', 'logo.png'), 256, false);
}

// ── pixel-forge: clean here, but the remote has three new commits to bring in ──
{
  const repo = init('pixel-forge');
  const bare = remote(repo, 'pixel-forge');
  write(repo, 'README.md', '# pixel-forge\n\nSprite sheet packer.\n');
  write(repo, 'src/pack.rs', 'pub fn pack() {}\n');
  commit(repo, 'Start the sprite packer', 'kai', 4);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);
  const other = join(SCRATCH, 'pixel-forge');
  execFileSync('git', ['clone', '-q', bare, other]);
  git(other, ['config', 'core.autocrlf', 'false']);
  write(other, 'src/pack.rs', 'pub fn pack(sprites: &[u8]) -> usize { sprites.len() }\n');
  commit(other, 'Pack sprites by area', 'sam', 6);
  write(other, 'src/trim.rs', 'pub fn trim() {}\n');
  commit(other, 'Trim transparent borders', 'sam', 2);
  write(other, 'README.md', '# pixel-forge\n\nSprite sheet packer with trimming.\n');
  commit(other, 'Describe trimming in the README', 'lin', 1);
  git(other, ['push', '-q', 'origin', 'main']);
}

// ── A few more repos so the home list looks lived in ──
function simple(name, files, who, dirty) {
  const repo = init(name);
  remote(repo, name);
  for (const [file, text] of Object.entries(files)) write(repo, file, text);
  commit(repo, `Start ${name}`, who, 3);
  git(repo, ['push', '-q', '-u', 'origin', 'main']);
  if (dirty) for (const [file, text] of Object.entries(dirty)) write(repo, file, text);
}

simple('notes-cli', { 'main.go': 'package main\n\nfunc main() {}\n', 'README.md': '# notes-cli\n' }, 'lin', {
  'main.go': 'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("notes") }\n',
  'store.go': 'package main\n\ntype Store struct{}\n',
});
simple('design-system', { 'tokens.json': '{ "accent": "#ffb000" }\n', 'README.md': '# design-system\n' }, 'kai');
simple('infra-scripts', { 'deploy.sh': '#!/bin/sh\necho deploy\n', 'README.md': '# infra-scripts\n' }, 'sam');

console.log(ROOT);
