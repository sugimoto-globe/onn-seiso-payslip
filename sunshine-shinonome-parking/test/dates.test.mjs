import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, buildStays, daysBetween, describeStays, formatDate, formatDates, groupRuns, isValidDate, todayJst, weekdayIndex } from '../public/js/dates.js';

test('isValidDate: 実在する日付だけを通す', () => {
  assert.equal(isValidDate('2026-12-06'), true);
  assert.equal(isValidDate('2028-02-29'), true); // うるう年
  assert.equal(isValidDate('2026-02-29'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('2026-1-5'), false);
  assert.equal(isValidDate('2026-12-06T00:00:00Z'), false);
  assert.equal(isValidDate(20261206), false);
  assert.equal(isValidDate(null), false);
});

test('todayJst: 日本時間の日付（UTC の夕方は、日本ではもう翌日）', () => {
  assert.equal(todayJst(Date.parse('2026-12-06T14:59:59Z')), '2026-12-06');
  assert.equal(todayJst(Date.parse('2026-12-06T15:00:00Z')), '2026-12-07');
  assert.equal(todayJst(Date.parse('2026-12-31T15:00:00Z')), '2027-01-01');
});

test('addDays: 月・年またぎ', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
});

test('weekdayIndex / formatDate', () => {
  assert.equal(weekdayIndex('2026-12-06'), 0); // 日曜
  assert.equal(formatDate('2026-12-10', 2026), '12/10(木)');
  assert.equal(formatDate('2027-01-05', 2026), '2027/1/5(火)'); // 年が違うときだけ年を付ける
  assert.equal(formatDate('2026-12-10'), '12/10(木)');
});

test('groupRuns: 連続する日をまとめる（順不同・重複OK）', () => {
  assert.deepEqual(groupRuns(['2026-12-12', '2026-12-10', '2026-12-11', '2026-12-20', '2026-12-10']), [
    ['2026-12-10', '2026-12-12'],
    ['2026-12-20', '2026-12-20'],
  ]);
  assert.deepEqual(groupRuns(['2026-12-31', '2027-01-01']), [['2026-12-31', '2027-01-01']]);
  assert.deepEqual(groupRuns([]), []);
});

test('formatDates: 通知文・画面に出す日付の書き方', () => {
  assert.equal(formatDates(['2026-12-10'], 2026), '12/10(木)');
  assert.equal(
    formatDates(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-20'], 2026),
    '12/10(木)〜12/12(土)、12/20(日)',
  );
});

test('describeStays: 13日を予約 = 13日チェックイン・14日チェックアウトの1泊', () => {
  assert.deepEqual(describeStays(['2026-12-13'], 2026), ['12/13(日)〜12/14(月)（1泊）']);
});

test('describeStays: 連続した日は連泊としてまとめ、離れた日は別々にする', () => {
  assert.deepEqual(describeStays(['2026-12-15', '2026-12-13', '2026-12-14'], 2026), ['12/13(日)〜12/16(水)（3泊）']);
  assert.deepEqual(describeStays(['2026-12-10', '2026-12-11', '2026-12-20'], 2026), [
    '12/10(木)〜12/12(土)（2泊）',
    '12/20(日)〜12/21(月)（1泊）',
  ]);
});

test('describeStays: 月・年またぎ（チェックアウトが翌月・翌年）', () => {
  assert.deepEqual(describeStays(['2026-12-31'], 2026), ['12/31(木)〜2027/1/1(金)（1泊）']);
  assert.deepEqual(describeStays(['2026-02-28'], 2026), ['2/28(土)〜3/1(日)（1泊）']);
  assert.deepEqual(describeStays([], 2026), []);
});

test('daysBetween: 日数の差（月・年またぎ、逆順は負）', () => {
  assert.equal(daysBetween('2026-12-13', '2026-12-16'), 3);
  assert.equal(daysBetween('2026-12-13', '2026-12-13'), 0);
  assert.equal(daysBetween('2026-12-30', '2027-01-02'), 3);
  assert.equal(daysBetween('2026-12-16', '2026-12-13'), -3);
});

const R = (date, member, booking) => ({ date, member, booking, createdAt: 'x' });

test('buildStays: 同じ予約で日が続く夜は、1本の連泊にまとまる', () => {
  const stays = buildStays([R('2027-01-16', '杉本', 'A'), R('2027-01-17', '杉本', 'A')]);
  assert.deepEqual(stays.map((s) => [s.first, s.last, s.booking]), [['2027-01-16', '2027-01-17', 'A']]);
});

test('buildStays: 同じ人が続けて予約しても、別の予約（別のお客様）は別々にする', () => {
  // 16日イン18日アウトの予約と、18日イン19日アウトの予約。どちらも杉本
  const stays = buildStays([R('2027-01-16', '杉本', 'A'), R('2027-01-17', '杉本', 'A'), R('2027-01-18', '杉本', 'B')]);
  assert.deepEqual(stays.map((s) => [s.first, s.last, s.booking]), [
    ['2027-01-16', '2027-01-17', 'A'],
    ['2027-01-18', '2027-01-18', 'B'],
  ]);
});

test('buildStays: 連泊の途中の1泊をキャンセルして日が離れたら、2本に分かれる', () => {
  const stays = buildStays([R('2027-01-16', '杉本', 'A'), R('2027-01-18', '杉本', 'A')]);
  assert.equal(stays.length, 2);
});

test('buildStays: 別の人が続く場合も別々（予約番号が同じでも人が違えばつなげない）', () => {
  const stays = buildStays([R('2027-01-16', '杉本', 'A'), R('2027-01-17', '竹内', 'B')]);
  assert.deepEqual(stays.map((s) => s.member), ['杉本', '竹内']);
  assert.deepEqual(buildStays([]), []);
});
