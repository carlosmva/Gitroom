// Records docs/video/gitroom-demo.mp4 (1920×1200) and its README preview docs/video/gitroom-demo.webp.
//
// Drives Gitroom through its features in headless Chrome and captures every painted frame (CDP screencast).
// Captions, title cards and the pointer are a presentation layer added for the video; the app itself is untouched.
//
//   1. Start the helper on 127.0.0.1:8787 (./scripts/dev.sh or the desktop app). Nothing may hold port 4317.
//   2. cd frontend && npm run build
//   3. cd scripts/demo-video && npm install && npm run record
//
// `npm run record` rebuilds the demo repos first (make-demo.mjs), so takes are repeatable.
// Set CHROME to the browser binary if Chrome is not in its default location.
import puppeteer from 'puppeteer-core';
import ffmpeg from 'ffmpeg-static';
import { execFileSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const VIDEO = join(REPO, 'docs', 'video');
const CHROME = process.env.CHROME ?? {
  win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
}[process.platform] ?? '/usr/bin/google-chrome';

// The production build, served here with /api proxied to the helper, so live edits and HMR never reach the take.
// Port 4317 is one of the origins the helper accepts.
const DIST = join(REPO, 'frontend', 'dist', 'git-repo-manager-ui', 'browser');
if (!existsSync(join(DIST, 'index.html'))) throw new Error(`Build the frontend first: ${DIST} is missing.`);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  if (req.url.startsWith('/api/')) {
    const upstream = request({ host: '127.0.0.1', port: 8787, path: req.url, method: req.method, headers: { ...req.headers, host: '127.0.0.1:8787' } }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    req.pipe(upstream);
    return;
  }
  const path = normalize(join(DIST, decodeURIComponent(req.url.split('?')[0])));
  const file = path.startsWith(DIST) && existsSync(path) && extname(path) ? path : join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(4317, '127.0.0.1', resolve));

const APP_URL = 'http://127.0.0.1:4317/';
const ROOT = join(os.homedir(), 'Documents', 'gitroom-demo');
const OUT = join(os.tmpdir(), 'gitroom-demo-frames');
const W = 1280, H = 800, SCALE = 1.5;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Screencast frames come out in physical pixels only when the scale is native, not emulated,
// so the window is sized to leave an exact W×H viewport at SCALE.
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [`--force-device-scale-factor=${SCALE}`, `--window-size=${W + 16},${H + 94}`, '--force-color-profile=srgb', '--font-render-hinting=none'],
  defaultViewport: null,
});
const page = (await browser.pages())[0] ?? await browser.newPage();
// deviceScaleFactor 0 keeps the native scale; only the CSS size is pinned.
await (await page.createCDPSession()).send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 0, mobile: false });
// A stray click on a history action must never wait on a confirm box.
page.on('dialog', (dialog) => dialog.dismiss());
page.on('pageerror', (error) => console.log('pageerror:', error.message));
page.on('response', (response) => { if (response.status() >= 400) console.log('http', response.status(), response.url()); });

await page.evaluateOnNewDocument((root) => {
  if (!sessionStorage.getItem('demo-seeded')) {
    localStorage.clear();
    localStorage.setItem('gitroom.folder', root);
    localStorage.setItem('gitroom.provider', 'bitbucket');
    localStorage.setItem('gitroom.rail', 'hidden');
    sessionStorage.setItem('demo-seeded', '1');
  }
  const css = `
    #demo-cursor { position: fixed; left: 0; top: 0; z-index: 2147483647; width: 22px; height: 22px; pointer-events: none;
      transform: translate(-100px, -100px); filter: drop-shadow(0 0 4px color-mix(in srgb, var(--accent) 60%, transparent)); }
    #demo-cursor svg { width: 22px; height: 22px; transition: transform 90ms; transform-origin: 2px 2px; }
    #demo-cursor.down svg { transform: scale(0.82); }
    .demo-ring { position: fixed; z-index: 2147483646; width: 34px; height: 34px; margin: -17px 0 0 -17px; pointer-events: none;
      border: 2px solid var(--accent-hi); animation: demo-ring 420ms ease-out forwards; }
    @keyframes demo-ring { from { transform: scale(0.3); opacity: 1; } to { transform: scale(1.4); opacity: 0; } }
    #demo-caption { position: fixed; left: 50%; z-index: 2147483000; pointer-events: none; min-width: 560px; max-width: 900px;
      padding: 14px 24px 16px; transform: translateX(-50%); font-family: var(--font);
      background: color-mix(in srgb, var(--screen-raise) 95%, transparent); border: 4px double var(--accent);
      box-shadow: 8px 8px 0 rgba(0,0,0,.55), 0 0 28px color-mix(in srgb, var(--accent) 22%, transparent);
      color: var(--accent); text-shadow: var(--glow); opacity: 0; clip-path: inset(50% 0 50% 0);
      transition: opacity 200ms steps(5), clip-path 200ms steps(5); }
    #demo-caption.bottom { bottom: 54px; }
    #demo-caption.top { top: 54px; left: 84px; transform: none; }
    #demo-caption.show { opacity: 1; clip-path: inset(0); }
    #demo-caption .t { font-size: 23px; font-weight: 700; color: var(--accent-hi); white-space: nowrap; }
    #demo-caption .t::before { content: "> "; color: var(--accent-dim); }
    #demo-caption .t::after { content: "\\2588"; margin-left: 3px; animation: blink 1.06s steps(1) infinite; }
    #demo-caption .s { margin-top: 4px; font-size: 15px; color: var(--accent-dim); }
    #demo-card { position: fixed; inset: 0; z-index: 2147482000; display: grid; place-items: center; pointer-events: none;
      background: color-mix(in srgb, var(--screen) 90%, transparent); opacity: 0; transition: opacity 300ms steps(6);
      font-family: var(--font); color: var(--accent); text-shadow: var(--glow); text-align: center; }
    #demo-card.show { opacity: 1; }
    #demo-card .brand { display: inline-block; padding: 4px 22px; background: var(--accent); color: var(--screen);
      font-size: 64px; font-weight: 700; letter-spacing: 0.3em; text-shadow: none; box-shadow: 0 0 40px color-mix(in srgb, var(--accent) 45%, transparent); }
    #demo-card .tag { margin-top: 26px; font-size: 26px; color: var(--accent-hi); min-height: 1.4em; }
    #demo-card .tag::after { content: "\\2588"; margin-left: 4px; animation: blink 1.06s steps(1) infinite; }
    #demo-card .sub { margin-top: 10px; font-size: 16px; color: var(--accent-dim); letter-spacing: 0.08em; }
  `;
  const arrow = `<svg viewBox="0 0 22 22"><path d="M2 2 L2 18 L6.5 13.8 L9.6 20.4 L12.6 19 L9.6 12.6 L15.8 12.6 Z"
    fill="var(--accent-hi)" stroke="#000" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
  addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const cursor = document.createElement('div');
    cursor.id = 'demo-cursor';
    cursor.innerHTML = arrow;
    const caption = document.createElement('div');
    caption.id = 'demo-caption';
    caption.className = 'bottom';
    caption.innerHTML = '<div class="t"></div><div class="s"></div>';
    const card = document.createElement('div');
    card.id = 'demo-card';
    card.innerHTML = '<div><div class="brand">GITROOM</div><div class="tag"></div><div class="sub"></div></div>';
    document.body.append(card, caption, cursor);
    addEventListener('mousemove', (e) => { cursor.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`; }, true);
    addEventListener('mousedown', (e) => {
      cursor.classList.add('down');
      const ring = document.createElement('div');
      ring.className = 'demo-ring';
      ring.style.left = `${e.clientX}px`;
      ring.style.top = `${e.clientY}px`;
      document.body.append(ring);
      setTimeout(() => ring.remove(), 500);
    }, true);
    addEventListener('mouseup', () => cursor.classList.remove('down'), true);
  });
  const typeInto = (el, text, ms) => new Promise((done) => {
    el.textContent = '';
    let i = 0;
    const step = () => { el.textContent = text.slice(0, ++i); if (i < text.length) setTimeout(step, ms); else done(); };
    step();
  });
  window.__demo = {
    async caption(title, sub, where = 'bottom') {
      const box = document.getElementById('demo-caption');
      box.className = where;
      box.querySelector('.t').textContent = '';
      box.querySelector('.s').textContent = sub;
      requestAnimationFrame(() => box.classList.add('show'));
      await typeInto(box.querySelector('.t'), title, 28);
    },
    hideCaption() { document.getElementById('demo-caption').classList.remove('show'); },
    async card(tag, sub, instant = false) {
      const card = document.getElementById('demo-card');
      card.querySelector('.sub').textContent = sub;
      card.querySelector('.tag').textContent = '';
      if (instant) card.style.transition = 'none';
      card.classList.add('show');
      card.offsetWidth;
      card.style.transition = '';
      await new Promise((r) => setTimeout(r, instant ? 600 : 350));
      await typeInto(card.querySelector('.tag'), tag, 32);
    },
    hideCard() { document.getElementById('demo-card').classList.remove('show'); },
  };
}, ROOT);

// ── Pointer helpers ──────────────────────────────────────────────
let px = W * 0.55, py = H * 0.6;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
async function glide(x, y, ms = 650) {
  const sx = px, sy = py, steps = Math.max(8, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const k = ease(i / steps);
    await page.mouse.move(sx + (x - sx) * k, sy + (y - sy) * k);
    await sleep(16);
  }
  px = x; py = y;
}
async function rect(selector, text, within) {
  const box = await page.evaluate((selector, text, within) => {
    const scope = within ? [...document.querySelectorAll(within)].find((el) => !text || el.textContent.includes(text.split('|')[0])) : document;
    const query = within && text ? text.split('|')[1] : text;
    const el = [...(scope ?? document).querySelectorAll(selector)].find((node) => !query || node.textContent.trim().includes(query));
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, selector, text ?? '', within ?? '');
  if (!box) throw new Error(`No element for ${selector} ${text ?? ''} ${within ?? ''}`);
  return box;
}
async function point(selector, text, within, ms) {
  const r = await rect(selector, text, within);
  await glide(r.x + Math.min(r.w / 2, 60), r.y + r.h / 2, ms);
  return r;
}
async function click(selector, text, within, { button = 'left', ms } = {}) {
  await point(selector, text, within, ms);
  await sleep(140);
  await page.mouse.down({ button });
  await sleep(90);
  await page.mouse.up({ button });
}
async function typeText(text, delay = 55) {
  for (const ch of text) { await page.keyboard.type(ch); await sleep(delay + Math.random() * 30); }
}
const caption = (t, s, where) => page.evaluate((t, s, w) => window.__demo.caption(t, s, w), t, s, where);
const hideCaption = () => page.evaluate(() => window.__demo.hideCaption());
const card = (t, s, instant) => page.evaluate((t, s, i) => window.__demo.card(t, s, i), t, s, !!instant);
const hideCard = () => page.evaluate(() => window.__demo.hideCard());
const toast = async () => { await page.waitForSelector('.toast', { timeout: 20000 }); };

// ── Capture ──────────────────────────────────────────────────────
const frames = [];
const cdp = await page.createCDPSession();
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const file = `f${String(frames.length).padStart(5, '0')}.jpg`;
  writeFileSync(join(OUT, file), Buffer.from(data, 'base64'));
  frames.push({ file, t: metadata.timestamp });
  try { await cdp.send('Page.screencastFrameAck', { sessionId }); } catch {}
});

await page.goto(APP_URL, { waitUntil: 'networkidle0' });
await page.waitForSelector('.repo-row', { timeout: 30000 });
const viewport = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
if (viewport.join() !== `${W},${H},${SCALE}`) throw new Error(`Viewport is ${viewport}, expected ${W}x${H}@${SCALE}`);
await page.mouse.move(px, py);
await sleep(800);

// 0. Title: the card is up before the first frame, so the video opens on it.
const intro = card('A mouse-first Git terminal for your desktop.', 'LOCAL-FIRST  ·  GITHUB & BITBUCKET CLOUD', true);
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 96, maxWidth: W * SCALE, maxHeight: H * SCALE, everyNthFrame: 1 });
await intro;
await sleep(1800);
await hideCard();
await sleep(500);

// 1. Overview
await caption('Every repo in a folder, at a glance', 'Branch, upstream, and how much is waiting to send.');
await point('.repo-row', 'aurora-api', null, 800);
await sleep(500);
await point('.repo-row', 'notes-cli', null, 600);
await sleep(500);
await click('#workspace-search', null, null, { ms: 700 });
await typeText('pixel');
await sleep(1100);
await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
await page.keyboard.press('Backspace');
await sleep(500);
await hideCaption();

// 2. Check / Bring in
await caption('Check · Bring in · Send', 'Fetch, fast-forward pull, and push. No shell required.');
await click('.repo-row button', 'pixel-forge|Check', '.repo-row');
await toast();
await sleep(1300);
await click('.repo-row button', 'pixel-forge|Bring in', '.repo-row');
await page.waitForFunction(() => document.querySelectorAll('.toast').length >= 2 || /Brought/.test(document.querySelector('.toast-stack')?.textContent ?? ''), { timeout: 20000 });
await sleep(1600);
await hideCaption();

// 3. Changes and staging
await click('.repo-row strong', 'aurora-api', null, { ms: 700 });
await page.waitForSelector('.tree-row', { timeout: 20000 });
await caption('Stage files or whole folders', 'Click a file to read its line diff. Tick a folder to stage it all.', 'bottom');
await sleep(400);
await click('.tree-row', 'server.ts');
await page.waitForSelector('.diff-line', { timeout: 20000 });
await sleep(1500);
await click('.tree-row.dir .stage-box', 'routes', '.tree-row.dir');
await sleep(900);
await click('.tree-row .stage-box', 'server.ts|', '.tree-row:not(.dir)');
await sleep(1100);
await hideCaption();

// 4. Image preview
await caption('Before and after, not "binary file"', 'Images and PDFs preview side by side.', 'bottom');
await click('.tree-row', 'logo.png');
await page.waitForSelector('.preview-stage img', { timeout: 20000 });
await sleep(2600);
await hideCaption();

// 5. Commit
await caption('Commit, or commit & send', 'Write the message, then one click.', 'top');
await click('.commit-box textarea');
await typeText('Add a metrics route and rate limiting', 38);
await sleep(500);
await click('.commit-actions button[type="submit"]');
await toast();
await sleep(1800);
await hideCaption();

// 6. History
await caption('History as a lane graph', 'Merges, tags, and remote branches. Right-click a commit for actions.', 'bottom');
await click('.detail-tabs button', 'History');
await page.waitForSelector('.graph-row', { timeout: 20000 });
await sleep(700);
await click('.graph-row .graph-subject', 'Merge branch feature/auth');
await page.waitForSelector('.commit-card', { timeout: 20000 });
await sleep(900);
await click('.file-tree .tree-row:not(.dir)', 'auth.ts');
await sleep(1500);
await click('.graph-row .graph-subject', 'Throttle bursts per client', null, { button: 'right' });
await page.waitForSelector('.commit-menu', { timeout: 10000 });
await sleep(500);
await point('.commit-menu button', 'Create branch here', null, 400);
await sleep(500);
await point('.commit-menu button', 'Cherry-pick', null, 400);
await sleep(900);
await hideCaption();

// 7. Park (the back click also dismisses the menu)
await click('.back-btn', null, null, { ms: 700 });
await page.waitForSelector('.repo-row .park', { timeout: 20000 });
await caption('Park what you are not using', 'Keep the home list focused. Bring it back any time.', 'top');
await click('.repo-row button', 'infra-scripts|Park', '.repo-row');
await sleep(700);
for (let i = 0; i < 8; i++) { await page.mouse.wheel({ deltaY: 60 }); await sleep(30); }
await sleep(1400);
await hideCaption();

// 8. Appearance
await click('.auth-pill', null, null, { ms: 700 });
await page.waitForSelector('.settings-nav', { timeout: 10000 });
await click('.settings-nav button', 'Appearance');
await page.waitForSelector('.choice', { timeout: 10000 });
await caption('Five phosphor colors', 'Amber, green, cyan, magenta, white. Settings → Appearance.', 'bottom');
for (const name of ['Green', 'Cyan', 'Magenta', 'White', 'Amber']) {
  await click('.choice strong', name, null, { ms: 420 });
  await sleep(1150);
}
await hideCaption();
await click('.settings-dialog header button', 'Close');
await sleep(600);

// 9. End card
await card('Local-first Git for GitHub & Bitbucket Cloud.', 'WINDOWS  ·  MACOS');
await sleep(2600);

await cdp.send('Page.stopScreencast');
await sleep(300);
await browser.close();
server.close();

// Variable frame timing → ffconcat list; the encoder resamples to constant rate.
const lines = ['ffconcat version 1.0'];
frames.forEach((frame, i) => {
  const next = frames[i + 1]?.t ?? frame.t + 0.5;
  lines.push(`file '${frame.file}'`, `duration ${Math.max(0.001, next - frame.t).toFixed(4)}`);
});
lines.push(`file '${frames.at(-1).file}'`);
writeFileSync(join(OUT, 'list.ffconcat'), lines.join('\n'));
console.log(`${frames.length} frames, ${(frames.at(-1).t - frames[0].t).toFixed(1)}s`);

mkdirSync(VIDEO, { recursive: true });
const mp4 = join(VIDEO, 'gitroom-demo.mp4');
const run = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
run(['-f', 'concat', '-safe', '0', '-i', join(OUT, 'list.ffconcat'), '-vf', 'fps=30,format=yuv420p',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-profile:v', 'high', '-movflags', '+faststart', mp4]);
// GitHub only plays uploaded videos inline, so the README shows this animated preview and links to the MP4.
run(['-i', mp4, '-vf', 'fps=12,scale=960:-1:flags=lanczos', '-c:v', 'libwebp_anim', '-q:v', '72',
  '-compression_level', '6', '-loop', '0', '-an', join(VIDEO, 'gitroom-demo.webp')]);
rmSync(OUT, { recursive: true, force: true });
console.log(`Wrote ${mp4} and gitroom-demo.webp`);
