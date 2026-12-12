import assert from 'node:assert/strict';
import {test} from 'node:test';
import {bridgePlan, bridgeAudition, maxOverlapMs, minDuck} from '../programme/bridge.js';
import {readSamples} from '../media/wave.js';
import {ceiling, programme} from '../programme/mix.js';
import {dispatchBridgeSlip} from '../programme/report.js';
import {clock, local, measured} from './harness.js';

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

function pair(desk) {
  const head = issue(desk, 'arch', headMix, 'head', '门楼晚场');
  const tail = issue(desk, 'turn', tailMix, 'tail', '转角晚场');
  return {head, tail};
}

test('a bridge joins two safe releases and only the overlap can introduce a breach', t => {
  const desk = local(t);
  const {head, tail} = pair(desk);
  assert.equal(head.plan.signal.safe, true);
  assert.equal(tail.plan.signal.safe, true);
  const unsafe = bridgePlan(head, tail, {overlap: 300, duck: 100});
  assert.equal(unsafe.signal.safe, false);
  assert.ok(unsafe.signal.firstBreach >= unsafe.offsetFrames);
  assert.ok(unsafe.signal.firstBreach < unsafe.offsetFrames + unsafe.overlapFrames);
  assert.ok(unsafe.signal.peaks[0] > ceiling);
  const tamed = bridgePlan(head, tail, {overlap: 300, duck: 55});
  assert.equal(tamed.signal.safe, true);
  assert.ok(tamed.signal.peaks[0] <= ceiling);
  assert.ok(tamed.signal.overlapPeak < unsafe.signal.overlapPeak);
  const adjacent = bridgePlan(head, tail, {overlap: 0, duck: 100});
  assert.equal(adjacent.signal.safe, true);
  assert.equal(adjacent.frames, head.plan.frames + tail.plan.frames);
});

test('bridge lanes keep both releases identifiable with source versions, offsets and ducking', t => {
  const desk = local(t);
  const {head, tail} = pair(desk);
  const plan = bridgePlan(head, tail, {overlap: 240, duck: 60});
  assert.equal(plan.lanes.length, 4);
  assert.deepEqual(plan.lanes.map(lane => lane.origin), ['head', 'head', 'tail', 'tail']);
  const headTexture = plan.lanes.find(lane => lane.origin === 'head' && lane.role === 'texture');
  assert.equal(headTexture.duckStart, plan.offsetFrames);
  assert.equal(headTexture.duckFrames, plan.overlapFrames);
  assert.equal(headTexture.duckFactor, 0.6);
  const tailSignal = plan.lanes.find(lane => lane.origin === 'tail' && lane.role === 'signal');
  assert.equal(tailSignal.startFrame, plan.offsetFrames + tail.plan.tracks[0].startFrame);
  assert.equal(tailSignal.duckFrames, 0);
  assert.deepEqual(plan.sources.map(source => source.id).sort(), ['chime', 'flute', 'paving', 'wings']);
  assert.equal(plan.head.key, head.key);
  assert.equal(plan.tail.fingerprint, tail.plan.fingerprint);
  const changed = bridgePlan(head, tail, {overlap: 241, duck: 60});
  assert.notEqual(plan.fingerprint, changed.fingerprint);
  const reDuck = bridgePlan(head, tail, {overlap: 240, duck: 70});
  assert.notEqual(plan.fingerprint, reDuck.fingerprint);
});

test('bridge peaks match an independent sample-by-sample mix including the ducking window', t => {
  const desk = local(t);
  const {head, tail} = pair(desk);
  const plan = bridgePlan(head, tail, {overlap: 350, duck: 62});
  const pcm = new Map(plan.sources.map(source => [source.id, readSamples(source.id)]));
  const peaks = [0, 0];
  let overlapPeak = 0;
  for (let frame = 0; frame < plan.frames; frame++) {
    const mix = [0, 0];
    for (const lane of plan.lanes) {
      const point = frame - lane.startFrame;
      if (point < 0 || point >= lane.frames) continue;
      const factor = lane.duckFrames && frame >= lane.duckStart &&
        frame < lane.duckStart + lane.duckFrames ? lane.duckFactor : 1;
      const unit = pcm.get(lane.sourceId)[point] / 32768 * factor;
      mix[0] += unit * lane.gains[0];
      mix[1] += unit * lane.gains[1];
    }
    for (let side = 0; side < 2; side++) peaks[side] = Math.max(peaks[side], Math.abs(mix[side]));
    if (frame >= plan.offsetFrames && frame < plan.offsetFrames + plan.overlapFrames) {
      overlapPeak = Math.max(overlapPeak, Math.abs(mix[0]), Math.abs(mix[1]));
    }
  }
  for (let side = 0; side < 2; side++) assert.ok(Math.abs(peaks[side] - plan.signal.peaks[side]) < 1e-12);
  assert.ok(Math.abs(overlapPeak - plan.signal.overlapPeak) < 1e-12);
});

test('bridge audition requires a full matching playback and refuses unsafe seams', t => {
  const desk = local(t);
  const {head, tail} = pair(desk);
  const unsafe = bridgePlan(head, tail, {overlap: 300, duck: 100});
  const proof = {fingerprint: unsafe.fingerprint, full: true, frames: unsafe.frames,
    peaks: unsafe.signal.peaks, digests: unsafe.sources.map(source => source.digest)};
  assert.throws(() => bridgeAudition(unsafe, proof, clock()().toISOString()), {code: 'too_loud'});
  const safe = bridgePlan(head, tail, {overlap: 300, duck: 55});
  const good = {...proof, fingerprint: safe.fingerprint, frames: safe.frames, peaks: safe.signal.peaks,
    digests: safe.sources.map(source => source.digest)};
  const receipt = bridgeAudition(safe, good, clock()().toISOString());
  assert.equal(receipt.full, true);
  assert.equal(receipt.fingerprint, safe.fingerprint);
  assert.throws(() => bridgeAudition(safe, {...good, full: false}), {code: 'incomplete'});
  assert.throws(() => bridgeAudition(safe, {...good, digests: good.digests.toReversed()}),
    {code: 'wrong_media'});
  assert.throws(() => bridgeAudition(safe, {...good, peaks: [0.1, 0.1]}), {code: 'mismatch'});
  assert.throws(() => bridgeAudition(safe, {...good, fingerprint: 'x'}), {code: 'old_mix'});
});

test('two releases from the same scene cannot form a bridge and settings stay bounded', t => {
  const desk = local(t);
  const head = issue(desk, 'arch', headMix, 'a', '门楼一');
  const other = programme('arch');
  const second = issue(desk, 'arch',
    [{id: 'chime', level: 60, pan: 10, delay: 0}, {id: 'paving', level: 50, pan: 20, delay: 50}],
    'b', '门楼二');
  assert.throws(() => bridgePlan(head, second, {overlap: 100, duck: 80}), {code: 'same_scene'});
  const tail = issue(desk, 'turn', tailMix, 't', '转角一');
  assert.throws(() => bridgePlan(head, tail, {overlap: maxOverlapMs + 1, duck: 80}), {code: 'bad_input'});
  assert.throws(() => bridgePlan(head, tail, {overlap: 100, duck: minDuck - 1}), {code: 'bad_input'});
  assert.throws(() => bridgePlan(null, tail, {overlap: 100, duck: 80}), {code: 'missing_release'});
  assert.ok(other.frames > 0);
});

test('the bridge text receipt identifies both original releases and the confirmed seam', t => {
  const desk = local(t);
  const {head, tail} = pair(desk);
  const plan = bridgePlan(head, tail, {overlap: 260, duck: 58});
  const record = {scope: head.key + '|' + tail.key, head: plan.head, tail: plan.tail, plan,
    rehearsal: {at: clock()().toISOString(), peaks: plan.signal.peaks, fingerprint: plan.fingerprint}};
  const text = dispatchBridgeSlip(record);
  assert.match(text, /换展接缝回执/u);
  assert.match(text, new RegExp(head.key, 'u'));
  assert.match(text, new RegExp(tail.key, 'u'));
  assert.match(text, new RegExp(head.plan.fingerprint, 'u'));
  assert.match(text, new RegExp(tail.plan.fingerprint, 'u'));
  assert.match(text, new RegExp(plan.fingerprint, 'u'));
  assert.match(text, /搭接 260 毫秒/u);
  assert.match(text, /让声至 0\.5800/u);
  assert.match(text, /前场 · 背景声 · 鸽铃声纹/u);
  assert.match(text, /后场 · 提示音 · 笛孔试音/u);
});
