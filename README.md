# GeoGuessr Vision

[Vali](https://github.com/geoguessrwaiwai-lab/Vali)などで生成済みの地点JSON(`extra.tags`を持つ形式)に対して、Street Viewの見え方から**カメラ世代・著作権年・車体色**を判定し、タグ付けしたJSONを保存するためのコンピュータビジョン・機械学習ツールです。

## セットアップ

```bash
git clone https://github.com/geoguessrwaiwai-lab/geoguessr-vision.git
cd geoguessr-vision
npm install
```

## 地点JSONの整形 (`normalize-map-json.ts`)

Map Making App / GeoGuessrのエクスポートJSONを、マップ制作で毎回手作業していた形に一括で揃えます。

```bash
npx tsx normalize-map-json.ts <input.json> [output.json] [オプション]
```

| やること       | 内容                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- |
| フィールド統一 | `pitch`/`zoom`を0、`countryCode`/`stateCode`を`null`にし、`panoId`を`extra.panoId`へ集約 |
| 重複削除       | 同じ`panoId`の地点を1件にまとめる(`tags`は和集合でマージ)                                |
| 消失の削除     | パノラマが既に存在しない(差し替え・削除された)地点を削除する                             |
| 非公式の削除   | 非公式(サードパーティ)カバレッジの地点そのものを削除する                                 |
| heading修正    | 撮影車両の**真の進行方向**に書き換える                                                   |
| panoId固定     | トップレベル`panoId`に公式パノラマのIDを入れて固定する                                   |

headingを直すのは、Map Making Appが道路の接続(link)の先頭を向きとして採用しており、この並び順が進行方向を表していないため、約半数の地点が撮影車の進行方向と逆を向いて作られるからです。進行方向を知っているのはパノラマのカメラ姿勢だけなので、そちらを使います。

`panoId`を固定するのは、**同じ座標に後からサードパーティ(ユーザー投稿)のカバレッジが現れることがある**ためです。`panoId`が`null`の地点は座標から「最新の撮影」が解決されるので、公式のGoogle撮影で作った地点が、いつのまにか非公式のパノラマに差し替わってしまいます。公式/非公式は著作権表記では判別できず(サードパーティでも`© <年> Google`と出ることがある)、Googleのメタデータ上のパノラマIDの種別(公式=2 / サードパーティ=10)で見分けます。

**パノラマが既に存在しないpanoId**(撮影が差し替えられた・削除された)に対して、photometaはエラーではなく中身の無い200を返します。こうした地点は進行方向も直せず、`panoId`を固定すると座標から現在のカバレッジへフォールバックできなくなって地点自体が開けなくなるため、固定もできません。残しても制作時に選んだパノラマではなくなっているので、既定では地点ごと削除します(`--keep-missing`で残せます。残した場合は`panoId`を`null`のままにし、固定しなかった件数を報告します)。

非公式の削除は「その地点自体が非公式カバレッジだった場合に、地点ごと取り除く」処理です(`panoId`固定は、公式の地点が非公式に差し替わるのを防ぐ別の処理)。photometaはリクエストでパノラマIDの種別を宣言する必要があり、種別が合っていないと400、またはIDの種別を含まない中身の薄い200が返ります。そのため`getPanoMeta()`は必要に応じて種別を変えて引き直し、種別を確定させます。**IDの文字数や接頭辞では判別できません** — サードパーティには`CIABIh…`(28文字)もありますが、公式と同じ22文字の`CIHM0og…`も存在します。削除は取り返しがつかないため、種別がサードパーティと**確定した地点だけ**を消し、通信失敗や種別不明の地点は残して件数を報告します。

主なオプション:

- `--dry-run` … ファイルを書かず、何が変わるかだけ報告する
- `--pin=all|unofficial|none` … `panoId`を全地点で固定する(既定)／サードパーティに上書きされる地点だけ固定する／全件`null`にする
- `--report=<path.csv>` … サードパーティ撮影に上書きされる地点の一覧をCSVで書き出す
- `--keep-pitch-zoom` / `--keep-duplicates` / `--keep-missing` / `--keep-unofficial` / `--keep-heading` … 各ステップを省く

出力先を省略すると入力ファイルを上書きし、直前の内容を`<input>.bak`(既にあれば`.bak2`, `.bak3`, ...)に残します。書き出しは1地点1行なので、エディタやgitの差分で地点単位の変更が追えます。

## タグ付けの方針

`extra.tags`に付けるタグは、地点のカメラ世代に応じて、以下の6種類だけです。

| #   | 付与する条件                           | タグの意味          | タグの名称例                                          |
| --- | -------------------------------------- | ------------------- | ----------------------------------------------------- |
| 1   | 常に                                   | カメラの世代        | `Gen1`, `Gen2`, `Gen3`, `Gen4`, `Smallcam`, `Shitcam` |
| 2   | 常に                                   | 撮影月              | `January`, ..., `December`                            |
| 3   | Gen4 or Smallcam                       | 透かしの著作権年    | `©2023`, `©unclear`                                   |
| 4   | Gen4                                   | 車体色              | `Blue`, `Black`                                       |
| 5   | Gen4（著作権年が判明した地点だけ）     | 車体色+著作権年     | `Blue 2023`                                           |
| 6   | Smallcam（著作権年が判明した地点だけ） | `Smallcam`+著作権年 | `Smallcam 2026`                                       |

補足:

- 最終的にアウトプットされたJSONの利便性を踏まえ、`Smallcam`は`Gen4`と対等な独立した世代として扱います。
- 撮影月はGoogleメタデータの撮影日から機械的に取得できるため、カメラの世代を問わず全地点で自動タグ付けします。
- Gen4およびSmallcam以外の地点では、車体色および著作権を判定しません。これらの世代のパノラマは画質が不鮮明で学習精度が低く判定難度が高いためです。
- 著作権はOCR（光学文字認識）によって判定しています。曇りの場合など、パノラマから著作権を明瞭に判定できない場合は`©unclear`とします。

## カメラ世代

カメラ世代は以下の方法によって分類を実行します。

### ResolutionHeight

Googleのストリートビューのメタデータから得られる`ResolutionHeight`(解像度)を用いると、以下のように大まかにカメラ世代を区分できます。

| ResolutionHeight | 区分                        |
| ---------------- | --------------------------- |
| `1664`以下       | `Gen1`                      |
| `8192`           | `Gen4` / `Smallcam`         |
| `6656`           | `Gen2` / `Gen3` / `Shitcam` |

### Gen4 or Smallcam の判定

機械学習によって判定を行います。未実装。

### Gen2 or Gen3 or Shitcam の判定

まず、Shitcamは「国・撮影年」の組み合わせを用いるだけで機械的に区別できます。つまり、現時点ではShitcamの画質やカメラの特徴を本質的に検出して判断していません。今後新たに新しい国で出現したShitcamなどは一時的に判定を見逃しますが、これは意図的に許容しています。

残る「Gen2とGen3の区別」について説明します。

まず、事前に私が目視で行った`label-tool/gen2-vs-gen3`でのラベリング結果(1941件)では、2011年だけがGen2/Gen3混在(約52%/48%)で、2009年以前は100%Gen2、2012年以降は100%Gen3という綺麗な境界でした。そこで、この境界を信頼し、2009年以前を`Gen2`、2013年以降を`Gen3`として機械的に区別することにしました。

| 撮影年   |    Gen2 |     Gen3 |     合計 |
| -------- | ------: | -------: | -------: |
| 2008     |      34 |        0 |       34 |
| 2009     |     429 |        0 |      429 |
| 2010     |     436 |        0 |      436 |
| 2011     |      39 |       36 |       75 |
| 2012     |       0 |       80 |       80 |
| 2013     |       0 |      149 |      149 |
| 2014     |       0 |      119 |      119 |
| 2015     |       0 |      265 |      265 |
| 2016     |       0 |      130 |      130 |
| 2017     |       0 |       21 |       21 |
| 2018     |       0 |      139 |      139 |
| 2019     |       0 |       64 |       64 |
| **合計** | **938** | **1003** | **1941** |

さらに、国や地域によってはそもそも「Gen2は存在しない（例:コロンビア）」「Gen3は存在しない（例:マン島）」というケースがあり、このような場合は撮影年度によらず機械的に区別できます。

それでも決まらない地点(2010〜2012年に撮影、かつ、その国・地域にGen2/Gen3両方が存在する場合)だけを、最後に機械学習モデルによって判断する方針としています。

Gen2 ve Gen3を判定する機械学習モデルの詳細については、後段「モデル2: Gen2 vs Gen3」を参照してください。

## モデル1: Gen4 & Smallcam

（実装の詳細を記述します）

ここでは、カメラ世代だけではなく、車の色まで判定を行います。

## モデル2: Gen2 vs Gen3 (`models/gen2-vs-gen3.onnx`)

事前に私が目視で行ったラベリング結果`label-tool/gen2-vs-gen3/labels.json`を用いて、`training/gen2-vs-gen3`にてモデルを生成しています。

1941件のデータを、年代やGen2/Gen3の比率が偏らないように

- 学習用(train): 1359件
- 調整用(val): 291件
- 最終評価用(test): 291件

に分けて学習を行いました。

そして生成したモデルを最終評価用(test)291件の地点で最終テストしたところ、間違いは2件だけで、Gen2/Gen3双方を考慮した評価指標でも99.31%相当の非常に高い性能となっています。

`ResolutionHeight: 6656` の地点を含むJSON `input.json` が手元にある場合、以下のように仕分けを行います。

```bash
# まず機械的にShitcamのタグ付けをする
npx tsx tag-shitcam.ts input.json step0.json --only-untagged
# `input.json` → `step0.json`

# 残された「Gen2 or Gen3」の地点のうち、機械的に「Gen2 or Gen3」を判定できる地点のタグ付けをする
npx tsx tag-gen2-gen3-by-rule.ts step0.json step0b.json --only-untagged
# `step0.json` → `step0b.json`

# 最後に残された「Gen2 or Gen3」の地点は機械学習モデルを用いて「Gen2 vs Gen3」を判定してタグ付けをする
npx tsx tag-gen2-gen3-by-model.ts step0b.json step1.json --only-untagged
# `step0b.json` → `step1.json`
```

いずれのコマンドでも、入力JSONに含まれる`Gen1`,`Gen4`,`Smallcam`の地点はタグ付けが行われないだけで、そのまま出力JSONに含まれます。

## OCR（光学文字認識）: 著作権

```bash
npx tsx tag-shitcam.ts input.json step0a.json
npx tsx tag-gen2-gen3-by-rule.ts step0a.json step0.json --only-untagged
npx tsx capture-locations.ts step0.json ./renders --only-untagged
# → renders/*-front.jpg, *-back.jpg, *-watermark.jpg をClaude Codeなどに読ませ、
#   上記「タグ付けの方針」に沿って世代・車体色のtags.jsonを作らせる
npx tsx apply-tags.ts step0.json tags.json step1.json

npx tsx tag-watermark-year.ts step1.json step2.json --only-untagged
npx tsx tag-month.ts step2.json output.json --only-untagged
```

`extra.tags`に重複なくマージされます(panoIdの突合チェック付き)。詳細は各スクリプトの冒頭コメント参照。

透かしの著作権年は、[igs](https://github.com/iggedi-ig-ig)氏の[copyright-labeller](https://github.com/iggedi-ig-ig/copyright-labeller)(著作権OCRツール、~2/3のカバー率・~95%の正解率とのこと)と同じ技術方針(OCRの認識文字種を透かしが取りうる文字だけに絞り、1回のOCR結果を鵜呑みにせず複数の検出が一致した場合だけ採用する)を採用した`tag-watermark-year.ts`で自動タグ付けします。

- 認識文字種を`0-9`・`Google`・スペースのみに制限(小さく低コントラストな文字に対する誤認識の大半はここで削れる)
- 同じ切り出し画像に対しTesseractのページ分割モードを変えて2回OCRし、両方が同じ年で一致した場合のみ採用
- 一致しなかった/年号が全く読めなかった場合は、黙ってスキップせず`©unclear`タグを付けて目視レビューに回す(ただしタグを書き込むのはGen4/Smallcamの地点のみ。上記「タグ付けの方針」参照)

## 機械学習の方針

front単体・back単体では判断がつきにくいため、**FrontとBackを1組の入力として扱う2分岐モデル**で学習する方針です。

```
front.jpg ──▶ [CNN backbone] ──▶ 特徴ベクトルA ─┐
               (重み共有)                        ├─▶ 結合 ──▶ MLP ──▶ 世代・色
back.jpg  ──▶ [CNN backbone] ──▶ 特徴ベクトルB ─┘
```
