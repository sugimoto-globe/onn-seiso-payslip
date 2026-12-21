// サンシャイン東雲 駐車場の予約サイトの Cloudflare Worker。
//
// 画面（public/ 以下）は静的ファイルとして配信され、この Worker が処理するのは /api/* のみ
// （wrangler.jsonc の assets.run_worker_first で /api/* だけ Worker を通している）。
//
//   GET  /api/state          予約の一覧
//   POST /api/reserve        予約する      {member, dates:[…]}
//   POST /api/cancel         キャンセルする {member, dates:[…]}
//   POST /api/line/webhook   LINE からの通知先登録（「登録」と送ると、その相手へ通知するようになる）
//
// 予約データは Durable Object（SQLite）に置く。1つの Object が全リクエストを順番に処理するので、
// 2人が同時に同じ日を押しても二重に取れない。
//
// Secret（任意のものは未設定でも動く）:
//   LINE_CHANNEL_ACCESS_TOKEN  LINEのチャネルアクセストークン（長期）。未設定ならLINE通知は送らない
//   LINE_CHANNEL_SECRET        LINEのチャネルシークレット。Webhook の署名検証に使う
//   ACCESS_KEY                 合言葉（任意）。設定すると API は合言葉つきでしか使えなくなる
//   SITE_URL                   通知に載せるURL（任意）。省略するとアクセスされたURLを使う
//   LINE_TO                    通知先のIDをカンマ区切りで直接指定（任意）。「登録」の代わりに使える

import { DurableObject } from 'cloudflare:workers';
import { addDays, groupRuns, todayJst } from '../public/js/dates.js';
import { MEMBERS, buildMessage, normalizeDates, parseCommand, safeEqual, verifyLineSignature } from './lib.js';

const LINE_API = 'https://api.line.me/v2/bot/message';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url);
    } catch (err) {
      console.error('unhandled', err);
      return json({ error: 'server_error' }, 500);
    }
  },
};

async function route(request, env, url) {
  const stub = env.PARKING.get(env.PARKING.idFromName('main'));
  const method = request.method;
  const path = url.pathname;

  // LINE からの呼び出しは、合言葉ではなく署名で確認する
  if (path === '/api/line/webhook' && method === 'POST') return handleWebhook(request, env, stub, siteUrl(env, url));

  if (!(await authorized(request, env))) return json({ error: 'unauthorized' }, 401);

  if (path === '/api/state' && method === 'GET') {
    return json({
      members: MEMBERS,
      today: todayJst(),
      reservations: await stub.list(),
      notify: await notifyState(env, stub),
    });
  }
  if (path === '/api/reserve' && method === 'POST') return handleChange(request, env, stub, url, 'reserve');
  if (path === '/api/cancel' && method === 'POST') return handleChange(request, env, stub, url, 'cancel');
  return json({ error: 'not_found' }, 404);
}

async function authorized(request, env) {
  if (!env.ACCESS_KEY) return true;
  return safeEqual(request.headers.get('x-access-key') ?? '', env.ACCESS_KEY);
}

function siteUrl(env, url) {
  return (env.SITE_URL || url.origin).replace(/\/+$/, '') + '/';
}

// ---- 予約・キャンセル ------------------------------------------------------

async function handleChange(request, env, stub, url, kind) {
  const body = await request.json().catch(() => null);
  const member = body?.member;
  if (!MEMBERS.includes(member)) return json({ error: 'bad_member' }, 400);

  const today = todayJst();
  const parsed = normalizeDates(body?.dates, today);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const { dates } = parsed;

  let changed;
  if (kind === 'reserve') {
    const result = await stub.reserve(member, dates, new Date().toISOString());
    if (!result.ok) return json({ error: 'conflict', conflicts: result.conflicts }, 409);
    changed = dates;
  } else {
    const result = await stub.cancel(member, dates);
    if (!result.ok) return json({ error: 'not_owner', foreign: result.foreign }, 403);
    changed = result.removed;
  }

  // 実際に何も変わらなかった（すでにキャンセル済みなど）ときは、通知しない
  const notified = changed.length
    ? await notify(env, stub, buildMessage(kind, member, changed, siteUrl(env, url), Number(today.slice(0, 4))))
    : 'none';
  return json({ ok: true, changed, notified, reservations: await stub.list() });
}

// ---- LINE通知 --------------------------------------------------------------

async function recipientIds(env, stub) {
  const fixed = (env.LINE_TO ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set([...fixed, ...(await stub.recipients())])];
}

/** 画面の下に出す、通知の状態。on=送れる / no-recipient=送り先が未登録 / off=LINEの設定がまだ */
async function notifyState(env, stub) {
  if (!env.LINE_CHANNEL_ACCESS_TOKEN) return 'off';
  return (await recipientIds(env, stub)).length ? 'on' : 'no-recipient';
}

/**
 * 登録されている全員にLINEを送る。通知に失敗しても予約そのものは成立させたいので、例外は投げず、結果を返す。
 * @returns {'sent'|'partial'|'failed'|'no-recipient'|'off'}
 */
async function notify(env, stub, text) {
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return 'off';
  const ids = await recipientIds(env, stub);
  if (!ids.length) return 'no-recipient';

  const results = await Promise.allSettled(ids.map((to) => lineCall(token, 'push', { to, messages: [{ type: 'text', text }] })));
  const failed = results.filter((r) => r.status === 'rejected');
  for (const f of failed) console.error('line push failed', String(f.reason));
  if (!failed.length) return 'sent';
  return failed.length === ids.length ? 'failed' : 'partial';
}

async function lineCall(token, kind, payload) {
  const res = await fetch(`${LINE_API}/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`LINE ${kind} ${res.status}: ${await res.text()}`);
}

// ---- LINE Webhook（通知先の登録）------------------------------------------

async function handleWebhook(request, env, stub, siteUrlStr) {
  if (!env.LINE_CHANNEL_SECRET) return json({ error: 'line_not_configured' }, 503);
  const raw = await request.text();
  if (!(await verifyLineSignature(env.LINE_CHANNEL_SECRET, raw, request.headers.get('x-line-signature')))) {
    return json({ error: 'bad_signature' }, 401);
  }
  let events = [];
  try {
    events = JSON.parse(raw).events ?? [];
  } catch {
    return json({ error: 'bad_body' }, 400);
  }
  for (const ev of events) {
    try {
      await handleLineEvent(ev, env, stub, siteUrlStr);
    } catch (err) {
      console.error('line event failed', String(err));
    }
  }
  return json({ ok: true });
}

async function handleLineEvent(ev, env, stub, siteUrlStr) {
  const src = ev.source ?? {};
  const id = src.groupId || src.roomId || src.userId;
  if (!id || !ev.replyToken) return;
  const token = env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return;
  const reply = (text) => lineCall(token, 'reply', { replyToken: ev.replyToken, messages: [{ type: 'text', text }] });
  const registered = async () => (await recipientIds(env, stub)).includes(id);

  // ボットがグループに招待された。合言葉を設定していなければ、そのまま通知先にする
  if (ev.type === 'join') {
    if (env.ACCESS_KEY) return reply('「登録 合言葉」と送ると、予約の通知をこのトークに送るようになります。');
    await stub.addRecipient(id);
    return reply(`登録しました。予約が入ると、このトークに通知します。\n${siteUrlStr}`);
  }
  // 友だち追加された
  if (ev.type === 'follow') {
    return reply(env.ACCESS_KEY ? '「登録 合言葉」と送ると、予約の通知を受け取れます。' : '「登録」と送ると、予約の通知を受け取れます。');
  }
  if (ev.type !== 'message' || ev.message?.type !== 'text') return;

  const command = parseCommand(ev.message.text);
  if (!command) return;

  if (command.cmd === 'register') {
    if (env.ACCESS_KEY && !(await safeEqual(command.key, env.ACCESS_KEY))) {
      return reply('合言葉が違います。「登録 合言葉」の形で送ってください。');
    }
    await stub.addRecipient(id);
    return reply(`登録しました。予約が入ると、このトークに通知します。\n${siteUrlStr}`);
  }
  if (command.cmd === 'unregister') {
    await stub.removeRecipient(id);
    return reply('解除しました。このトークには通知しません。');
  }
  if (command.cmd === 'url') {
    return reply((await registered()) ? siteUrlStr : '通知先として登録されていません。「登録」と送ってください。');
  }
}

// ---- 予約データ（Durable Object）-------------------------------------------

export class ParkingDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // 1行 = 1泊。booking は「1件の予約」の番号（同じ人が続けて予約しても、別の予約なら別の番号）
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS reservations (date TEXT PRIMARY KEY, member TEXT NOT NULL, created_at TEXT NOT NULL, booking TEXT)',
    );
    this.sql.exec('CREATE TABLE IF NOT EXISTS recipients (id TEXT PRIMARY KEY, added_at TEXT NOT NULL)');
    this.migrateBookings();
  }

  /**
   * booking 列がなかった頃に登録された予約へ、予約番号を付ける。
   * 当時は、1回の「予約する」で入った日はすべて同じ created_at だった。
   * そこで「同じ人・同じ created_at・日付が続いている」夜を1件の予約とみなす。
   */
  migrateBookings() {
    try {
      this.sql.exec('SELECT booking FROM reservations LIMIT 1').toArray();
    } catch {
      this.sql.exec('ALTER TABLE reservations ADD COLUMN booking TEXT');
    }
    const rows = this.sql
      .exec('SELECT date, member, created_at AS createdAt FROM reservations WHERE booking IS NULL ORDER BY date')
      .toArray();
    let prev = null;
    let booking = null;
    for (const r of rows) {
      const continues =
        prev && prev.member === r.member && prev.createdAt === r.createdAt && addDays(prev.date, 1) === r.date;
      if (!continues) booking = crypto.randomUUID();
      this.sql.exec('UPDATE reservations SET booking = ? WHERE date = ?', booking, r.date);
      prev = r;
    }
  }

  list() {
    return this.sql
      .exec('SELECT date, member, created_at AS createdAt, booking FROM reservations ORDER BY date')
      .toArray();
  }

  /**
   * 全日が空いているときだけ、まとめて予約する（1日でも埋まっていたら何も変えない）。
   * 続いている夜は1件の予約（連泊）、離れている夜は別々の予約になる。
   */
  reserve(member, dates, now) {
    return this.ctx.storage.transactionSync(() => {
      const marks = dates.map(() => '?').join(',');
      const taken = this.sql.exec(`SELECT date, member FROM reservations WHERE date IN (${marks})`, ...dates).toArray();
      if (taken.length) return { ok: false, conflicts: taken };
      for (const [first, last] of groupRuns(dates)) {
        const booking = crypto.randomUUID();
        for (let date = first; date <= last; date = addDays(date, 1)) {
          this.sql.exec(
            'INSERT INTO reservations (date, member, created_at, booking) VALUES (?, ?, ?, ?)',
            date,
            member,
            now,
            booking,
          );
        }
      }
      return { ok: true };
    });
  }

  /** 自分の予約だけキャンセルできる。他の人の予約が混ざっていたら何も変えない。予約のない日は無視する。 */
  cancel(member, dates) {
    return this.ctx.storage.transactionSync(() => {
      const marks = dates.map(() => '?').join(',');
      const rows = this.sql.exec(`SELECT date, member FROM reservations WHERE date IN (${marks})`, ...dates).toArray();
      const foreign = rows.filter((r) => r.member !== member);
      if (foreign.length) return { ok: false, foreign };
      for (const r of rows) this.sql.exec('DELETE FROM reservations WHERE date = ?', r.date);
      return { ok: true, removed: rows.map((r) => r.date).sort() };
    });
  }

  recipients() {
    return this.sql.exec('SELECT id FROM recipients ORDER BY added_at').toArray().map((r) => r.id);
  }

  addRecipient(id) {
    this.sql.exec('INSERT OR IGNORE INTO recipients (id, added_at) VALUES (?, ?)', id, new Date().toISOString());
  }

  removeRecipient(id) {
    this.sql.exec('DELETE FROM recipients WHERE id = ?', id);
  }
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
