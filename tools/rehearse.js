import assert from 'node:assert/strict';

const exact = (page, attribute, value) => page.locator('[data-' + attribute + (value ? '="' + value + '"' : '') + ']');

async function flag(page, action) {
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('办理已确认')
    || document.getElementById('status').textContent.includes('已找回原操作回执'));
  return action;
}

async function operation(page, button, name, expected = 201) {
  const received = page.waitForResponse(response => response.url().endsWith('/' + name));
  await button.click();
  const reply = await received;
  assert.equal(reply.status(), expected, await reply.text());
  await flag(page);
  return reply.json();
}

async function rehear(page, scoped = page) {
  await exact(scoped, 'listen').click();
  await exact(scoped, 'measured').waitFor();
  return exact(scoped, 'measured').textContent();
}

async function controls(page, group, patch) {
  const section = exact(page, 'role', group);
  for (const [name, value] of Object.entries(patch)) {
    const item = section.locator('[name="' + name + '"]');
    if (name === 'source') await item.selectOption(value);
    else await item.fill(String(value));
  }
}

async function issueThroughLostReply(page, origin) {
  let prior;
  await page.route('**/api/desk/*/issue', async route => {
    const reply = await route.fetch();
    assert.equal(reply.status(), 201);
    prior = await reply.json();
    await route.abort('failed');
  }, {times: 1});
  await exact(page, 'issue').click();
  const fallback = page.getByRole('button', {name: '核对原操作'});
  await fallback.waitFor();
  const replay = await operation(page, fallback, 'issue', 200);
  assert.deepEqual(replay, {...prior, reused: true});
  const entries = await page.request.get(origin + '/api/desk/arch/past').then(reply => reply.json());
  assert.equal(entries.length, 1);
  return replay.exhibition;
}

export async function rehearsal(page, origin, monitor) {
  await page.goto(origin, {waitUntil: 'load'});
  await exact(page, 'scene', 'arch').waitFor({state: 'visible'});
  const initial = await monitor.metrics();
  monitor.boundary('setup');
  await exact(page, 'scene', 'arch').click();
  await exact(page, 'desk', 'arch').waitFor();
  await controls(page, 'signal', {level: 100, pan: -100});
  await controls(page, 'texture', {level: 100, pan: -100, delay: 0});
  const strong = await operation(page, exact(page, 'save'), 'save');
  assert.equal(strong.signal.safe, false);
  await exact(page, 'audition').click();

  monitor.boundary('waveform');
  await exact(page, 'graph', 'chime').click();
  await page.getByRole('button', {name: /第一击/u}).waitFor();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas');
    if (!canvas) return false;
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(x => x > 0);
  });

  monitor.boundary('unsafe-audio');
  const strongLabel = await rehear(page);
  const loudProof = await operation(page, exact(page, 'confirm'), 'hear');
  assert.equal(loudProof.rehearsal.full, true);
  monitor.boundary('review');
  await exact(page, 'gallery').click();
  await exact(page, 'issue').waitFor();
  assert.equal(await exact(page, 'issue').isDisabled(), true);

  monitor.boundary('revision');
  await controls(page, 'signal', {level: 55, pan: 0});
  await controls(page, 'texture', {source: 'wings', level: 95, pan: 0, delay: 0});
  const safe = await operation(page, exact(page, 'save'), 'save');
  assert.equal(safe.signal.safe, true);
  assert.equal(safe.rehearsal, null);
  assert.equal(await exact(page, 'issue').isDisabled(), true);
  await exact(page, 'audition').click();

  monitor.boundary('safe-audio');
  const safeLabel = await rehear(page);
  const approved = await operation(page, exact(page, 'confirm'), 'hear');
  monitor.boundary('issue');
  await exact(page, 'gallery').click();
  await page.locator('input[name="exhibit"]').fill('门楼晚场');
  const released = await issueThroughLostReply(page, origin);

  await controls(page, 'signal', {level: 56});
  await operation(page, exact(page, 'save'), 'save');
  monitor.boundary('archived');
  await exact(page, 'archived', released.key).click();
  const archive = page.locator('#desk [data-audience]');
  await exact(archive, 'exhibition', released.key).waitFor();
  await exact(archive, 'slip').click();
  await archive.getByText('完整试听', {exact: false}).waitFor();
  const download = page.waitForEvent('download');
  await archive.getByRole('link', {name: '下载回执'}).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), released.key + '.txt');
  const slip = await file.createReadStream();
  const pieces = [];
  for await (const piece of slip) pieces.push(piece);
  assert.match(Buffer.concat(pieces).toString(), /提示音 · 铜片试音/u);
  const restored = await rehear(page, archive);
  assert.equal(restored, safeLabel);
  const entry = await page.request.get(origin + '/api/exhibitions/' + released.key).then(reply => reply.json());
  assert.equal(entry.revision, safe.revision);
  assert.equal(entry.rehearsal.fingerprint, approved.rehearsal.fingerprint);

  const seam = await runSeam(page, origin, monitor, released.key);
  return {
    initial, final: await monitor.metrics(),
    original: {strongLabel, firstBreach: strong.signal.firstBreach, safeLabel, restored,
      peaks: entry.rehearsal.peaks, key: entry.key, revision: entry.revision, fingerprint: entry.plan.fingerprint,
      turnLabel: seam.turnLabel, seamLabel: seam.seamLabel, seamPeaks: seam.seamPeaks,
      headKey: seam.headKey, tailKey: seam.tailKey, seamReceipt: seam.receipt},
    rows: monitor.rows(),
  };
}

async function runSeam(page, origin, monitor, archKey) {
  await exact(page, 'scene', 'turn').click();
  await exact(page, 'desk', 'turn').waitFor();
  await controls(page, 'signal', {level: 88, pan: 0, delay: 0});
  await controls(page, 'texture', {level: 52, pan: 0, delay: 0});
  const turnSave = await operation(page, exact(page, 'save'), 'save');
  assert.equal(turnSave.signal.safe, true);
  await exact(page, 'audition').click();
  monitor.boundary('turn-audio');
  const turnLabel = await rehear(page);
  await operation(page, exact(page, 'confirm'), 'hear');
  await exact(page, 'gallery').click();
  await page.locator('input[name="exhibit"]').fill('转角晚场');
  await exact(page, 'issue').click();
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('办理已确认'));
  const turnKey = (await page.request.get(origin + '/api/desk/turn/past').then(reply => reply.json()))[0].key;

  monitor.boundary('seam-open');
  await exact(page, 'seam').click();
  await exact(page, 'bridge-proof').waitFor();
  await page.locator('[name="overlap"]').fill('300');
  await page.locator('[name="duck"]').fill('100');
  const unsafeSeam = await operation(page, exact(page, 'bridge-save'), 'bridge-save');
  assert.equal(unsafeSeam.signal.safe, false);
  await page.locator('[data-bridge-proof] [data-warning="true"]').waitFor();
  assert.equal(await page.locator('[data-bridge-confirm]').count(), 0);

  monitor.boundary('seam-play');
  await exact(page, 'bridge-listen').click();
  await exact(page, 'bridge-measured').waitFor();
  await exact(page, 'bridge-unsafe').waitFor();
  assert.equal(await page.locator('[data-bridge-confirm]').count(), 0);

  await page.locator('[name="overlap"]').fill('380');
  await page.locator('[name="duck"]').fill('55');
  const safeSeam = await operation(page, exact(page, 'bridge-save'), 'bridge-save');
  assert.equal(safeSeam.signal.safe, true);
  await page.locator('[data-bridge-proof] [data-warning="false"]').waitFor();
  // 改动搭接后，上一版试听留下的确认入口必须消失
  assert.equal(await page.locator('[data-bridge-confirm]').count(), 0);
  await exact(page, 'bridge-listen').click();
  await exact(page, 'bridge-measured').waitFor();
  const seamLabel = await exact(page, 'bridge-measured').textContent();
  await operation(page, exact(page, 'bridge-confirm'), 'bridge-hear');
  await exact(page, 'bridge-confirmed').waitFor();

  // 再改动搭接而不保存重听：确认入口不能继续使用
  await page.locator('[name="overlap"]').fill('460');
  assert.equal(await page.locator('[data-bridge-confirm]').count(), 0);
  await page.locator('[name="overlap"]').fill('380');
  await operation(page, exact(page, 'bridge-save'), 'bridge-save');
  await exact(page, 'bridge-confirmed').waitFor();

  monitor.boundary('seam-prehear');
  await exact(page, 'bridge-prehear').click();
  await exact(page, 'prehear-play').click();
  await exact(page, 'prehear-done').waitFor();
  assert.equal(await page.locator('[data-bridge-confirm]').count(), 0);

  const download = page.waitForEvent('download');
  await page.getByRole('link', {name: '下载接缝回执'}).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), 'bridge-receipt.txt');
  const slip = await file.createReadStream();
  const pieces = [];
  for await (const piece of slip) pieces.push(piece);
  const receipt = Buffer.concat(pieces).toString()
    .replace(/^接缝确认 .*$/mu, '接缝确认 <时间>');
  assert.match(receipt, new RegExp(archKey, 'u'));
  assert.match(receipt, new RegExp(turnKey, 'u'));
  assert.match(receipt, new RegExp(safeSeam.plan.fingerprint, 'u'));
  assert.match(receipt, /换展接缝回执/u);

  return {turnLabel, seamLabel, seamPeaks: safeSeam.plan.signal.peaks,
    headKey: archKey, tailKey: turnKey, receipt};
}
