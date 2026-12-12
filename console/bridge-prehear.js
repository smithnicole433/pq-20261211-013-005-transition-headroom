import {action, block, duration, h3, paragraph} from './nodes.js';

function cueMarks(plan) {
  const marks = [];
  for (const lane of plan.lanes) {
    if (lane.origin !== 'tail' || lane.role !== 'signal') continue;
    for (const cue of lane.cues) {
      marks.push({frame: lane.startFrame + cue.frame, label: lane.label + ' · ' + cue.label});
    }
  }
  return marks.sort((a, b) => a.frame - b.frame);
}

export async function prehearWindow(host, plan, options) {
  const {bridgePlayer} = await import('./bridge-audio.js');
  const marks = cueMarks(plan);
  const firstCue = marks[0]?.frame ?? plan.offsetFrames;
  const from = Math.max(0, plan.offsetFrames - Math.round(plan.sampleRate * .9));
  const until = Math.min(plan.frames, firstCue + Math.round(plan.sampleRate * 1.2));
  const area = block({class: 'card', 'data-prehear-window': true},
    h3('过渡窗口预听'),
    paragraph('窗口 ' + duration(from, plan.sampleRate) + ' 至 ' + duration(until, plan.sampleRate) +
      ' · 前场背景在搭接内让声至 ' + Math.round(plan.duck * 100) + '%，便于听清后场第一句提示。',
      {class: 'desc'}));
  const slice = {
    ...plan,
    frames: until,
    lanes: plan.lanes.map(lane => ({...lane})),
  };
  const lifetime = new AbortController();
  const signal = AbortSignal.any([options.signal, lifetime.signal]);
  const player = bridgePlayer(slice, {
    signal,
    allowPartial: true,
    time: () => {},
    state: message => area.append(paragraph(message, {class: 'desc'})),
    done: () => area.append(paragraph('预听窗口结束，预听不能用于接缝确认。',
      {class: 'desc', 'data-prehear-done': true})),
    error: error => area.append(paragraph(error.message, {class: 'error'})),
  });
  const controls = block({class: 'controls'},
    action('播放过渡窗口', () => player.play(from), {'data-prehear-play': true}),
    action('停', () => player.pause(), {class: 'alt'}));
  const cueButtons = block({class: 'controls'},
    ...marks.slice(0, 3).map(mark => action(mark.label + ' · ' + duration(mark.frame, plan.sampleRate),
      () => player.play(Math.max(from, mark.frame - Math.round(plan.sampleRate * .35))),
      {class: 'alt', 'data-prehear-cue': mark.frame})));
  host.replaceChildren(area, controls, cueButtons);
  return {close: () => lifetime.abort()};
}
