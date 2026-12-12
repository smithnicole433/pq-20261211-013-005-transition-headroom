import {request, soundUrl} from './api.js';

function dataView(bytes) {
  return new DataView(bytes);
}

function checkWave(bytes, source, rate) {
  const view = dataView(bytes);
  const riff = view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645;
  if (!riff || bytes.byteLength !== 44 + source.frames * 2 ||
    view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1 ||
    view.getUint32(24, true) !== rate || view.getUint16(34, true) !== 16) {
    throw new Error('声纹尺寸与接缝计划不一致');
  }
  return view;
}

async function digest(bytes) {
  const values = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(values, unit => unit.toString(16).padStart(2, '0')).join('');
}

async function load(source, rate, signal) {
  const response = await request(soundUrl(source), {signal});
  const bytes = await response.arrayBuffer();
  const given = await digest(bytes);
  if (given !== source.digest) throw new Error('收到的声纹与已签场次不一致');
  const view = checkWave(bytes, source, rate);
  const pcm = new Float32Array(source.frames);
  for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(44 + i * 2, true) / 32768;
  return {source, pcm, digest: given};
}

export async function bridgeReady(plan, signal) {
  return Promise.all(plan.sources.map(source => load(source, plan.sampleRate, signal)));
}

function factorAt(lane, frame) {
  if (lane.duckFrames && frame >= lane.duckStart && frame < lane.duckStart + lane.duckFrames) {
    return lane.duckFactor;
  }
  return 1;
}

function bridgeLanesAt(lanes, from, until) {
  const touched = [];
  for (const lane of lanes) {
    const first = Math.max(from, lane.startFrame);
    const last = Math.min(until, lane.startFrame + lane.frames);
    if (first < last) touched.push({lane, sourceFrame: first - lane.startFrame, cursor: first - from});
  }
  return touched;
}

export function cueBridge(context, assets, plan, origin, startAt) {
  const rate = plan.sampleRate;
  const bus = context.createChannelMerger(2);
  bus.connect(context.destination);
  const sounding = [];
  for (const {lane, cursor, sourceFrame} of bridgeLanesAt(plan.lanes, startAt, Infinity)) {
    const {pcm} = assets.find(asset => asset.source.id === lane.sourceId);
    const source = context.createBufferSource();
    const native = context.createBuffer(1, pcm.length, rate);
    native.copyToChannel(pcm, 0);
    source.buffer = native;
    const duckStart = lane.duckFrames ? lane.duckStart : null;
    const duckEnd = duckStart === null ? null : duckStart + lane.duckFrames;
    for (let side = 0; side < lane.gains.length; side++) {
      const gain = context.createGain();
      const base = lane.gains[side];
      gain.gain.value = base * factorAt(lane, startAt);
      // 让声窗口的边界按 Web Audio 时钟做硬切换，与服务端逐帧计划一致
      if (duckStart !== null) {
        const enter = duckStart / rate;
        const leave = duckEnd / rate;
        if (duckStart > startAt) {
          gain.gain.setValueAtTime(base, origin + enter);
          gain.gain.setValueAtTime(base * lane.duckFactor, origin + enter + 1 / rate);
        }
        if (duckEnd > startAt) {
          gain.gain.setValueAtTime(base, origin + leave);
        }
      }
      source.connect(gain).connect(bus, 0, side);
    }
    source.start(origin + cursor / rate, sourceFrame / rate);
    sounding.push(source);
  }
  return {sounding, disconnect: () => bus.disconnect()};
}

export async function measureBridge(plan, assets) {
  const context = new OfflineAudioContext(2, plan.frames, plan.sampleRate);
  cueBridge(context, assets, plan, 0, 0);
  const data = await context.startRendering();
  const peaks = Array.from({length: data.numberOfChannels}, (_, side) => {
    let maximum = 0;
    for (const i of data.getChannelData(side)) maximum = Math.max(maximum, Math.abs(i));
    return maximum;
  });
  return {fingerprint: plan.fingerprint, frames: data.length, peaks,
    digests: assets.map(asset => asset.digest)};
}

function tickAt(context, origin, frame, rate, limit) {
  const started = Math.max(0, context.currentTime - origin);
  return Math.min(limit, frame + Math.floor(started * rate));
}

export function bridgePlayer(plan, hooks) {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([hooks.signal, lifetime.signal]);
  let audio = null;
  let current = null;
  let file;
  let cursor = 0;
  let token = 0;
  let job;
  let heard;

  function cancel(keepPosition) {
    token++;
    cancelAnimationFrame(job);
    if (current) {
      if (keepPosition) cursor = current.position();
      for (const source of current.sounding) source.stop();
      current.disconnect();
      current = null;
    }
  }

  async function play(from = cursor) {
    cancel(false);
    const mine = token;
    const startAt = from >= plan.frames ? 0 : from;
    try {
      hooks.state('正在准备接缝声纹…', false);
      if (!audio) audio = new AudioContext({sampleRate: plan.sampleRate});
      await audio.resume();
      file ??= bridgeReady(plan, signal).catch(error => {
        file = null;
        throw error;
      });
      const assets = await file;
      if (token !== mine || signal.aborted) return;
      const heardRender = measureBridge(plan, assets);
      heardRender.catch(() => {});
      const origin = audio.currentTime + .055;
      const graph = cueBridge(audio, assets, plan, origin, startAt);
      const position = () => tickAt(audio, origin, startAt, plan.sampleRate, plan.frames);
      current = {...graph, position};
      hooks.state('正在播放接缝', true);
      function update() {
        if (mine !== token || signal.aborted) return;
        cursor = position();
        hooks.time(cursor);
        if (cursor < plan.frames) {
          job = requestAnimationFrame(update);
          return;
        }
        current.disconnect();
        current = null;
        hooks.state('已播到末尾', false);
        if (startAt === 0 || hooks.allowPartial) {
          heardRender.then(result => {
            if (mine !== token || signal.aborted) return;
            heard = {...result, full: startAt === 0};
            hooks.done(heard);
          }).catch(hooks.error);
        }
      }
      job = requestAnimationFrame(update);
    } catch (error) {
      if (!signal.aborted && mine === token) hooks.error(error);
    }
  }

  function pause() {
    cancel(true);
    hooks.time(cursor);
    hooks.state('已暂停', false);
  }

  function seek(frame) {
    const wasPlaying = current !== null;
    cancel(false);
    cursor = frame;
    hooks.time(cursor);
    if (wasPlaying) play(cursor);
    else hooks.state('已定位', false);
  }

  function close() {
    lifetime.abort();
    cancel(false);
    if (audio) audio.close().catch(() => {});
  }

  hooks.signal.addEventListener('abort', close, {once: true});
  return {play, pause, seek, close, heard: () => heard};
}
