import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  MAX_DATES_PER_REQUEST,
  buildMessage,
  normalizeDates,
  parseCommand,
  safeEqual,
  verifyLineSignature,
} from '../worker/lib.js';

const TODAY = '2026-12-06';

test('normalizeDates: 重複を除いて昇順にする', () => {
  assert.deepEqual(normalizeDates(['2026-12-08', '2026-12-06', '2026-12-08'], TODAY), {
    dates: ['2026-12-06', '2026-12-08'],
  });
});

test('normalizeDates: 今日は予約でき、昨日は予約できない', () => {
  assert.deepEqual(normalizeDates(['2026-12-06'], TODAY), { dates: ['2026-12-06'] });
  assert.deepEqual(normalizeDates(['2026-12-05'], TODAY), { error: 'past_date' });
  assert.deepEqual(normalizeDates(['2026-12-05', '2026-12-10'], TODAY), { error: 'past_date' });
});

test('normalizeDates: 不正な入力を弾く', () => {
  assert.deepEqual(normalizeDates(undefined, TODAY), { error: 'no_dates' });
  assert.deepEqual(normalizeDates([], TODAY), { error: 'no_dates' });
  assert.deepEqual(normalizeDates('2026-12-10', TODAY), { error: 'no_dates' });
  assert.deepEqual(normalizeDates(['2026-02-30'], TODAY), { error: 'bad_date' });
  assert.deepEqual(normalizeDates([20261210], TODAY), { error: 'bad_date' });
  assert.deepEqual(normalizeDates(['2028-01-10'], TODAY), { dates: ['2028-01-10'] }); // 400日先まではOK
  assert.deepEqual(normalizeDates(['2028-01-11'], TODAY), { error: 'too_far' });
  const many = Array.from({ length: MAX_DATES_PER_REQUEST + 1 }, (_, i) => `2027-01-${String((i % 28) + 1).padStart(2, '0')}`);
  assert.deepEqual(normalizeDates(many, TODAY), { error: 'too_many_dates' });
});

test('buildMessage: 予約・キャンセルの通知文', () => {
  assert.equal(
    buildMessage('reserve', '杉本', ['2026-12-10', '2026-12-11', '2026-12-20'], 'https://example.test/', 2026),
    '🅿️ 杉本さんが予約\n12/10(木)〜12/12(土)（2泊）\n12/20(日)〜12/21(月)（1泊）\nhttps://example.test/',
  );
  assert.equal(
    buildMessage('cancel', '竹内', ['2027-01-05'], 'https://example.test/', 2026),
    '🅿️ 竹内さんがキャンセル\n2027/1/5(火)〜2027/1/6(水)（1泊）\nhttps://example.test/',
  );
});

test('verifyLineSignature: LINE と同じ方式（HMAC-SHA256 の base64）で検証する', async () => {
  const secret = 'channel-secret';
  const body = JSON.stringify({ events: [{ type: 'join' }] });
  const good = createHmac('sha256', secret).update(body).digest('base64');
  assert.equal(await verifyLineSignature(secret, body, good), true);
  assert.equal(await verifyLineSignature(secret, body + ' ', good), false); // 本文が改ざんされた
  assert.equal(await verifyLineSignature('other-secret', body, good), false);
  assert.equal(await verifyLineSignature(secret, body, 'not base64 !!'), false);
  assert.equal(await verifyLineSignature(secret, body, null), false);
  assert.equal(await verifyLineSignature('', body, good), false);
});

test('safeEqual', async () => {
  assert.equal(await safeEqual('abc', 'abc'), true);
  assert.equal(await safeEqual('abc', 'abd'), false);
  assert.equal(await safeEqual('abc', 'abcd'), false);
  assert.equal(await safeEqual('', 'x'), false);
});

test('parseCommand: 登録・解除・駐車場 だけに反応し、雑談は無視する', () => {
  assert.deepEqual(parseCommand('登録'), { cmd: 'register', key: '' });
  assert.deepEqual(parseCommand('  登録  '), { cmd: 'register', key: '' });
  assert.deepEqual(parseCommand('登録 ひみつ'), { cmd: 'register', key: 'ひみつ' });
  assert.deepEqual(parseCommand('登録　ひみつ'), { cmd: 'register', key: 'ひみつ' }); // 全角スペース
  assert.deepEqual(parseCommand('登録 ＡＢＣ１２３'), { cmd: 'register', key: 'ABC123' }); // 全角英数
  assert.deepEqual(parseCommand('解除'), { cmd: 'unregister' });
  assert.deepEqual(parseCommand('駐車場'), { cmd: 'url' });
  assert.equal(parseCommand('駐車場いつ空いてる？'), null);
  assert.equal(parseCommand('登録したよ'), null);
  assert.equal(parseCommand('こんにちは'), null);
  assert.equal(parseCommand(undefined), null);
});
