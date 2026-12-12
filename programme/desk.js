import {DatabaseSync} from 'node:sqlite';
import {scenes} from '../media/sources.js';
import {details, programme} from './mix.js';
import {release, audition, outline} from './proof.js';
import {bridgePlan, bridgeAudition, maxOverlapMs, minDuck} from './bridge.js';
import {check, whole} from './contract.js';

function exact(value) {
  if (Array.isArray(value)) return value.map(exact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, exact(value[key])]));
}

export function programmeDesk(database, clock = () => new Date()) {
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS drafts (scene TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS exhibitions (
      scene TEXT NOT NULL, sequence INTEGER NOT NULL, key TEXT NOT NULL UNIQUE, value TEXT NOT NULL,
      PRIMARY KEY(scene, sequence)
    );
    CREATE TABLE IF NOT EXISTS receipts (
      scene TEXT NOT NULL, request TEXT NOT NULL, input TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(scene, request)
    );
    CREATE TABLE IF NOT EXISTS bridges (scope TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const draftRow = db.prepare('SELECT value FROM drafts WHERE scene=?');
  const draftWrite = db.prepare('INSERT INTO drafts VALUES (?,?) ON CONFLICT(scene) DO UPDATE SET value=excluded.value');
  const showOne = db.prepare('SELECT value FROM exhibitions WHERE key=?');
  const showAll = db.prepare('SELECT value FROM exhibitions WHERE scene=? ORDER BY sequence DESC');
  const last = db.prepare('SELECT sequence,value FROM exhibitions WHERE scene=? ORDER BY sequence DESC LIMIT 1');
  const published = db.prepare('SELECT 1 AS issued FROM exhibitions WHERE scene=? AND json_extract(value,\'$.revision\')=?');
  const add = db.prepare('INSERT INTO exhibitions VALUES (?,?,?,?)');
  const receiptRow = db.prepare('SELECT input,value FROM receipts WHERE scene=? AND request=?');
  const receiptWrite = db.prepare('INSERT INTO receipts VALUES (?,?,?,?)');
  const bridgeRow = db.prepare('SELECT value FROM bridges WHERE scope=?');
  const bridgeWrite = db.prepare('INSERT INTO bridges VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET value=excluded.value');
  const decode = row => row ? JSON.parse(row.value) : null;
  const releaseInfo = record => ({
    key: record.key, scene: record.scene, name: record.name, revision: record.revision,
    fingerprint: record.plan.fingerprint,
  });

  function list() {
    return Object.values(scenes).map(scene => ({
      id: scene.id, label: scene.label, subtitle: scene.subtitle,
      latest: outline(decode(last.get(scene.id))),
    }));
  }

  function desk(id) {
    return details(id, decode(draftRow.get(id)), outline(decode(last.get(id))));
  }

  function show(key) {
    const entry = decode(showOne.get(key));
    check(entry, 'missing_release', '查不到该展次', 404);
    return entry;
  }

  function history(id) {
    check(Object.hasOwn(scenes, id), 'missing_scene', '查不到此展项', 404);
    return showAll.all(id).map(row => outline(decode(row)));
  }

  function releaseByKey(key) {
    check(typeof key === 'string' && /^[a-z]+-\d+$/u.test(key), 'bad_input', '展次编号不正确', 400);
    const entry = decode(showOne.get(key));
    check(entry, 'missing_release', '查不到该展次', 404);
    return entry;
  }

  function bridgeOptions() {
    const options = {};
    for (const scene of Object.keys(scenes)) {
      options[scene] = showAll.all(scene).map(row => outline(decode(row)));
    }
    return options;
  }

  function bridgeState() {
    return {options: bridgeOptions(), draft: decode(bridgeRow.get('draft')) ?? null,
      confirmed: decode(bridgeRow.get('confirmed')) ?? null};
  }

  function bridgePerform(action, request, input) {
    check(typeof request === 'string' && /^[A-Za-z0-9-]{8,80}$/u.test(request),
      'bad_request', '请提供接缝办理编号', 400);
    const stamp = JSON.stringify(exact({action, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = receiptRow.get('bridge', request);
      if (previous) {
        check(previous.input === stamp, 'request_conflict', '该编号已用于另一笔办理', 409);
        db.exec('COMMIT');
        return {...decode(previous), reused: true};
      }
      check(input.headKey && input.tailKey, 'bad_input', '请选择前场与后场展次', 400);
      const head = releaseByKey(input.headKey);
      const tail = releaseByKey(input.tailKey);
      const scope = [head.key, tail.key].sort().join('|');
      if (action === 'bridge-save') {
        whole(input.overlap, 0, maxOverlapMs, '搭接毫秒');
        whole(input.duck, minDuck, 100, '背景让声百分比');
        const plan = bridgePlan(head, tail, {overlap: input.overlap, duck: input.duck});
        // 更换两份展次即开新过渡窗口：直接覆盖草稿，旧确认保留为另一接缝的回执
        const draft = {scope, head: releaseInfo(head), tail: releaseInfo(tail), plan, rehearsal: null,
          at: clock().toISOString()};
        bridgeWrite.run('draft', JSON.stringify(draft));
        const result = {scope: draft.scope, signal: plan.signal, plan, rehearsal: null};
        receiptWrite.run('bridge', request, stamp, JSON.stringify(result));
        db.exec('COMMIT');
        return {...result, reused: false};
      }
      check(action === 'bridge-hear', 'missing_action', '没有这种接缝办理', 404);
      const draft = decode(bridgeRow.get('draft'));
      check(draft && draft.scope === scope, 'missing_bridge', '请先保存这一版搭接设置', 404);
      check(draft.head.key === head.key && draft.tail.key === tail.key, 'scope_changed',
        '过渡窗口的两份展次已经更换，请重新选择', 409);
      const rehearsal = bridgeAudition(draft.plan, input, clock().toISOString());
      const confirmed = {...draft, rehearsal, at: rehearsal.at};
      bridgeWrite.run('confirmed', JSON.stringify(confirmed));
      const result = {scope: confirmed.scope, signal: draft.plan.signal, plan: draft.plan, rehearsal};
      receiptWrite.run('bridge', request, stamp, JSON.stringify(result));
      db.exec('COMMIT');
      return {...result, reused: false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function bridgeConfirmed() {
    return decode(bridgeRow.get('confirmed'));
  }

  function perform(id, action, request, input) {
    check(typeof request === 'string' && /^[A-Za-z0-9-]{8,80}$/u.test(request),
      'bad_request', '请提供展次办理编号', 400);
    whole(input.revision, 0, Number.MAX_SAFE_INTEGER, '工作版号');
    const stamp = JSON.stringify(exact({action, input}));
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = receiptRow.get(id, request);
      if (previous) {
        check(previous.input === stamp, 'request_conflict', '该编号已用于另一笔办理', 409);
        db.exec('COMMIT');
        return {...decode(previous), reused: true};
      }
      const current = desk(id);
      check(input.revision === current.revision, 'stale_draft', '工作版已更新，请刷新查看', 409);
      const next = {revision: current.revision, plan: current.plan, rehearsal: current.rehearsal};
      const at = clock().toISOString();
      let exhibition = null;
      if (action === 'save') {
        const fresh = programme(id, input.tracks);
        check(fresh.fingerprint !== current.plan.fingerprint, 'same_mix', '展次设置没有变化', 409);
        next.plan = fresh;
        next.revision++;
        next.rehearsal = null;
      } else if (action === 'hear') {
        next.rehearsal = audition(current.plan, input, at);
      } else {
        check(action === 'issue', 'missing_action', '没有这种办理', 404);
        check(!published.get(id, current.revision), 'already_issued', '这个工作版已有展次', 409);
        const sequence = (last.get(id)?.sequence ?? 0) + 1;
        exhibition = release(id, current, input, sequence, at);
        add.run(id, sequence, exhibition.key, JSON.stringify(exhibition));
      }
      draftWrite.run(id, JSON.stringify(next));
      const result = {revision: next.revision, signal: next.plan.signal, rehearsal: next.rehearsal, exhibition: outline(exhibition)};
      receiptWrite.run(id, request, stamp, JSON.stringify(result));
      db.exec('COMMIT');
      return {...result, reused: false};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {list, desk, history, show, perform, bridgeState, bridgePerform, bridgeConfirmed,
    close: () => db.close()};
}
