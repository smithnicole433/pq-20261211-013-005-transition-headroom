import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {programmeDesk} from '../programme/desk.js';
import {webDesk} from '../service/http.js';
import {trace, phases, stability, standard, waterfall} from './trace.js';
import {rehearsal} from './rehearse.js';

const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
const browser = await chromium.launch({args: ['--no-sandbox', '--disable-dev-shm-usage']});

async function verify(preset) {
  const desk = programmeDesk(':memory:');
  const running = webDesk(desk, resolve('dist', preset));
  running.listen(0, '127.0.0.1');
  await once(running, 'listening');
  const context = await browser.newContext({viewport: standard.viewport, isMobile: true, hasTouch: true, acceptDownloads: true});
  try {
    const origin = 'http://127.0.0.1:' + running.address().port;
    const page = await context.newPage();
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    const monitor = await trace(context, page, origin);
    const result = await rehearsal(page, origin, monitor);
    assert.deepEqual(failures, []);
    const groups = phases(result.rows);
    const current = result.final.display;
    assert.equal(current.viewport, standard.viewport.width);
    assert.equal(current.content, current.viewport);
    assert.ok(stability(current.layout) <= .1);
    assert.ok(!groups.entry.audio && !groups.setup.audio && !groups.waveform.audio);
    assert.ok(!groups['seam-open'].audio);
    assert.equal(groups.waveform.waveform.count, 1);
    for (const [phase, count] of [['unsafe-audio', 2], ['safe-audio', 2], ['archived', 2], ['turn-audio', 2],
      ['seam-play', 8], ['seam-prehear', 4]]) {
      assert.equal(groups[phase].audio.count, count, phase);
      assert.equal(groups[phase].audio.failed, 0, phase);
    }
    assert.deepEqual(result.rows.filter(row => row.phase === 'seam-open' && row.category === 'audio'), []);
    for (const phase of ['seam-play', 'seam-prehear']) {
      const paths = [...new Set(result.rows
        .filter(row => row.phase === phase && row.category === 'audio').map(row => row.path))].sort();
      assert.deepEqual(paths,
        ['/api/audio/chime/1.wav', '/api/audio/flute/1.wav', '/api/audio/paving/1.wav', '/api/audio/wings/1.wav'],
        phase);
    }
    if (preset === 'split') {
      for (const [module, phase] of [['desk', 'setup'], ['graph', 'waveform'], ['audio', 'unsafe-audio'],
        ['release', 'review'], ['bridge', 'seam-open'], ['bridge-transport', 'seam-open'],
        ['bridge-audio', 'seam-play'], ['bridge-prehear', 'seam-prehear']]) {
        const chunk = manifest.split.find(entry => entry.sources.includes('console/' + module + '.js'));
        assert.ok(chunk?.url.startsWith('chunks/'), module);
        assert.ok(result.rows.some(row => row.path === '/' + chunk.url && row.phase === phase), module);
      }
      // 预算窗口：从打开接缝面板到可开始复核第一个提示（点击试听）之前
      const seamScripts = result.rows.filter(row =>
        row.category === 'script' && row.phase === 'seam-open')
        .reduce((sum, row) => sum + row.wire, 0);
      assert.ok(seamScripts <= 14000, '接缝面板额外 JavaScript 传输 ' + seamScripts + ' 字节超过 14000');
      result.seamScriptWire = seamScripts;
    }
    return {groups, layout: stability(current.layout), initial: result.initial, final: result.final,
      original: result.original, timeline: waterfall(result.rows),
      seamScriptWire: result.seamScriptWire ?? null};
  } finally {
    await context.close();
    await new Promise((resolve, reject) => running.close(error => error ? reject(error) : resolve()));
    desk.close();
  }
}

try {
  const single = await verify('single');
  const split = await verify('split');
  assert.deepEqual(single.original, split.original);
  assert.ok(split.groups.entry.script.wire < single.groups.entry.script.wire * .62);
  assert.ok(split.seamScriptWire <= 14000);
  assert.equal(single.original.seamLabel, split.original.seamLabel);
  assert.deepEqual(single.original.seamPeaks, split.original.seamPeaks);
  assert.equal(single.original.seamReceipt, split.original.seamReceipt);
  const full = {standard, chromium: browser.version(), single, split};
  if (process.env.SOUND_REPORT) {
    const location = resolve(process.env.SOUND_REPORT);
    await mkdir(location, {recursive: true});
    await writeFile(resolve(location, 'trace.json'), JSON.stringify(full, null, 2) + '\n');
  }
  const summary = ({timeline, ...brief}) => ({...brief, requests: timeline.length});
  console.log(JSON.stringify({...full, single: summary(single), split: summary(split)}, null, 2));
} finally {
  await browser.close();
}
