/**
 * Google APIキー不要で使える、Street Viewメタデータの取得処理。
 * パノラマの真のカメラ向き(photometa)を、Google Maps自身のWebサイトが使っているのと同じ内部エンドポイントから取得する。
 */

import { Enum, toProtobufUrl, fetchGoogleJson, postGoogleJsonProtobuf } from './pb-url.ts';
import { isMainModule } from './shared/is-main-module.ts';
import { IMAGE_TYPE } from './shared/types.ts';
import type { PanoCapture, PanoMeta } from './shared/types.ts';

export const RESOLUTION_HEIGHT = Object.freeze({
  GEN1_MAX: 1664,
  GEN2_GEN3_SHITCAM: 6656,
  GEN4: 8192,
});

export const RESOLUTION_CLASS = Object.freeze({
  GEN1: 'Gen1',
  GEN2_GEN3_SHITCAM: 'Gen2 / Gen3 / Shitcam',
  GEN4_SMALLCAM: 'Gen4 / Smallcam',
  UNKNOWN: 'Unknown',
});

/**
 * ResolutionHeightだけでは、この粗いカメラ世代の分類しかできない。
 * 特に6656はGen2/Gen3/Shitcamのいずれなのかを区別できない。
 */
export function classifyResolutionHeight(resolutionHeight: number | null | undefined): string {
  if (!Number.isFinite(resolutionHeight)) return RESOLUTION_CLASS.UNKNOWN;
  const height = resolutionHeight as number;
  if (height <= RESOLUTION_HEIGHT.GEN1_MAX) return RESOLUTION_CLASS.GEN1;
  if (height === RESOLUTION_HEIGHT.GEN4) return RESOLUTION_CLASS.GEN4_SMALLCAM;
  if (height === RESOLUTION_HEIGHT.GEN2_GEN3_SHITCAM) {
    return RESOLUTION_CLASS.GEN2_GEN3_SHITCAM;
  }
  return RESOLUTION_CLASS.UNKNOWN;
}

interface ShitcamCutoff {
  year: number;
  month: number;
}

/**
 * "Gen2/Gen3/Shitcam"の三択のうち、国コードごとに「この年月以降の撮影ならばShitcam」と判断するためのマッピング。
 * これは手動でキュレーションされた既知の国/期間の組み合わせのリストであり、汎用的な検出器ではないこのリストから漏れる範囲では、
 * ShitcamをShitcamとして検出できないが許容する。
 */
const SHITCAM_CUTOFFS = new Map<string, ShitcamCutoff>([
  ['BD', { year: 2021, month: 4 }], // バングラデシュ
  ['EC', { year: 2022, month: 3 }], // エクアドル
  ['FI', { year: 2020, month: 9 }], // フィンランド
  ['IN', { year: 2021, month: 10 }], // インド
  ['KH', { year: 2022, month: 10 }], // カンボジア
  ['LB', { year: 2021, month: 1 }], // レバノン
  ['LK', { year: 2021, month: 2 }], // スリランカ
  ['NG', { year: 2021, month: 6 }], // ナイジェリア
  ['NP', { year: 2020, month: 1 }], // ネパール
  ['VN', { year: 2020, month: 1 }], // ベトナム
  // ヨーロッパ全体で共通のデフォルトカットオフ。
  ['AT', { year: 2021, month: 1 }], // オーストリア
  ['BG', { year: 2021, month: 1 }], // ブルガリア
  ['CZ', { year: 2021, month: 1 }], // チェコ
  ['DK', { year: 2021, month: 1 }], // デンマーク
  ['EE', { year: 2021, month: 1 }], // エストニア
  ['ES', { year: 2021, month: 1 }], // スペイン
  ['FR', { year: 2021, month: 1 }], // フランス
  ['GB', { year: 2021, month: 1 }], // イギリス
  ['GR', { year: 2021, month: 1 }], // ギリシャ
  ['HR', { year: 2021, month: 1 }], // クロアチア
  ['IT', { year: 2021, month: 1 }], // イタリア
  ['LT', { year: 2021, month: 1 }], // リトアニア
  ['LV', { year: 2021, month: 1 }], // ラトビア
  ['PL', { year: 2021, month: 1 }], // ポーランド
  ['PT', { year: 2021, month: 1 }], // ポルトガル
  ['RO', { year: 2021, month: 1 }], // ルーマニア
  ['SE', { year: 2021, month: 1 }], // スウェーデン
  // キプロスとサントメ・プリンシペ: 全カバレッジが既知のShitcamで、日付カットオフなし。
  ['CY', { year: -Infinity, month: 1 }], // キプロス
  ['ST', { year: -Infinity, month: 1 }], // サントメ・プリンシペ
]);
// 米国だけは日付カットオフに加えて緯度(アラスカ、北緯52度以北)でも特別扱いする。
const US_SHITCAM_CUTOFF: ShitcamCutoff = { year: 2019, month: 1 };

interface IsKnownShitcamInput {
  date: string | null | undefined;
  countryCode: string | null | undefined;
  lat: number | null | undefined;
}

// 撮影日、国コード、緯度から、この地点がShitcamであるかどうかを判定する。
export function isKnownShitcam({ date, countryCode, lat }: IsKnownShitcamInput): boolean {
  if (!date || !countryCode) return false;
  const [year, month] = date.split('-').map(Number);
  if (!Number.isFinite(year) || year <= 2000) return false;
  const yearMonth = year * 12 + month;
  if (countryCode === 'US') {
    if (!(Number.isFinite(lat) && (lat as number) > 52)) return false;
    return yearMonth >= US_SHITCAM_CUTOFF.year * 12 + US_SHITCAM_CUTOFF.month;
  }
  const cutoff = SHITCAM_CUTOFFS.get(countryCode);
  if (!cutoff) return false;
  return yearMonth >= cutoff.year * 12 + cutoff.month;
}

/**
 * `idType`はpanoIdの種別(`IMAGE_TYPE`)で、リクエスト側で宣言する必要がある。
 * 実際の種別と食い違うと、サードパーティのpanoIdを公式として要求した場合は400、
 * その逆や一部のサードパーティIDでは`imageType`を含まない中身の薄い200が返る。
 */
function buildMetaRequestUrl(panoId: string, idType: number): string {
  const toggles = [1, 2, 3, 4, 5, 6, 8, 12].map((n) => new Enum(n));
  const message = {
    1: { 1: 'maps_sv.tactile', 11: { 2: { 1: true } } },
    2: { 1: 'en', 2: 'US' },
    3: { 1: { 1: new Enum(idType), 2: panoId } },
    4: {
      1: toggles,
      2: { 1: new Enum(1) },
      4: { 1: 48 },
      5: [{}],
      6: [{}],
      9: {
        1: [
          { 1: new Enum(2), 2: true, 3: new Enum(2) },
          { 1: new Enum(2), 2: false, 3: new Enum(3) },
          { 1: new Enum(3), 2: true, 3: new Enum(2) },
          { 1: new Enum(3), 2: false, 3: new Enum(3) },
          { 1: new Enum(8), 2: false, 3: new Enum(3) },
          { 1: new Enum(1), 2: false, 3: new Enum(3) },
          { 1: new Enum(4), 2: false, 3: new Enum(3) },
          { 1: new Enum(10), 2: true, 3: new Enum(2) },
          { 1: new Enum(10), 2: false, 3: new Enum(3) },
        ],
      },
      11: { 3: { 4: true } },
    },
  };
  const [, pb] = toProtobufUrl(message);
  return `https://www.google.com/maps/photometa/v1?authuser=0&hl=en&gl=US&pb=${pb}`;
}

/**
 * GoogleがそのpanoIdのパノラマを持っていない場合のエラー。
 * 撮影が新しいものへ差し替えられた・削除された地点で起きる。ID種別の宣言ミスとは違い、
 * もう一方の種別で引き直しても結果は変わらないため、呼び出し側で再試行しない目印として使う。
 */
export class PanoNotFoundError extends Error {
  constructor(readonly panoId: string | undefined) {
    super(`photometa: ${panoId ?? '(ID不明)'} のパノラマは存在しません(削除または差し替え)`);
    this.name = 'PanoNotFoundError';
  }
}

/**
 * このパノラマ自身の画像の種類を、近傍パノラマ一覧(`msg[5][0][3][0]`)の中から自分のIDで引いて取り出す。
 * 公式のカバレッジでは自分が先頭に来るが、位置に依存せずIDの一致で探す。
 */
function parseSelfImageType(msg: any): number | null {
  const id = msg[1]?.[1];
  const nearby = msg[5]?.[0]?.[3]?.[0] ?? [];
  const self = nearby.find((entry: any) => entry?.[0]?.[1] === id);
  return self?.[0]?.[0] ?? null;
}

/**
 * `msg[5][0][8]` は「同じ地点にある他の撮影」の一覧で、各要素は `[近傍パノラマ一覧での位置, [年, 月], ...]`。
 * パノラマIDと画像の種類(公式/サードパーティ)そのものは近傍パノラマ一覧(`msg[5][0][3][0]`)側にあり、
 * 各要素が `[[imageType, panoId], null, [[,,lat,lon], ..., [headingDeg, ...]]]` という形をしている。
 */
function parseOtherCaptures(msg: any): PanoCapture[] {
  const nearby = msg[5]?.[0]?.[3]?.[0] ?? [];
  const captures: PanoCapture[] = [];
  for (const [nearbyIndex, yearMonth] of msg[5]?.[0]?.[8] ?? []) {
    const entry = nearby[nearbyIndex];
    if (!entry) continue;
    captures.push({
      panoId: entry[0][1],
      imageType: entry[0][0],
      date: yearMonth?.slice(0, 2)?.join('-') ?? null,
      lat: entry[2][0][2],
      lon: entry[2][0][3],
      headingDeg: entry[2][2][0],
    });
  }
  return captures;
}

/**
 * Googleの内部レスポンスは、ドキュメント化されていない「未加工の入れ子配列」形式(protobufをJSON化しただけのワイヤーフォーマット)であり、
 * `msg[5][0][1][2]` のような位置ベースのアクセスにならざるを得ない。
 * 型を完全に付けるのは非現実的なため、この関数の入力は `unknown` として受け取り、内部でのみ位置アクセスの形をコメントで明示する。
 * 各インデックスが何を表すかは、下のプロパティ名(id, resolutionHeight, ...)と対応するコメントを参照。
 */
function parsePanoMessage(msg: any): PanoMeta {
  // 存在しないpanoId(撮影が差し替えられた・削除された)でもHTTP 200が返り、中身だけが全てnullになる。
  // 位置アクセスで「nullの'0'が読めない」と落ちると原因が分からないため、ここで明示的に弾く。
  if (msg?.[5] == null) throw new PanoNotFoundError(msg?.[1]?.[1]);
  const orientation = msg[5][0][1][2]; // [headingDeg, pitchFromZenithDeg, rollDeg]
  const captureKind = msg[6]?.[5]?.[2];
  const resolutionHeight = msg[2]?.[2]?.[0] ?? null;
  const imageType = parseSelfImageType(msg);
  return {
    id: msg[1][1],
    resolutionHeight,
    resolutionClass: classifyResolutionHeight(resolutionHeight),
    lat: msg[5][0][1][0][2],
    lon: msg[5][0][1][0][3],
    headingDeg: orientation[0],
    pitchDeg: 90 - orientation[1],
    rollDeg: orientation[2],
    date: msg[6]?.[7]?.slice(0, 2)?.join('-') ?? null, // [year, month] があれば
    // ISO 3166-1 alpha-2の国コード(例: "IN", "US")。
    countryCode: msg[5]?.[0]?.[1]?.[4] ?? null,
    isGoogleOfficial: imageType === IMAGE_TYPE.OFFICIAL,
    imageType,
    /**
     * Googleのメタデータは、Gen3トレッカー撮影を"scout"としてマークしている。
     * データセット構築時にタイル取得前に除外できるよう、独立したフィールドとして残している。
     */
    isScout: captureKind === 'scout',
    otherCaptures: parseOtherCaptures(msg),
  };
}

/**
 * Street ViewのpanoIdに対して、車両が実際に向いていた方角(マップ制作者が選んだ表示角度ではない)を含むメタデータを返す。
 *
 * photometaはpanoIdの種別(`IMAGE_TYPE`)をリクエストで宣言する必要があり、実際の種別と食い違うと
 * サードパーティIDを公式として要求した場合は400、一部のIDでは`imageType`を欠いた中身の薄い200が返る。
 * そのため、最初の種別で確定できなかった場合だけもう一方の種別で引き直し、`imageType`を確定させる
 * (公式カバレッジは1回で確定するので、追加のリクエストが出るのは非公式の地点だけ)。
 * どちらでも確定できなかった場合は、最初の種別で得たメタデータを`imageType: null`のまま返す。
 * パノラマ自体が存在しないpanoIdでは`PanoNotFoundError`を投げる。
 */
export async function getPanoMeta(
  panoId: string,
  idType: number = IMAGE_TYPE.OFFICIAL,
): Promise<PanoMeta> {
  const fetchAs = async (type: number): Promise<PanoMeta> => {
    const data = await fetchGoogleJson(buildMetaRequestUrl(panoId, type));
    return parsePanoMessage((data as any)[1][0]);
  };
  const fallbackType =
    idType === IMAGE_TYPE.OFFICIAL ? IMAGE_TYPE.THIRD_PARTY : IMAGE_TYPE.OFFICIAL;

  let meta: PanoMeta | null = null;
  try {
    meta = await fetchAs(idType);
    if (meta.imageType !== null) return meta;
  } catch (error) {
    // パノラマ自体が無いなら種別を変えても結果は同じなので、引き直さない。
    if (error instanceof PanoNotFoundError) throw error;
    // 宣言した種別が違っていただけなら、もう一方の種別で取得できる。
    if (!(error instanceof Error)) throw error;
  }
  try {
    const fallback = await fetchAs(fallbackType);
    if (fallback.imageType !== null) return fallback;
  } catch (error) {
    if (meta === null) throw error;
  }
  if (meta === null) throw new Error(`photometa: ${panoId} のメタデータを取得できませんでした`);
  return meta;
}

const SINGLE_IMAGE_SEARCH_URL =
  'https://maps.googleapis.com/$rpc/google.internal.maps.mapsjs.v1.MapsJsInternalService/SingleImageSearch';

/**
 * 座標からパノラマを解決する。panoIdを指定せずにStreet View(やMap Making App)がその座標を開いたとき、
 * 実際に表示されるのはこの問い合わせが返すパノラマ。
 *
 * 制作時のパノラマのメタデータからは辿れない点が重要で、新しい撮影が反対車線を走った別チェーンだと、
 * タイムマシン候補(`otherCaptures`)にも近傍パノラマ一覧にも現れない。
 * 「保存しているパノラマから見た最新の撮影」では表示されるものを当てられないため、座標から引き直す。
 *
 * レスポンスはpanoId検索と同じ形なので`parsePanoMessage`をそのまま使える。
 * ただし方角などの数値はpanoId検索より丸められた桁で返る(例: 268.85422 と 268.8542175292969)。
 * 見た目に影響しない差だが、同じ地点のheadingは常に同じ経路で取ること(再実行で差分が出ないように)。
 */
export async function findPanoByCoords(
  lat: number,
  lng: number,
  radius = 50,
  idType: number = IMAGE_TYPE.OFFICIAL,
): Promise<PanoMeta | null> {
  const message = [
    ['apiv3', null, null, null, 'US'],
    [[null, null, lat, lng], radius],
    [null, ['en', 'US'], null, null, null, null, null, null, [2], null, [[[idType, true, 2]]]],
    [[1, 2, 3, 4, 6, 8, 12], null, null, null, [], []],
  ];
  const data = (await postGoogleJsonProtobuf(SINGLE_IMAGE_SEARCH_URL, message)) as any;
  const msg = data?.[1];
  // 半径内にカバレッジが無い場合はパノラマの中身が返らない。
  if (!msg?.[1]?.[1] || msg?.[5] == null) return null;
  return parsePanoMessage(msg);
}

if (isMainModule(import.meta.url)) {
  const [, , first, second] = process.argv;
  if (second === undefined) console.log(await getPanoMeta(first));
  else console.log(await findPanoByCoords(Number(first), Number(second)));
}
