/* この宿の設定 */
window.APP_CONFIG = {
  // Apps Script側のPROPERTIESのキーと一致させる（書き込み先スプレッドシートの振り分けに使う）
  property: 'shogun-house-osaka',
  hotelName: 'SHOGUN HOUSE OSAKA',
  hotelAddress: '大阪市西成区鶴見橋2-8-29',
  licenseNo: '大阪市指令 大保環第26-2091号',
  manager: '株式会社グローブ　代表取締役　杉本拓巳',

  // パスポート画像（撮影した写真全体）を、旅券の写しとして Google ドライブに保存するか。
  //   true : 保存し、そのURLを名簿の「旅券画像URL」列に記録する（現在の運用）
  //   false: 保存しない（端末内で読み取って破棄し、文字情報だけを名簿に残す）。
  //          この運用にする前に、管轄の保健所に確認してください。
  // 画面の案内文は、この設定に合わせて自動で切り替わります。
  keepOriginalPassportImage: true,
};
