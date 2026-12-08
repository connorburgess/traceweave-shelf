// Browser test for tsx-tokens (.tsx and .jsx) in Compare and Fingerprint tabs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { engineOracle } from '../support/engine-oracle.mjs';

const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-tsx-browser-'));
const download = path.join(tmp, 'downloads');
fs.mkdirSync(download);

const tsxFile = path.join(tmp, 'component.tsx');
const jsxFile = path.join(tmp, 'widget.jsx');
const tsFile = path.join(tmp, 'plain.ts');
fs.writeFileSync(
  tsxFile,
  'export function Card({ title, count }: { title: string; count: number }) {\n  return <section className="card"><h2>{title}</h2><span>{count}</span></section>;\n}\n',
);
fs.writeFileSync(
  jsxFile,
  'export function Widget({ label, total }) {\n  return <aside className="widget"><p>{label}</p><strong>{total}</strong></aside>;\n}\n',
);
fs.writeFileSync(tsFile, 'export function add(a: number, b: number): number { return a + b; }\n');

const oracle = await engineOracle(root, tmp);

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(root, 'out', '.' + (pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(path.join(root, 'out') + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  if (!fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader(
    'Content-Type',
    file.endsWith('.js')
      ? 'text/javascript'
      : file.endsWith('.wasm')
        ? 'application/wasm'
        : file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.html')
            ? 'text/html'
            : 'application/octet-stream',
  );
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const chrome = cp.spawn(
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  [
    '--headless=new',
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-crash-reporter',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    '--disable-default-apps',
    '--metrics-recording-only',
    '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    `--user-data-dir=${tmp}/profile`,
    '--remote-debugging-port=0',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let ws;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let port;
  for (let i = 0; i < 100; i++) {
    try {
      port = fs.readFileSync(tmp + '/profile/DevToolsActivePort', 'utf8').split('\n');
      break;
    } catch {
      await delay(100);
    }
  }
  assert(port, 'Chrome CDP readiness');
  ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let next = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    } else {
      events.push(m);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (m, p) => send(m, p, sessionId);
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const wait = async (expression) => {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(expression)) return;
      await delay(100);
    }
    throw Error('Timed out: ' + expression + ' text=' + (await evaluate('document.body.innerText')));
  };
  const waitDownload = async (name) => {
    for (let i = 0; i < 100; i++) {
      const begun = events.find((e) => e.method === 'Browser.downloadWillBegin' && e.params.suggestedFilename === name);
      if (
        begun &&
        events.some(
          (e) => e.method === 'Browser.downloadProgress' && e.params.guid === begun.params.guid && e.params.state === 'completed',
        ) &&
        fs.existsSync(path.join(download, name))
      ) {
        return;
      }
      await delay(100);
    }
    throw Error('Download did not complete: ' + name);
  };

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Page.bringToFront');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: download, eventsEnabled: true });
  await call('Page.navigate', { url: origin });
  await wait(`document.readyState === 'complete'`);
  await delay(1000);

  // 1. Compare text tab: run tsx-tokens sample pair.
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Compare text').click()`);
  await wait(`Array.from(document.querySelectorAll('button')).some(b => b.textContent === 'tsx-tokens')`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'tsx-tokens').click()`);
  await wait(`document.body.innerText.includes('TSX / JSX / JS (tsx-tokens)')`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Run offline comparison')).click()`);
  await wait(`document.body.innerText.includes('These two texts share passages strong enough to report.')`);
  const markCount = await evaluate(`document.querySelectorAll('pre mark').length`);
  assert(markCount > 0, 'expected highlighted passages for tsx-tokens sample');

  // 2. Fingerprint tab: select tsx-tokens, verify accept attribute, fingerprint .tsx + .jsx together.
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Fingerprint').click()`);
  await wait(`!!document.querySelector('#fingerprint-profile')`);
  await evaluate(`(()=>{
    const sel = document.querySelector('#fingerprint-profile');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(sel, 'tsx-tokens');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(`document.querySelector('#fingerprint-files').getAttribute('accept') === '.tsx,.jsx,.js,.mjs,.cjs'`);

  // Verify .ts is refused under tsx-tokens before worker start.
  const doc = await call('DOM.getDocument');
  const inputNode = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#fingerprint-files' });
  await call('DOM.setFileInputFiles', { nodeId: inputNode.nodeId, files: [tsFile] });
  await wait(`document.body.innerText.includes('select .tsx, .jsx, .js, .mjs or .cjs files')`);

  // Fingerprint .tsx and .jsx files together.
  await call('DOM.setFileInputFiles', { nodeId: inputNode.nodeId, files: [tsxFile, jsxFile] });
  await wait(`document.body.innerText.includes('2 file(s) selected. Ready to fingerprint.')`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Fingerprint files').click()`);
  await wait(`document.body.innerText.includes('Catalogue ready. Review every entry')`);
  const bodyText = await evaluate('document.body.innerText');
  assert(bodyText.includes('component.tsx: ok'), 'expected component.tsx: ok');
  assert(bodyText.includes('widget.jsx: ok'), 'expected widget.jsx: ok');

  // Download catalogue and exact config, compare against engine oracle.
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Download catalogue').click()`);
  await waitDownload('tsx-tokens.catalogue.json');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Download exact configuration').click()`);
  await waitDownload('tsx-tokens.config.json');

  const downloadedCat = fs.readFileSync(path.join(download, 'tsx-tokens.catalogue.json'));
  const oracleOut = path.join(tmp, 'oracle.catalogue.json');
  oracle.buildCatalogue(
    path.join(download, 'tsx-tokens.config.json'),
    [
      ['component.tsx', tsxFile],
      ['widget.jsx', jsxFile],
    ],
    oracleOut,
  );
  assert.deepEqual(downloadedCat, fs.readFileSync(oracleOut), 'downloaded tsx-tokens catalogue must match oracle byte-for-byte');

  const exceptions = events.filter((e) => e.method === 'Runtime.exceptionThrown');
  assert.equal(exceptions.length, 0);
  console.log(
    JSON.stringify(
      {
        chrome: await send('Browser.getVersion'),
        compareMarks: markCount,
        catalogueSha256: createHash('sha256').update(downloadedCat).digest('hex'),
        oracleByteEqual: true,
        tsRefusedUnderTsx: true,
        exceptions: exceptions.length,
      },
      null,
      2,
    ),
  );
} finally {
  if (ws) ws.close();
  chrome.kill('SIGTERM');
  server.close();
  await delay(1000);
  fs.rmSync(tmp, { recursive: true, force: true });
}
