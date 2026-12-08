// サンシャイン東雲 駐車場の予約カレンダー（画面）。
// 予約データはサーバー（Worker の Durable Object）にあり、この画面は表示と操作だけを担当する。

import { WEEKDAYS, addDays, buildStays, daysBetween, describeStays, formatDate, formatDates, groupRuns, weekdayIndex } from './dates.js';

const LS_KEY = 'parking.key'; // 合言葉（サーバー側で設定したときだけ使う）

const $ = (sel) => document.querySelector(sel);
const pad = (n) => String(n).padStart(2, '0');

let state = { members: [], today: '', reservations: [], notify: 'off' };
let byDate = new Map();
let stays = []; // 1件の予約ごとの泊まり（連泊）。カレンダーのバーになる。同じ人が続けて予約しても別の予約は別のバー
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
  stays = buildStays(state.reservations);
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
        el('span', { class: 'count', text: `${days}泊` }),
        name === me ? el('span', { class: 'me', text: 'あなた' }) : null,
      );
    }),
  );
}

function renderMonth() {
  const { y, m } = view;
  $('#month').textContent = `${y}年${m}月`;

  const focused = document.activeElement?.dataset?.date; // 再描画しても、操作中のマスにフォーカスを残す
  const monthPrefix = `${y}-${pad(m)}-`;
  const first = `${monthPrefix}01`;
  const lead = weekdayIndex(first);
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const gridStart = addDays(first, -lead); // 1日を含む週の日曜日（前の月の日も、バーが途切れないよう描く）

  const weeks = [];
  for (let w = 0; w < Math.ceil((lead + length) / 7); w++) {
    const cells = [];
    for (let c = 0; c < 7; c++) {
      const date = addDays(gridStart, w * 7 + c);
      cells.push(makeCell(date, date.startsWith(monthPrefix)));
    }
    weeks.push(el('div', { class: 'week' }, cells, weekBars(gridStart, w)));
  }
  $('#grid').replaceChildren(...weeks);
  if (focused) $(`#grid [data-date="${focused}"]`)?.focus();
}

function makeCell(date, inMonth) {
  const day = Number(date.slice(8));
  if (!inMonth) {
    return el('div', { class: 'cell outside', 'aria-hidden': 'true' }, el('span', { class: 'num', text: String(day) }));
  }
  const r = byDate.get(date);
  const past = date < state.today;
  const classes = ['cell'];
  let label = `${Number(date.slice(5, 7))}月${day}日 ${WEEKDAYS[weekdayIndex(date)]}曜日`;
  let mark = '';

  if (date === state.today) classes.push('today');
  if (past) classes.push('past');
  if (r) {
    classes.push('booked');
    label += ` ${r.member}さんが予約（この夜の1泊）`;
  } else {
    classes.push('free');
    label += past ? ' 過去' : ' 空き';
    if (selected.has(date)) {
      classes.push('sel');
      mark = '✓';
      label += '（選択中）';
    }
  }
  const props = { class: classes.join(' '), type: 'button', 'data-date': date, 'aria-label': label, onclick: () => onCell(date) };
  if (!r && !past) props['aria-pressed'] = String(selected.has(date));
  return el('button', props, el('span', { class: 'num', text: String(day) }), el('span', { class: 'name', text: mark }));
}

/**
 * この週に描くバー。連泊の最初の夜（チェックイン日）のマスの中央から、
 * 最後の夜の翌日（チェックアウト日）のマスの中央まで。週をまたぐときは、行の端で切って次の週へ続ける。
 * 位置は「列」を単位にした数（n列目の中央 = n + 0.5）で持ち、CSS の --P（マス1つ＋すきま）で幅にする。
 */
function weekBars(gridStart, w) {
  const bars = [];
  for (const s of stays) {
    const x0 = daysBetween(gridStart, s.first) + 0.5 - w * 7; // チェックイン日の中央
    const x1 = daysBetween(gridStart, addDays(s.last, 1)) + 0.5 - w * 7; // チェックアウト日の中央
    if (x1 <= 0 || x0 >= 7) continue; // この週にはかからない
    const fromPrev = x0 < 0;
    const toNext = x1 > 7;
    const left = fromPrev ? '0px' : `calc(var(--P) * ${x0} - var(--g) / 2)`;
    const right = toNext ? '0px' : `calc(var(--P) * ${7 - x1} - var(--g) / 2)`;
    const width = Math.min(x1, 7) - Math.max(x0, 0); // 列いくつ分か
    const text = width >= 0.95 ? s.member : width >= 0.45 ? s.member.slice(0, 1) : '';
    const cls = ['seg', `m${memberIndex(s.member)}`];
    if (fromPrev) cls.push('cl');
    if (toNext) cls.push('cr');
    if (s.last < state.today) cls.push('past');
    bars.push(
      el('button', {
        class: cls.join(' '),
        type: 'button',
        style: `left:${left};right:${right}`,
        'aria-label': `${s.member}さんの予約 ${describeStays(stayNights(s), refYear())[0]}`,
        onclick: () => showStay(s),
        text,
      }),
    );
  }
  return el('div', { class: 'bars' }, bars);
}

function renderBar() {
  const dates = [...selected].sort();
  $('#bar').hidden = dates.length === 0;
  $('#bar-note').hidden = !groupRuns(dates).some(([a, b]) => a !== b); // 続く日があるときだけ
  document.body.classList.toggle('has-bar', dates.length > 0);
  if (!dates.length) return;
  $('#bar-count').textContent = `${dates.length}泊 選択中`;
  $('#bar-dates').textContent = describeStays(dates, refYear()).join('\n');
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
  if (byDate.has(date)) return showStay(stayOf(date), date);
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
    toast(`${describeStays(dates, refYear()).join('、')}を予約しました。${notifyNote(data.notified)}`);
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
    toast(`${describeStays(dates, refYear()).join('、')}をキャンセルしました。${notifyNote(data.notified)}`);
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

const stayNights = (stay) => {
  const nights = [];
  for (let d = stay.first; d <= stay.last; d = addDays(d, 1)) nights.push(d);
  return nights;
};
const stayOf = (date) => stays.find((s) => s.first <= date && date <= s.last);

/**
 * 予約1件の詳細。自分の予約なら、ここからキャンセルできる。
 * date は、日付のマスをタップして開いたときの夜（帯をタップして開いたときは無し）。
 */
function showStay(stay, date) {
  const i = memberIndex(stay.member);
  const mine = stay.member === me;
  const nights = stayNights(stay);
  const remaining = nights.filter((d) => d >= state.today); // 過ぎた夜は変更できない
  const bookedAt = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(stay.createdAt));

  return sheet((root, done) => {
    const actions = [];
    if (mine && remaining.length) {
      const whole = remaining.length === nights.length;
      actions.push(
        el('button', {
          class: 'btn danger',
          type: 'button',
          onclick: () => done({ cancel: remaining }),
          text: whole ? `この予約（${nights.length}泊）をキャンセル` : `残りの${remaining.length}泊をキャンセル`,
        }),
      );
      // 連泊のうち、タップした夜だけを外したいとき
      if (date && remaining.length > 1 && remaining.includes(date)) {
        actions.push(
          el('button', {
            class: 'btn danger',
            type: 'button',
            onclick: () => done({ cancel: [date] }),
            text: `${formatDate(date, refYear())}の夜（1泊）だけキャンセル`,
          }),
        );
      }
    }
    actions.push(el('button', { class: 'btn', type: 'button', onclick: () => done(null), text: '閉じる' }));

    const askOwner = mine || !remaining.length
      ? null
      : el('p', { class: 'sub', style: 'margin-top:14px', text: `変更したいときは、${stay.member}さんにキャンセルをお願いしてください。` });
    root.append(
      el('h3', { text: describeStays(nights, refYear())[0] }),
      el('p', { class: 'sub', text: `${bookedAt} に予約` }),
      el('span', { class: `pill m${i}` }, el('span', { class: `dot m${i}` }), `${stay.member}さんが予約`),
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
