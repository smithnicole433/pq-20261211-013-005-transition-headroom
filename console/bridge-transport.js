import {action, block, duration, h3, node, paragraph} from './nodes.js';

export function bridgeTransport(host, plan, options) {
  const status = paragraph('等待接缝试听', {'data-bridge-state': true});
  const cursor = node('input', {type: 'range', min: 0, max: plan.frames, step: 1, value: 0,
    'aria-label': '接缝试听位置'});
  const meter = node('output', {'data-bridge-time': true}, duration(0, plan.sampleRate));
  const proof = block({});
  const listen = action('从头试听整条接缝', () => playback(0), {'data-bridge-listen': true});
  const resume = action('从定位点听', () => playback(Number(cursor.value)), {class: 'alt'});
  const pause = action('暂停', () => current?.pause(), {class: 'alt'});
  pause.disabled = true;
  const commands = block({class: 'controls'}, listen, resume, pause);
  const overlapMark = action('跳到搭接起点（' + duration(plan.offsetFrames, plan.sampleRate) + '）',
    () => jump(plan.offsetFrames), {class: 'alt', 'data-bridge-overlap': true});
  let current;
  let blocked = false;
  let playing = false;

  async function playback(from) {
    if (blocked || options.signal.aborted) return;
    try {
      if (!current) {
        const {bridgePlayer} = await import('./bridge-audio.js');
        if (options.signal.aborted || blocked) return;
        current ??= bridgePlayer(plan, {
          signal: options.signal, time: showFrame, state: showStatus, done: finish, error: fail,
        });
      }
      await current.play(from);
    } catch (error) {
      fail(error);
    }
  }

  function showFrame(frame) {
    cursor.value = frame;
    meter.value = duration(frame, plan.sampleRate);
  }

  function jump(frame) {
    showFrame(frame);
    current?.seek(frame);
  }

  function showStatus(message, ready) {
    status.classList.remove('error');
    status.textContent = message;
    playing = ready;
    pause.disabled = !ready || blocked;
  }

  function fail(error) {
    if (options.signal.aborted) return;
    showStatus(error.message, false);
    status.classList.add('error');
  }

  function finish(result) {
    if (blocked || options.dirty()) {
      proof.replaceChildren(paragraph('搭接设置已变化，本次结果不能用于确认，请保存后重听。',
        {class: 'desc', 'data-bridge-stale': true}));
      return;
    }
    proof.replaceChildren(paragraph('已完整试听接缝 · 左 ' + result.peaks[0].toFixed(3) +
      ' / 右 ' + result.peaks[1].toFixed(3), {'data-bridge-measured': true}));
    if (plan.signal.safe) {
      proof.append(action('确认本次接缝', () => options.confirm(result), {'data-bridge-confirm': true}));
    } else {
      proof.append(paragraph('接缝超出安全线，不能确认；请调整搭接或让声后保存重听。',
        {class: 'error', 'data-bridge-unsafe': true}));
    }
  }

  cursor.addEventListener('input', () => jump(Number(cursor.value)));
  host.replaceChildren(h3('接缝完整试听'),
    status, commands,
    node('label', {}, '接缝位置', cursor, meter),
    block({class: 'controls'}, overlapMark), proof);

  return locked => {
    blocked = locked;
    if (blocked && playing) current?.pause();
    for (const button of [cursor, listen, resume]) button.disabled = blocked;
    pause.disabled = blocked || !playing;
    if (blocked) proof.replaceChildren();
  };
}
