import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {bridgePlan} from '../programme/bridge.js';
import {programmeDesk} from '../programme/desk.js';
import {local, measured, scratch} from './harness.js';

const headMix = [{id: 'chime', level: 55, pan: 0, delay: 0}, {id: 'wings', level: 95, pan: 0, delay: 0}];
const tailMix = [{id: 'flute', level: 95, pan: 0, delay: 0}, {id: 'paving', level: 55, pan: 0, delay: 0}];

function issue(desk, scene, mixes, key, name) {
  const base = desk.desk(scene).revision;
  desk.perform(scene, 'save', key + '-save-0001', {revision: base, tracks: mixes});
  const saved = desk.desk(scene);
  desk.perform(scene, 'hear', key + '-hear-0001', {revision: saved.revision, ...measured(saved.plan)});
  desk.perform(scene, 'issue', key + '-issue-0001', {revision: saved.revision, name});
  return desk.show(desk.history(scene)[0].key);
}

function releasePair(desk) {
  return {head: issue(desk, 'arch', headMix, 'h', '门楼晚场'),
    tail: issue(desk, 'turn', tailMix, 't', '转角晚场')};
}

test('bridge state starts empty and only signed releases are offered', t => {
  const desk = local(t);
  const state = desk.bridgeState();
  assert.deepEqual(state, {options: {arch: [], turn: []}, draft: null, confirmed: null});
  const head = issue(desk, 'arch', headMix, 'h1', '门楼晚场');
  const next = desk.bridgeState();
  assert.equal(next.options.arch.length, 1);
  assert.equal(next.options.turn.length, 0);
  assert.equal(next.options.arch[0].key, head.key);
  assert.ok(!('plan' in next.options.arch[0]));
});

test('a bridge save stores the plan, then only a matching full audition can confirm it', t => {
  const desk = local(t);
  const {head, tail} = releasePair(desk);
  const saved = desk.bridgePerform('bridge-save', 'bridge-save-one-0001',
    {headKey: head.key, tailKey: tail.key, overlap: 300, duck: 55});
  assert.equal(saved.signal.safe, true);
  assert.equal(saved.rehearsal, null);
  const state = desk.bridgeState();
  assert.equal(state.draft.scope, head.key + '|' + tail.key);
  assert.equal(state.confirmed, null);
  const plan = saved.plan;
  const proof = {headKey: head.key, tailKey: tail.key, fingerprint: plan.fingerprint, full: true,
    frames: plan.frames, peaks: plan.signal.peaks, digests: plan.sources.map(source => source.digest)};

  // 只试听原场/缺少完整接缝试听都不能确认
  assert.throws(() => desk.bridgePerform('bridge-hear', 'bridge-hear-bad-0001',
    {...proof, full: false}), {code: 'incomplete'});
  assert.throws(() => desk.bridgePerform('bridge-hear', 'bridge-hear-old-0001',
    {...proof, fingerprint: 'other'}), {code: 'old_mix'});
  assert.equal(desk.bridgeState().confirmed, null);

  const confirmed = desk.bridgePerform('bridge-hear', 'bridge-hear-good-0001', proof);
  assert.equal(confirmed.rehearsal.fingerprint, plan.fingerprint);
  assert.equal(confirmed.rehearsal.full, true);
  const record = desk.bridgeConfirmed();
  assert.equal(record.head.key, head.key);
  assert.equal(record.tail.key, tail.key);
  assert.equal(record.rehearsal.fingerprint, plan.fingerprint);

  // 同一办理号重复提交相同内容可取回原回执
  const replay = desk.bridgePerform('bridge-hear', 'bridge-hear-good-0001', proof);
  assert.equal(replay.reused, true);
  assert.deepEqual(replay.rehearsal, confirmed.rehearsal);
});

test('changing overlap or ducking invalidates the prior seam confirmation until the new version is heard', t => {
  const desk = local(t);
  const {head, tail} = releasePair(desk);
  const first = desk.bridgePerform('bridge-save', 'bridge-save-v1-0001',
    {headKey: head.key, tailKey: tail.key, overlap: 300, duck: 55});
  const proof1 = {headKey: head.key, tailKey: tail.key, fingerprint: first.plan.fingerprint, full: true,
    frames: first.plan.frames, peaks: first.plan.signal.peaks,
    digests: first.plan.sources.map(source => source.digest)};
  desk.bridgePerform('bridge-hear', 'bridge-hear-v1-0001', proof1);
  assert.equal(desk.bridgeConfirmed().rehearsal.fingerprint, first.plan.fingerprint);

  const second = desk.bridgePerform('bridge-save', 'bridge-save-v2-0001',
    {headKey: head.key, tailKey: tail.key, overlap: 420, duck: 50});
  assert.notEqual(second.plan.fingerprint, first.plan.fingerprint);
  // 旧一版的试听不能确认新接缝
  assert.throws(() => desk.bridgePerform('bridge-hear', 'bridge-hear-stale-0001', proof1),
    {code: 'old_mix'});
  // 已确认的仍是旧版，草稿已指向新版
  assert.equal(desk.bridgeConfirmed().plan.fingerprint, first.plan.fingerprint);
  assert.equal(desk.bridgeState().draft.plan.fingerprint, second.plan.fingerprint);

  const proof2 = {...proof1, fingerprint: second.plan.fingerprint, frames: second.plan.frames,
    peaks: second.plan.signal.peaks, digests: second.plan.sources.map(source => source.digest)};
  const done = desk.bridgePerform('bridge-hear', 'bridge-hear-v2-0001', proof2);
  assert.equal(done.rehearsal.fingerprint, second.plan.fingerprint);
  assert.equal(desk.bridgeConfirmed().plan.fingerprint, second.plan.fingerprint);
});

test('an unsafe overlap cannot be confirmed and switching releases opens a fresh seam scope', t => {
  const desk = local(t);
  const {head, tail} = releasePair(desk);
  const unsafe = desk.bridgePerform('bridge-save', 'bridge-save-loud-0001',
    {headKey: head.key, tailKey: tail.key, overlap: 300, duck: 100});
  assert.equal(unsafe.signal.safe, false);
  const plan = unsafe.plan;
  const proof = {headKey: head.key, tailKey: tail.key, fingerprint: plan.fingerprint, full: true,
    frames: plan.frames, peaks: plan.signal.peaks, digests: plan.sources.map(source => source.digest)};
  assert.throws(() => desk.bridgePerform('bridge-hear', 'bridge-hear-loud-0001', proof),
    {code: 'too_loud'});
  assert.equal(desk.bridgeConfirmed(), null);

  // 未先保存新窗口时，旧草稿不能用别的展次直接确认
  const otherHead = issue(desk, 'arch',
    [{id: 'chime', level: 60, pan: 10, delay: 0}, {id: 'paving', level: 50, pan: 20, delay: 50}],
    'h2', '门楼早场');
  assert.throws(() => desk.bridgePerform('bridge-hear', 'bridge-hear-scope-0001',
    {...proof, headKey: otherHead.key}), {code: 'missing_bridge'});

  // 更换两份展次后保存会覆盖草稿、另开 scope，不影响尚未产生的确认记录
  const replaced = desk.bridgePerform('bridge-save', 'bridge-save-scope-0001',
    {headKey: otherHead.key, tailKey: tail.key, overlap: 200, duck: 70});
  assert.notEqual(replaced.scope, unsafe.scope);
  assert.equal(desk.bridgeState().draft.scope, replaced.scope);
  assert.equal(desk.bridgeConfirmed(), null);
});

test('bridge planning and ledger use the identical combined peak values', t => {
  const desk = local(t);
  const {head, tail} = releasePair(desk);
  const direct = bridgePlan(head, tail, {overlap: 320, duck: 58});
  const saved = desk.bridgePerform('bridge-save', 'bridge-save-check-0001',
    {headKey: head.key, tailKey: tail.key, overlap: 320, duck: 58});
  assert.deepEqual(saved.plan.signal.peaks, direct.signal.peaks);
  assert.equal(saved.plan.fingerprint, direct.fingerprint);
  assert.equal(saved.plan.signal.overlapPeak, direct.signal.overlapPeak);
});

test('a confirmed seam survives a process restart and keeps both original release identities', async t => {
  const path = join(await scratch(t), 'bridge.sqlite');
  const first = programmeDesk(path);
  const head = issue(first, 'arch', headMix, 'h3', '门楼晚场');
  const tail = issue(first, 'turn', tailMix, 't3', '转角晚场');
  const saved = first.bridgePerform('bridge-save', 'bridge-restart-save-1',
    {headKey: head.key, tailKey: tail.key, overlap: 380, duck: 55});
  const proof = {headKey: head.key, tailKey: tail.key, fingerprint: saved.plan.fingerprint, full: true,
    frames: saved.plan.frames, peaks: saved.plan.signal.peaks,
    digests: saved.plan.sources.map(source => source.digest)};
  first.bridgePerform('bridge-hear', 'bridge-restart-hear-1', proof);
  first.close();

  const reopened = programmeDesk(path);
  t.after(() => reopened.close());
  const confirmed = reopened.bridgeConfirmed();
  assert.equal(confirmed.head.key, head.key);
  assert.equal(confirmed.tail.key, tail.key);
  assert.equal(confirmed.plan.fingerprint, saved.plan.fingerprint);
  assert.equal(confirmed.rehearsal.fingerprint, saved.plan.fingerprint);
  assert.equal(reopened.bridgeState().options.arch[0].key, head.key);
  // 原展次独立回执不受接缝账本影响
  assert.equal(reopened.show(head.key).rehearsal.full, true);
});
