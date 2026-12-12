import {createHash} from 'node:crypto';
import {sampleRate} from '../media/sources.js';
import {readSamples} from '../media/wave.js';
import {ceiling} from './mix.js';
import {check, checkedPeak, whole} from './contract.js';

export const maxOverlapMs = 600;
export const minDuck = 20;
const tolerance = .004;

function lane(track, origin, startFrame, duckStart, duckFrames, duckFactor) {
  return {
    id: origin + ':' + track.id,
    origin,
    sourceId: track.id,
    role: track.role,
    label: track.label,
    cues: track.cues,
    frames: track.frames,
    startFrame,
    gains: track.gains,
    level: track.level,
    pan: track.pan,
    generation: track.generation,
    digest: track.digest,
    duckStart,
    duckFrames,
    duckFactor,
  };
}

export function bridgePlan(head, tail, settings) {
  check(head && tail, 'missing_release', '请选择两份已签场次', 404);
  check(head.scene !== tail.scene, 'same_scene', '换展接缝需要两个不同展项的已签场次');
  check(head.plan.sampleRate === sampleRate && tail.plan.sampleRate === sampleRate,
    'bad_plan', '场次采样率与试播台不一致');
  const overlap = whole(settings?.overlap, 0, maxOverlapMs, '搭接毫秒');
  const duckPercent = whole(settings?.duck, minDuck, 100, '背景让声百分比');
  const overlapFrames = overlap * (sampleRate / 1000);
  const offsetFrames = head.plan.frames - overlapFrames;
  check(offsetFrames >= 0, 'bad_input', '搭接时长超过前场长度');
  const duckFactor = duckPercent / 100;
  const lanes = [
    ...head.plan.tracks.map(track => lane(track, 'head', track.startFrame,
      track.role === 'texture' ? offsetFrames : null,
      track.role === 'texture' ? overlapFrames : 0,
      track.role === 'texture' ? duckFactor : 1)),
    ...tail.plan.tracks.map(track => lane(track, 'tail',
      offsetFrames + track.startFrame, null, 0, 1)),
  ];
  const sources = [];
  for (const item of lanes) {
    if (!sources.some(source => source.id === item.sourceId)) {
      sources.push({id: item.sourceId, generation: item.generation, digest: item.digest, frames: item.frames});
    }
  }
  const frames = offsetFrames + tail.plan.frames;
  const signal = observe(lanes, sources, frames, offsetFrames, overlapFrames);
  const headInfo = releaseInfo(head);
  const tailInfo = releaseInfo(tail);
  const basis = {
    overlapFrames, duck: duckFactor, frames,
    head: headInfo, tail: tailInfo,
    lanes: lanes.map(item => ({id: item.id, sourceId: item.sourceId, origin: item.origin,
      startFrame: item.startFrame, frames: item.frames, gains: item.gains,
      duckStart: item.duckStart, duckFrames: item.duckFrames, duckFactor: item.duckFactor})),
  };
  const fingerprint = createHash('sha256').update(JSON.stringify(basis)).digest('hex');
  return {
    kind: 'bridge',
    sampleRate,
    frames,
    fingerprint,
    offsetFrames,
    overlapFrames,
    overlap,
    duck: duckFactor,
    lanes,
    sources,
    head: headInfo,
    tail: tailInfo,
    signal,
  };
}

function releaseInfo(record) {
  return {
    key: record.key,
    scene: record.scene,
    name: record.name,
    revision: record.revision,
    fingerprint: record.plan.fingerprint,
  };
}

function observe(lanes, sources, frames, offsetFrames, overlapFrames) {
  const pcm = new Map(sources.map(source => [source.id, readSamples(source.id)]));
  const peaks = [0, 0];
  let firstBreach = null;
  let overlapPeak = 0;
  for (let frame = 0; frame < frames; frame++) {
    const pair = [0, 0];
    for (const item of lanes) {
      const point = frame - item.startFrame;
      if (point >= 0 && point < item.frames) {
        let factor = 1;
        if (item.duckFrames && frame >= item.duckStart && frame < item.duckStart + item.duckFrames) {
          factor = item.duckFactor;
        }
        const unit = pcm.get(item.sourceId)[point] / 32768 * factor;
        pair[0] += unit * item.gains[0];
        pair[1] += unit * item.gains[1];
      }
    }
    const moment = Math.max(Math.abs(pair[0]), Math.abs(pair[1]));
    for (let side = 0; side < 2; side++) peaks[side] = Math.max(peaks[side], Math.abs(pair[side]));
    if (frame >= offsetFrames && frame < offsetFrames + overlapFrames) overlapPeak = Math.max(overlapPeak, moment);
    if (firstBreach === null && moment > ceiling) firstBreach = frame;
  }
  return {peaks, firstBreach, safe: firstBreach === null, ceiling, overlapPeak};
}

export function bridgeAudition(plan, input, at) {
  check(input.fingerprint === plan.fingerprint, 'old_mix', '试听过的搭接设置已经变化', 409);
  check(input.full === true, 'incomplete', '请从头听完这版接缝再确认', 409);
  check(Array.isArray(input.digests) && input.digests.length === plan.sources.length &&
    plan.sources.every((source, i) => source.digest === input.digests[i]),
  'wrong_media', '接缝试听音源与已签场次不一致', 409);
  check(Array.isArray(input.peaks) && input.peaks.length === 2, 'bad_peaks', '接缝试听缺少左右声道峰值');
  const peaks = input.peaks.map(checkedPeak);
  check(peaks.every((peak, side) => Math.abs(peak - plan.signal.peaks[side]) < tolerance),
    'mismatch', '实听接缝峰值与当前计划不一致', 409);
  whole(input.frames, plan.frames, plan.frames, '接缝试听采样数');
  check(plan.signal.safe, 'too_loud', '接缝叠加超出展厅安全线，请调整搭接或让声后重听', 409);
  return {
    fingerprint: plan.fingerprint,
    peaks,
    at,
    frames: input.frames,
    full: true,
    overlap: plan.overlap,
    digests: input.digests,
  };
}
