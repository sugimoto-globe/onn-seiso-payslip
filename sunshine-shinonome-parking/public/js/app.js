// サンシャイン東雲 駐車場の予約カレンダー（画面）。
// 予約データはサーバー（Worker の Durable Object）にあり、この画面は表示と操作だけを担当する。

import { WEEKDAYS, addDays, formatDate, formatDates, weekdayIndex } from './dates.js';

const LS_KEY = 'parking.key'; // 合言葉（サーバー側で設定したときだけ使う）

const $ = (sel) => document.querySelector(sel);
const pad = (n) => String(n).padStart(2, '0');

let state = { members: [], today: '', reservations: [], notify: 'off' };
let byDate = new Map();
// 誰として操作するか。ページを開くたびに選び直す（別の人が同じ端末で開いても、前の人の名前のまま予約しないように、端末には記憶しない）
let me = '';
localStorage.removeItem('parking.me'); // 以前の版が記憶していた名前を消す
let view = null; // 表示中の月 {y, m}
let busy = false;
const selected = new Set(); // 予約しようとして選んだ日

// ---- 小さな道具 ---------------------------------------------------------------

/** DOM を組み立てる。文字は必ず textContent で入れる（HTML としては解釈しない）。 */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

const refYear = () => Number(state.today.slice(0, 4));
const memberIndex = (name) => state.members.indexOf(name);

let toastTimer;
function toast(message, ms = 4500) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/** 下から出てくるシート。build(中身, 閉じる関数) で中身を作り、閉じたときの値を返す。 */
function sheet(build, { dismissable = true } = {}) {
  return new Promise((resolve) => {
    const dlg = el('dialog', { class: 'sheet', tabindex: '-1', autofocus: '' });
    const inner = el('div', { class: 'sheet-in' });
    dlg.append(inner);
    let result = null;
    build(inner, (value) => {
      result = value;
      dlg.close();
    });
    dlg.addEventListener('cancel', (e) => {
      if (!dismissable) e.preventDefault();
    });
    dlg.addEventListener('click', (e) => {
      if (dismissable && e.target === dlg) dlg.close(); // 暗い背景をタップ
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(result);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

// ---- サーバーとの通信 ----------------------------------------------------------

let keyPrompt = null;
function askKey(wrong) {
  // 同時に何度も聞かないよう、入力待ちは1つにまとめる
  keyPrompt ??= sheet(
    (root, done) => {
      const input = el('input', {
        class: 'field',
        type: 'password',
        autocomplete: 'current-password',
        placeholder: '合言葉',
        'aria-label': '合言葉',
      });
      const submit = () => {
        const v = input.value.trim();
        if (!v) return;
        localStorage.setItem(LS_KEY, v);
        done(v);
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submit();
      });
      root.append(
        el('h3', { text: '合言葉を入力してください' }),
        el('p', { class: 'sub', text: 'この端末では、1回入力すれば次からは不要です。' }),
        input,
        el('p', { class: 'err', text: wrong ? '合言葉が違います。' : '' }),
        el('div', { class: 'stack' }, el('button', { class: 'btn primary', type: 'button', onclick: submit, text: 'OK' })),
      );
      setTimeout(() => input.focus(), 50);
    },
    { dismissable: false },
  ).finally(() => {
    keyPrompt = null;
  });
  return keyPrompt;
}

/** @returns {Promise<{status: number, data: any}>}  status 0 = 通信できなかった */
async function api(path, body) {
  for (;;) {
    const key = localStorage.getItem(LS_KEY);
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers['X-Access-Key'] = key;
    let res;
    try {
      res = await fetch(`/api${path}`, {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      return { status: 0, data: {} };
    }
    if (res.status === 401) {
      await askKey(Boolean(key));
      continue;
    }
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }
}

/** 最新の予約を取りに行く。成功したら true。 */
async function refresh({ quiet = false } = {}) {
  const { status, data } = await api('/state');
  if (status !== 200) {
    if (!quiet) toast('読み込めませんでした。通信状況を確認してください。');
    return false;
  }
  const lost = [...selected].filter((d) => data.reservations.some((r) => r.date === d));
  applyState(data);
  if (quiet && lost.length) {
    toast(`選んでいた日に、先に予約が入りました：${formatDates(lost, refYear())}`);
  }
  return true;
}

function applyState(next) {
  state = { ...state, ...next };
  byDate = new Map(state.reservations.map((r) => [r.date, r]));
  for (const d of [...selected]) if (byDate.has(d) || d < state.today) selected.delete(d);
  if (!state.members.includes(me)) me = '';
  if (!view) {
    const [y, m] = state.today.split('-').map(Number);
    view = { y, m };
  }
  render();
}

// ---- 表示 ---------------------------------------------------------------------

function render() {
  renderWho();
  renderLegend();
  renderMonth();
  renderBar();
  renderFoot();
}

function renderWho() {
  const btn = $('#who');
  btn.replaceChildren();
  if (!me) {
    btn.append(el('span', { text: '名前を選ぶ' }), el('span', { class: 'caret', text: '▼' }));
    document.documentElement.style.removeProperty('--me-solid');
    return;
  }
  const i = memberIndex(me);
  btn.append(el('span', { class: `dot m${i}` }), el('span', { text: `${me}さん` }), el('span', { class: 'caret', text: '▼' }));
  document.documentElement.style.setProperty('--me-solid', `var(--m${i}-solid)`);
}

function renderLegend() {
  const prefix = `${view.y}-${pad(view.m)}-`;
  $('#legend').replaceChildren(
    ...state.members.map((name, i) => {
      const days = state.reservations.filter((r) => r.member === name && r.date.startsWith(prefix)).length;
      return el(
        'li',
        {},
        el('span', { class: `dot m${i}` }),
        el('span', { text: name }),
        el('span', { class: 'count', text: `${days}日` }),
        name === me ? el('span', { class: 'me', text: 'あなた' }) : null,
      );
    }),
  );
}

function renderMonth() {
  const { y, m } = view;
  $('#month').textContent = `${y}年${m}月`;

  const focused = document.activeElement?.dataset?.date; // 再描画しても、操作中のマスにフォーカスを残す
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(el('div', { class: 'cell blank', 'aria-hidden': 'true' }));

  for (let day = 1; day <= length; day++) {
    const date = `${y}-${pad(m)}-${pad(day)}`;
    const r = byDate.get(date);
    const past = date < state.today;
    const classes = ['cell'];
    let label = `${m}月${day}日 ${WEEKDAYS[weekdayIndex(date)]}曜日`;
    let name = null;

    if (date === state.today) classes.push('today');
    if (past) classes.push('past');
    if (r) {
      classes.push('booked', `m${memberIndex(r.member)}`);
      if (r.member === me) classes.push('mine');
      name = r.member;
      label += ` ${r.member}さんが予約`;
    } else {
      classes.push('free');
      label += past ? ' 過去' : ' 空き';
      if (selected.has(date)) {
        classes.push('sel');
        name = '✓';
        label += '（選択中）';
      }
    }
    const props = { class: classes.join(' '), type: 'button', 'data-date': date, 'aria-label': label, onclick: () => onCell(date) };
    if (!r && !past) props['aria-pressed'] = String(selected.has(date));
    cells.push(el('button', props, el('span', { class: 'num', text: String(day) }), el('span', { class: 'name', text: name ?? '' })));
  }

  $('#grid').replaceChildren(...cells);
  if (focused) $(`#grid [data-date="${focused}"]`)?.focus();
}

function renderBar() {
  const dates = [...selected].sort();
  $('#bar').hidden = dates.length === 0;
  document.body.classList.toggle('has-bar', dates.length > 0);
  if (!dates.length) return;
  $('#bar-count').textContent = `${dates.length}日 選択中`;
  $('#bar-dates').textContent = formatDates(dates, refYear());
  $('#reserve').textContent = me ? `${me}で予約する` : '予約する';
}

function renderFoot() {
  const foot = $('#line');
  const text = {
    on: 'LINE通知：オン（予約・キャンセルのたびに届きます）',
    'no-recipient': 'LINE通知：送り先が未登録です。LINEの公式アカウントに「登録」と送ってください。',
    off: 'LINE通知：未設定です（設定手順は README を見てください）。',
  }[state.notify];
  foot.textContent = text ?? '';
  foot.classList.toggle('warn', state.notify !== 'on');
}

// ---- 操作 ---------------------------------------------------------------------

function onCell(date) {
  if (byDate.has(date)) return showDay(date);
  if (date < state.today) return;
  if (!selected.delete(date)) selected.add(date);
  render();
}

function shiftMonth(delta) {
  const d = new Date(Date.UTC(view.y, view.m - 1 + delta, 1));
  view = { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 };
  render();
}

async function chooseMe({ dismissable = true } = {}) {
  const picked = await sheet(
    (root, done) => {
      root.append(
        el('h3', { text: 'あなたはどちらですか？' }),
        el('p', { class: 'sub', text: '予約・キャンセルをする人の名前になります。ページを開くたびに選んでください。' }),
        el(
          'div',
          { class: 'choices' },
          state.members.map((name, i) =>
            el('button', { class: `choice m${i}${name === me ? ' current' : ''}`, type: 'button', onclick: () => done(name), text: name }),
          ),
        ),
      );
    },
    { dismissable },
  );
  if (!picked) return;
  me = picked;
  render();
}

function notifyNote(result) {
  return (
    {
      sent: 'LINEに通知しました。',
      partial: '一部の相手にLINEを送れませんでした。',
      failed: 'LINE通知に失敗しました。直接伝えてください。',
      'no-recipient': 'LINEの送り先が未登録のため、通知は送っていません。',
      off: 'LINE通知は未設定です。',
    }[result] ?? ''
  );
}

const ERRORS = {
  past_date: '過ぎた日は変更できません。',
  too_far: '先すぎる日は予約できません。',
  too_many_dates: '一度に選べる日数を超えています。',
  not_owner: '他の人の予約は取り消せません。',
};

function failure(status, data) {
  if (status === 0) return '通信できませんでした。電波の良いところで、もう一度お試しください。';
  return ERRORS[data.error] ?? '処理できませんでした。ページを開き直して、もう一度お試しください。';
}

async function reserve() {
  if (busy || !selected.size) return;
  if (!me) {
    await chooseMe({ dismissable: false });
    if (!me) return;
  }
  const dates = [...selected].sort();
  setBusy(true);
  const { status, data } = await api('/reserve', { member: me, dates });
  setBusy(false);

  if (status === 200) {
    selected.clear();
    applyState({ reservations: data.reservations });
    toast(`${formatDates(dates, refYear())}を予約しました。${notifyNote(data.notified)}`);
  } else if (status === 409) {
    const who = data.conflicts.map((c) => `${formatDate(c.date, refYear())}は${c.member}さん`).join('、');
    await refresh({ quiet: true });
    toast(`先に予約が入っていました：${who}。選び直してください。`);
  } else {
    toast(failure(status, data));
  }
}

async function cancel(dates) {
  setBusy(true);
  const { status, data } = await api('/cancel', { member: me, dates });
  setBusy(false);
  if (status === 200) {
    applyState({ reservations: data.reservations });
    toast(`${formatDates(dates, refYear())}をキャンセルしました。${notifyNote(data.notified)}`);
  } else {
    if (status === 403) await refresh({ quiet: true });
    toast(failure(status, data));
  }
}

function setBusy(value) {
  busy = value;
  $('#reserve').disabled = value;
  $('#clear').disabled = value;
}

/** 予約済みの日をタップしたときの詳細。自分の予約なら、ここからキャンセルできる。 */
function showDay(date) {
  const r = byDate.get(date);
  const i = memberIndex(r.member);
  const mine = r.member === me;
  const bookedAt = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(r.createdAt));

  // 自分の予約が前後に続いているときは、まとめてキャンセルできるようにする（過ぎた日は除く）
  const run = [date];
  const owned = (d) => byDate.get(d)?.member === r.member && d >= state.today;
  for (let d = addDays(date, -1); owned(d); d = addDays(d, -1)) run.unshift(d);
  for (let d = addDays(date, 1); owned(d); d = addDays(d, 1)) run.push(d);

  return sheet((root, done) => {
    const actions = [];
    if (mine && date >= state.today) {
      actions.push(
        el('button', {
          class: 'btn danger',
          type: 'button',
          onclick: () => done({ cancel: [date] }),
          text: `${formatDate(date, refYear())}をキャンセルする`,
        }),
      );
      if (run.length > 1) {
        actions.push(
          el('button', {
            class: 'btn danger',
            type: 'button',
            onclick: () => done({ cancel: run }),
            text: `${formatDates(run, refYear())}\n${run.length}日間まとめてキャンセル`,
          }),
        );
      }
    }
    actions.push(el('button', { class: 'btn', type: 'button', onclick: () => done(null), text: '閉じる' }));

    const askOwner = mine || date < state.today
      ? null
      : el('p', { class: 'sub', style: 'margin-top:14px', text: `変更したいときは、${r.member}さんにキャンセルをお願いしてください。` });
    root.append(
      el('h3', { text: formatDate(date, refYear()) }),
      el('p', { class: 'sub', text: `${bookedAt} に予約` }),
      el('span', { class: `pill m${i}` }, el('span', { class: `dot m${i}` }), `${r.member}さんが予約`),
      ...(askOwner ? [askOwner] : []),
      el('div', { class: 'stack' }, actions),
    );
  }).then((choice) => {
    if (choice?.cancel) return cancel(choice.cancel);
  });
}

// ---- 起動 ---------------------------------------------------------------------

$('#prev').addEventListener('click', () => shiftMonth(-1));
$('#next').addEventListener('click', () => shiftMonth(1));
$('#today').addEventListener('click', () => {
  const [y, m] = state.today.split('-').map(Number);
  view = { y, m };
  render();
});
$('#who').addEventListener('click', () => chooseMe());
$('#reserve').addEventListener('click', reserve);
$('#clear').addEventListener('click', () => {
  selected.clear();
  render();
});

// 他の人が予約したときに、開きっぱなしの画面も追いつくようにする
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh({ quiet: true });
});
setInterval(() => {
  if (!document.hidden && !busy) refresh({ quiet: true });
}, 60_000);

(async function boot() {
  if (!(await refresh())) {
    $('#hint').textContent = '読み込めませんでした。通信状況を確認して、ページを開き直してください。';
    return;
  }
  if (!me) await chooseMe({ dismissable: false });
})();
