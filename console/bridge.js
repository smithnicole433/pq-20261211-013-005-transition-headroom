import {bridgeRequest, query} from './api.js';
import {action, block, duration, h3, node, paragraph} from './nodes.js';

function number(label, name, min, max, value) {
  return node('label', {}, label,
    node('input', {type: 'number', name, min, max, value, step: 1, required: true}));
}

function releaseGroup(title, field, options, chosen) {
  const select = node('select', {name: field},
    ...options.map(item => node('option', {value: item.key}, item.name + '（' + item.key + '）')));
  if (chosen && options.some(item => item.key === chosen)) select.value = chosen;
  return node('fieldset', {'data-bridge-field': field}, node('legend', {}, title), select);
}

export async function bridgePanel(host, signal) {
  const state = await query('bridge', signal);
  let draft = state.draft;
  let confirmed = state.confirmed;
  let dirty = false;
  let busy = false;
  let plan = draft?.plan;
  let renderAudition;
  let prehear;

  const proof = block({'data-bridge-proof': true});
  const prehearArea = block({'data-prehear': true});
  const auditionArea = block({'data-bridge-transport': true});
  const status = paragraph('', {class: 'desc', 'data-bridge-status': true});
  const recordArea = block({class: 'card'}, h3('已确认接缝'));

  function message(text, failure = false) {
    status.className = failure ? 'error' : 'desc';
    status.textContent = text;
  }

  const headChosen = draft?.head.key ?? state.options.arch?.[0]?.key ?? '';
  const tailChosen = draft?.tail.key ?? state.options.turn?.[0]?.key ?? '';
  const form = node('form', {},
    releaseGroup('前场（先播）', 'headKey', state.options.arch ?? [], headChosen),
    releaseGroup('后场（后播）', 'tailKey', state.options.turn ?? [], tailChosen),
    number('搭接毫秒（0–600）', 'overlap', 0, 600, draft?.plan.overlap ?? 300),
    number('搭接内前场背景让声 %（20–100）', 'duck', 20, 100,
      draft ? Math.round(draft.plan.duck * 100) : 60),
    block({class: 'controls'}, node('button', {type: 'submit', 'data-bridge-save': true}, '保存搭接窗口')));

  function readForm() {
    const value = name => form.querySelector('[name="' + name + '"]').value;
    return {
      headKey: value('headKey'),
      tailKey: value('tailKey'),
      overlap: Number(value('overlap')),
      duck: Number(value('duck')),
    };
  }

  form.addEventListener('input', () => {
    dirty = true;
    renderAudition?.(true);
    prehear?.close();
    prehear = null;
    prehearArea.replaceChildren();
    message('搭接设置已改动，请先保存再试听这一版接缝。');
  });

  async function send(actionName, input) {
    if (busy) return undefined;
    busy = true;
    const key = crypto.randomUUID();
    message('正在确认接缝操作…');
    try {
      return await bridgeRequest(actionName, input, key);
    } catch (error) {
      message(error.message, true);
      throw error;
    } finally {
      busy = false;
    }
  }

  function renderRecord() {
    recordArea.replaceChildren(h3('已确认接缝'),
      confirmed ? paragraph(confirmed.head.key + ' → ' + confirmed.tail.key + ' · 搭接 ' +
        confirmed.plan.overlap + ' 毫秒 · ' + confirmed.rehearsal.at, {'data-bridge-record': true})
        : paragraph('尚无确认过的接缝。', {class: 'desc'}));
  }

  function confirmProof() {
    const saved = confirmed && confirmed.plan.fingerprint === plan.fingerprint;
    proof.replaceChildren(
      paragraph(plan.signal.safe ? '接缝叠加处于安全线内。' :
        '接缝叠加超出安全线，首次在 ' + duration(plan.signal.firstBreach, plan.sampleRate) +
        '，请缩短搭接或加大让声。',
      {class: plan.signal.safe ? 'signal' : 'signal error', 'data-warning': String(!plan.signal.safe)}),
      paragraph('搭接窗口峰值 左 ' + plan.signal.overlapPeak.toFixed(3) +
        ' / 右 ' + plan.signal.overlapPeak.toFixed(3), {class: 'desc'}));
    if (saved) {
      const link = node('a', {href: '/api/bridge/receipt.txt', download: 'bridge-receipt.txt'}, '下载接缝回执');
      proof.append(paragraph('当前接缝已用本版完整试听确认 · ' + confirmed.rehearsal.at,
        {'data-bridge-confirmed': true}),
        paragraph('回执包含前场 ' + confirmed.head.key + ' 与后场 ' + confirmed.tail.key +
          ' 的编号、摘要及本接缝摘要。', {class: 'desc'}),
        block({class: 'controls'}, link));
    } else if (confirmed) {
      proof.append(paragraph('已确认的是另一版搭接，调整后须重新完整试听。', {class: 'desc'}));
    }
  }

  async function mountAudition() {
    auditionArea.textContent = '正在开启接缝试听…';
    try {
      const {bridgeTransport} = await import('./bridge-transport.js');
      if (signal.aborted) return;
      renderAudition = bridgeTransport(auditionArea, plan, {
        signal,
        dirty: () => dirty,
        confirm: async result => {
          const output = await send('bridge-hear', {
            headKey: plan.head.key, tailKey: plan.tail.key, ...result,
          });
          if (!output) return;
          confirmed = {plan, rehearsal: output.rehearsal, scope: output.scope,
            head: plan.head, tail: plan.tail};
          message('接缝确认已记录。');
          confirmProof();
          renderRecord();
        },
      });
      renderAudition(dirty);
      confirmProof();
    } catch (error) {
      if (!signal.aborted) auditionArea.textContent = error.message;
    }
  }

  async function openPrehear() {
    if (!plan || dirty) return;
    prehear?.close();
    prehearArea.textContent = '正在准备预听…';
    try {
      const {prehearWindow} = await import('./bridge-prehear.js');
      if (signal.aborted) return;
      prehear = await prehearWindow(prehearArea, plan, {signal});
    } catch (error) {
      if (!signal.aborted) prehearArea.textContent = error.message;
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('[data-bridge-save]');
    button.disabled = true;
    try {
      const input = readForm();
      const result = await send('bridge-save', input);
      if (!result) return;
      draft = {plan: result.plan, rehearsal: null, scope: result.scope,
        head: result.plan.head, tail: result.plan.tail};
      plan = result.plan;
      dirty = false;
      message('搭接窗口已保存，可预听前场余音或完整试听接缝。');
      await mountAudition();
    } catch {
      // 错误已显示在状态栏
    } finally {
      button.disabled = false;
    }
  });

  host.replaceChildren(h3('换展接缝'),
    paragraph('从两份已签场次选择过渡窗口。原展次独立回执继续有效，可在「展次与签发」单独复听。', {class: 'desc'}),
    form, status, prehearArea,
    block({class: 'controls'},
      action('预听前场余音与后场第一句', openPrehear, {'data-bridge-prehear': true})),
    auditionArea, proof, recordArea);

  renderRecord();
  if (draft) {
    mountAudition();
  } else {
    proof.replaceChildren(paragraph('两份原展次各自合格后，仍需在此复核接缝。'));
    auditionArea.replaceChildren(paragraph('保存搭接窗口后才能试听接缝。', {class: 'desc'}));
  }
}
