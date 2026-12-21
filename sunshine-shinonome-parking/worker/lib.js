// Worker の純粋関数（Cloudflare 固有の機能に依存しないので、node でテストできる）。

import { addDays, describeStays, isValidDate } from '../public/js/dates.js';

/** 駐車場を共有する人。画面の色は、この並び順（0番目=青、1番目=オレンジ）で決まる。 */
export const MEMBERS = ['杉本', '竹内'];

/** 一度に予約・キャンセルできる日数の上限と、何日先まで予約できるか。 */
export const MAX_DATES_PER_REQUEST = 62;
export const MAX_DAYS_AHEAD = 400;

/**
 * リクエストの日付配列を検証して、重複を除いた昇順の配列にする。
 * 過去の日付（today より前）と、遠すぎる未来は受け付けない。
 * @returns {{dates: string[]} | {error: string}}
 */
export function normalizeDates(input, today) {
  if (!Array.isArray(input) || input.length === 0) return { error: 'no_dates' };
  if (input.length > MAX_DATES_PER_REQUEST) return { error: 'too_many_dates' };
  if (!input.every(isValidDate)) return { error: 'bad_date' };
  const dates = [...new Set(input)].sort();
  if (dates[0] < today) return { error: 'past_date' };
  if (dates[dates.length - 1] > addDays(today, MAX_DAYS_AHEAD)) return { error: 'too_far' };
  return { dates };
}

/** LINEに送る通知文。1行目で誰が何をしたか、続けて宿泊の期間（チェックイン〜チェックアウト・泊数）、最後にカレンダーのURL。 */
export function buildMessage(kind, member, dates, url, refYear) {
  const verb = kind === 'reserve' ? '予約' : 'キャンセル';
  return `🅿️ ${member}さんが${verb}\n${describeStays(dates, refYear).join('\n')}\n${url}`;
}

/** LINE Webhook の署名（x-line-signature）を検証する。 */
export async function verifyLineSignature(channelSecret, rawBody, signature) {
  if (!channelSecret || !signature) return false;
  try {
    const bytes = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(channelSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify('HMAC', key, bytes, new TextEncoder().encode(rawBody));
  } catch {
    return false; // 署名が base64 として不正、など
  }
}

/** 文字列の一致確認（合言葉用）。一致までの時間で内容を推測されないよう、ハッシュにしてから比べる。 */
export async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(String(a))),
    crypto.subtle.digest('SHA-256', enc.encode(String(b))),
  ]);
  const xa = new Uint8Array(x);
  const ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

/**
 * LINEで届いた文章を、コマンドとして読み取る。
 *   「登録」「登録 合言葉」「解除」「駐車場」 以外は null（グループの雑談には反応しない）。
 */
export function parseCommand(text) {
  const t = String(text ?? '')
    .normalize('NFKC') // 全角スペース・全角英数を半角に
    .trim()
    .replace(/\s+/g, ' ');
  const reg = /^登録(?: (.+))?$/.exec(t);
  if (reg) return { cmd: 'register', key: reg[1] ?? '' };
  if (t === '解除') return { cmd: 'unregister' };
  if (t === '駐車場') return { cmd: 'url' };
  return null;
}
