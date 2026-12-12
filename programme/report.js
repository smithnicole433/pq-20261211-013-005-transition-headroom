function number(value) {
  return value.toFixed(4);
}

function point(frame, rate) {
  return (frame / rate).toFixed(3) + ' 秒';
}

function pairs(values) {
  return '左 ' + number(values[0]) + '，右 ' + number(values[1]);
}

function describe(track, rate) {
  const voice = track.role === 'signal' ? '提示音' : '背景声';
  const side = track.pan === 0 ? '居中' : (track.pan < 0 ? '向左 ' : '向右 ') + Math.abs(track.pan);
  const marks = track.cues.map(mark => '    ' + mark.label + ' · ' + point(track.startFrame + mark.frame, rate));
  return [
    voice + ' · ' + track.label + ' · ' + track.id + ' v' + track.generation,
    '  电平 ' + track.level + '% · ' + side,
    '  时段 ' + point(track.startFrame, rate) + ' 至 ' + point(track.startFrame + track.frames, rate),
    '  音源摘要 ' + track.digest,
    ...marks,
  ];
}

export function dispatchSlip(entry) {
  const {plan, rehearsal} = entry;
  return [
    entry.name,
    '展次 ' + entry.key + ' · 工作版 ' + entry.revision,
    '签发 ' + entry.at,
    '试听确认 ' + rehearsal.at,
    '出场时长 ' + point(plan.frames, plan.sampleRate),
    '声压峰值上限 ' + number(plan.signal.ceiling),
    '计划峰值 ' + pairs(plan.signal.peaks),
    '试听峰值 ' + pairs(rehearsal.peaks),
    '计划摘要 ' + plan.fingerprint,
    '',
    ...plan.tracks.flatMap(track => describe(track, plan.sampleRate)),
    '',
  ].join('\n');
}

function laneLine(lane, rate) {
  const side = lane.pan === 0 ? '居中' : (lane.pan < 0 ? '向左 ' : '向右 ') + Math.abs(lane.pan);
  const origin = lane.origin === 'head' ? '前场' : '后场';
  const duck = lane.duckFrames
    ? ' · 搭接内让声至 ' + number(lane.duckFactor)
    : '';
  return origin + ' · ' + (lane.role === 'signal' ? '提示音' : '背景声') + ' · ' + lane.label +
    ' · ' + lane.sourceId + ' v' + lane.generation +
    '\n  电平 ' + lane.level + '% · ' + side +
    '\n  时段 ' + point(lane.startFrame, rate) + ' 至 ' + point(lane.startFrame + lane.frames, rate) +
    duck +
    '\n  音源摘要 ' + lane.digest;
}

export function dispatchBridgeSlip(record) {
  const {plan, rehearsal} = record;
  return [
    '换展接缝回执',
    '接缝 ' + record.scope,
    '前场 ' + record.head.key + ' · ' + record.head.name + ' · 摘要 ' + record.head.fingerprint,
    '后场 ' + record.tail.key + ' · ' + record.tail.name + ' · 摘要 ' + record.tail.fingerprint,
    '搭接 ' + (plan.overlapFrames / plan.sampleRate * 1000).toFixed(0) + ' 毫秒 · 背景让声 ' +
      Math.round(plan.duck * 100) + '%',
    '接缝确认 ' + rehearsal.at,
    '总时长 ' + point(plan.frames, plan.sampleRate),
    '声压峰值上限 ' + number(plan.signal.ceiling),
    '接缝计划峰值 ' + pairs(plan.signal.peaks),
    '接缝实听峰值 ' + pairs(rehearsal.peaks),
    '搭接窗口峰值 ' + pairs([plan.signal.overlapPeak, plan.signal.overlapPeak]),
    '接缝摘要 ' + plan.fingerprint,
    '',
    ...plan.lanes.map(lane => laneLine(lane, plan.sampleRate)),
    '',
  ].join('\n');
}
