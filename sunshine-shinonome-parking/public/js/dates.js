// 日付まわりの共通処理。画面（public/js/app.js）と Worker（worker/）の両方から使う。
// 日付はすべて "YYYY-MM-DD" の文字列で扱い、タイムゾーンの影響を受けないよう UTC の暦として計算する。

export const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function parse(s) {
  return new Date(`${s}T00:00:00Z`);
}

function format(d) {
  return d.toISOString().slice(0, 10);
}

/** 実在する日付の "YYYY-MM-DD" か（2026-02-30 などは false）。 */
export function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = parse(s);
  return !Number.isNaN(d.getTime()) && format(d) === s;
}

/** 日本時間の今日。 */
export function todayJst(nowMs = Date.now()) {
  return format(new Date(nowMs + 9 * 60 * 60 * 1000));
}

export function addDays(s, n) {
  return format(new Date(parse(s).getTime() + n * DAY_MS));
}

/** a から b までの日数（b が後なら正）。 */
export function daysBetween(a, b) {
  return Math.round((parse(b) - parse(a)) / DAY_MS);
}

/** 0=日 … 6=土 */
export function weekdayIndex(s) {
  return parse(s).getUTCDay();
}

/** "12/10(水)"。refYear と年が違うときだけ "2027/1/5(火)" のように年を付ける。 */
export function formatDate(s, refYear) {
  const [y, m, d] = s.split('-').map(Number);
  const head = refYear && y !== refYear ? `${y}/${m}/${d}` : `${m}/${d}`;
  return `${head}(${WEEKDAYS[weekdayIndex(s)]})`;
}

/** 日付の配列を、連続する日ごとのまとまり [[開始, 終了], …] にする。 */
export function groupRuns(dates) {
  const sorted = [...new Set(dates)].sort();
  const runs = [];
  for (const d of sorted) {
    const last = runs[runs.length - 1];
    if (last && addDays(last[1], 1) === d) last[1] = d;
    else runs.push([d, d]);
  }
  return runs;
}

/**
 * 予約（日付の昇順）を、バーにする「泊まりのまとまり」にする。
 * 同じ予約番号（booking）で日付が続いている夜が、1つのまとまり。
 * 同じ人が続けて予約しても、別の予約なら別のまとまり（別のお客様の予約を見分けるため）。
 */
export function buildStays(reservations) {
  const stays = [];
  for (const r of reservations) {
    const last = stays[stays.length - 1];
    if (last && last.booking === r.booking && last.member === r.member && addDays(last.last, 1) === r.date) {
      last.last = r.date;
    } else {
      stays.push({ booking: r.booking, member: r.member, first: r.date, last: r.date, createdAt: r.createdAt });
    }
  }
  return stays;
}

/**
 * 予約は「その日の夜の1泊分」（13日を予約 = 13日チェックイン・14日チェックアウト）。
 * 連続する日を、宿泊の書き方にして1まとまりずつ返す。
 *   ['2026-12-13']                       → ['12/13(日)〜12/14(月)（1泊）']
 *   ['2026-12-13','2026-12-14','2026-12-15'] → ['12/13(日)〜12/16(水)（3泊）']
 */
export function describeStays(dates, refYear) {
  return groupRuns(dates).map(([first, last]) => {
    const nights = daysBetween(first, last) + 1;
    return `${formatDate(first, refYear)}〜${formatDate(addDays(last, 1), refYear)}（${nights}泊）`;
  });
}

/** "12/10(水)〜12/12(金)、12/20(土)"。連続する日はまとめて 〜 で結ぶ。 */
export function formatDates(dates, refYear) {
  return groupRuns(dates)
    .map(([a, b]) => (a === b ? formatDate(a, refYear) : `${formatDate(a, refYear)}〜${formatDate(b, refYear)}`))
    .join('、');
}
