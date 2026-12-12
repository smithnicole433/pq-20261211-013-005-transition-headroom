import assert from 'node:assert/strict';
import {test} from 'node:test';
import {measured, receiving} from './harness.js';

const headMix = [{id: 'chime', level: 55, pan: 0, delay: 0}, {id: 'wings', level: 95, pan: 0, delay: 0}];
const tailMix = [{id: 'flute', level: 95, pan: 0, delay: 0}, {id: 'paving', level: 55, pan: 0, delay: 0}];

async function issue(send, get, scene, mixes, key, name) {
  const revision = (await get('/api/desk/' + scene).then(r => r.json())).revision;
  await send(scene, 'save', {revision, tracks: mixes}, key + '-save-0001');
  const saved = await get('/api/desk/' + scene).then(r => r.json());
  await send(scene, 'hear', {revision: saved.revision, ...measured(saved.plan)}, key + '-hear-0001');
  await send(scene, 'issue', {revision: saved.revision, name}, key + '-issue-0001');
  const past = await get('/api/desk/' + scene + '/past').then(r => r.json());
  return past[0].key;
}

async function bridgeSend(url, action, data, key) {
  const response = await fetch(url + '/api/bridge/' + action, {
    method: 'POST', headers: {'content-type': 'application/json', 'x-operation': key},
    body: JSON.stringify(data),
  });
  return {status: response.status, result: await response.json()};
}

test('bridge endpoints expose options, persist the draft and serve an identifiable receipt', async t => {
  const {url, get, send} = await receiving(t, 'unused');
  const empty = await get('/api/bridge').then(r => r.json());
  assert.deepEqual(empty, {options: {arch: [], turn: []}, draft: null, confirmed: null});

  const headKey = await issue(send, get, 'arch', headMix, 'h1', '门楼晚场');
  const tailKey = await issue(send, get, 'turn', tailMix, 't1', '转角晚场');
  const save = await bridgeSend(url, 'bridge-save',
    {headKey, tailKey, overlap: 300, duck: 55}, 'bridge-save-http-1');
  assert.equal(save.status, 201);
  assert.equal(save.result.signal.safe, true);
  const plan = save.result.plan;
  assert.deepEqual(plan.sources.map(s => s.id).sort(), ['chime', 'flute', 'paving', 'wings']);

  const state = await get('/api/bridge').then(r => r.json());
  assert.equal(state.draft.plan.fingerprint, plan.fingerprint);
  assert.equal(state.confirmed, null);
  assert.equal(state.options.arch[0].key, headKey);

  const before = await get('/api/bridge/receipt.txt');
  assert.equal(before.status, 404);
  assert.equal((await before.json()).code, 'missing_bridge');

  const proof = {headKey, tailKey, fingerprint: plan.fingerprint, full: true, frames: plan.frames,
    peaks: plan.signal.peaks, digests: plan.sources.map(s => s.digest)};
  const heard = await bridgeSend(url, 'bridge-hear', proof, 'bridge-hear-http-1');
  assert.equal(heard.status, 201);
  const replay = await bridgeSend(url, 'bridge-hear', proof, 'bridge-hear-http-1');
  assert.equal(replay.status, 200);
  assert.equal(replay.result.reused, true);

  const receipt = await get('/api/bridge/receipt.txt');
  assert.equal(receipt.status, 200);
  assert.match(receipt.headers.get('content-disposition'), /bridge-receipt\.txt/u);
  const text = await receipt.text();
  assert.match(text, new RegExp(headKey, 'u'));
  assert.match(text, new RegExp(tailKey, 'u'));
  assert.match(text, new RegExp(plan.fingerprint, 'u'));
  assert.match(text, /换展接缝回执/u);

  // 接缝与原展次回执互不影响，原展次仍可单独取回
  const original = await get('/api/exhibitions/' + headKey + '.txt');
  assert.equal(original.status, 200);
  assert.match(await original.text(), /门楼晚场/u);
});

test('unsafe seam hearings and malformed bridge posts are rejected without confirmation', async t => {
  const {url, get, send} = await receiving(t, 'unused');
  const headKey = await issue(send, get, 'arch', headMix, 'h2', '门楼晚场');
  const tailKey = await issue(send, get, 'turn', tailMix, 't2', '转角晚场');
  const unsafe = await bridgeSend(url, 'bridge-save',
    {headKey, tailKey, overlap: 300, duck: 100}, 'bridge-save-http-2');
  assert.equal(unsafe.result.signal.safe, false);
  const plan = unsafe.result.plan;
  const proof = {headKey, tailKey, fingerprint: plan.fingerprint, full: true, frames: plan.frames,
    peaks: plan.signal.peaks, digests: plan.sources.map(s => s.digest)};
  const rejected = await bridgeSend(url, 'bridge-hear', proof, 'bridge-hear-http-2');
  assert.equal(rejected.status, 409);
  assert.equal(rejected.result.code, 'too_loud');
  assert.equal((await get('/api/bridge').then(r => r.json())).confirmed, null);

  const missing = await bridgeSend(url, 'bridge-save',
    {headKey: 'arch-99', tailKey, overlap: 100, duck: 80}, 'bridge-save-http-3');
  assert.equal(missing.status, 404);
  assert.equal(missing.result.code, 'missing_release');

  const unknown = await fetch(url + '/api/bridge/nope', {method: 'POST',
    headers: {'content-type': 'application/json', 'x-operation': 'bridge-bad-route-01'},
    body: JSON.stringify({})});
  assert.equal(unknown.status, 404);
});
