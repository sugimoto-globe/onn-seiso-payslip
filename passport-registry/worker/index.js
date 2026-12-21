// 宿泊者名簿（パスポート自動読み取り版）の Cloudflare Worker — 複数物件対応。
//
// 画面（public/ 以下）は静的ファイルとして配信される。この Worker が手を加えるのは
// 2つのパスだけ（wrangler.jsonc の assets.run_worker_first で指定）:
//   - /api/submit        : フォームから届いたJSONをGoogle Apps Scriptへ中継する
//   - /js/config.js       : アクセスしてきたホスト名に応じて、物件ごとの設定ファイル
//                           （config.{property}.js）に差し替える
// それ以外のファイル（index.html・他のjs・vendor/tesseractなど）は全物件で共通のまま、
// 通常の静的配信に任せる。
//
// ゲストの端末は Google のドメインに直接アクセスしないので、Google への接続が
// 制限された地域からでも送信できる。
//
// 必要な設定（Secret）: GAS_WEBAPP_URL = Apps Script ウェブアプリの /exec URL
//   npx wrangler secret put GAS_WEBAPP_URL
// 全物件が同じ GAS_WEBAPP_URL を共有し、Apps Script側がpropertyで書き込み先を振り分ける。

// 顔写真（約20KB）・原本コピー（設定した場合のみ数百KB）を数人分含めても余裕のある上限
const MAX_BODY_BYTES = 8 * 1024 * 1024;

// ホスト名 → config.{property}.js の property 部分。
// ここに無いホスト名（既定の *.workers.dev や、最初から使っているドメイン）は
// これまで通り config.js（ICHZA KYOTO）のままになる。
const HOST_PROPERTY = {
  'shogunhouse-passport.shogunhouse-osaka.com': 'shogun-house-osaka',
  'lecrin-passport.shogunhouse-osaka.com': 'lecrin-kobe',
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/submit') {
      if (request.method === 'GET') return json({ result: 'ok', message: 'relay is running' });
      if (request.method !== 'POST') return json({ result: 'error', message: 'method not allowed' }, 405);
      return relay(request, env);
    }

    if (url.pathname === '/js/config.js') {
      const property = HOST_PROPERTY[url.hostname];
      if (property) {
        const assetUrl = new URL(request.url);
        assetUrl.pathname = `/js/config.${property}.js`;
        return env.ASSETS.fetch(new Request(assetUrl, request));
      }
    }

    return env.ASSETS.fetch(request);
  },
};

async function relay(request, env) {
  if (!env.GAS_WEBAPP_URL) return json({ result: 'error', message: 'GAS_WEBAPP_URL is not configured' }, 500);

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) return json({ result: 'error', message: 'payload too large' }, 413);
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return json({ result: 'error', message: 'payload too large' }, 413);

  try {
    const res = await fetch(env.GAS_WEBAPP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return new Response(await res.text(), {
      status: res.ok ? 200 : 502,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return json({ result: 'error', message: String(err) }, 502);
  }
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}
