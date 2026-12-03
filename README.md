# Local Folder Viewer

ローカルのフォルダやZIPファイルをブラウザで閲覧・編集するツールです。複数ファイルの描画内容をDOMに保持し、ChromeのGeminiなどにページの内容を共有する際に使えます。

公開先: [GitHub Pages](https://ryu-yoshikawa-pro-vision.github.io/local-folder-viewer/)（初回デプロイの成功は [Actions](https://github.com/ryu-yoshikawa-pro-vision/local-folder-viewer/actions) で確認）。実機検証状況は [VALIDATION.md](VALIDATION.md) を参照してください。

## 使い方

1. GitHub Pagesを開くか、ビルド済みの単一HTMLをChromeで開く。
2. 左サイドバーの「フォルダを開く」または「ZIPを開く」アイコンを選択する。ドラッグ&ドロップにも対応。
3. ファイルを選択する。マルチタブでは別のファイルを開いても既存タブの描画内容を保持する。
4. テキストファイルは「編集」アイコンまたはCtrl+Eで編集できる。保存可能なファイルは「保存」またはCtrl+Sで上書きする。読み取り専用のファイルやZIPの下書きはダウンロードできる。
5. Web版では「オフライン版をダウンロード」アイコンから単一HTMLを取得できる。以後はネットワークやNode.jsなしで利用できる。

操作アイコンはマウスポインターを合わせるかキーボードでフォーカスすると説明を表示します。タッチ操作では操作名も表示します。保存・破棄・文字コードを変更してダウンロードする操作は文字を残しています。

Chromeを主な対応ブラウザとする。File System Access APIが使えるブラウザでユーザーが許可した場合のみ、直接保存できる。その他の環境ではフォルダ選択用の旧API、ZIP、ダウンロードを利用する。Edge、Firefox、Safariの実機確認状況は `VALIDATION.md` に記録する。

## 主な機能

| 形式 | 表示・操作 |
|---|---|
| Markdown（md、markdown、mdx） | Markdownとして表示（本文内の改行を反映）、目次、ローカル画像、相対リンク、YAML Frontmatter、テキスト編集 |
| CSV・TSV | テーブル、段階表示、全文ソース、テキスト編集 |
| JavaScript、JSON、YAML、HTML、CSS、Pythonなど | 対応言語の構文ハイライトとテキスト編集 |
| PNG、JPEG、GIF、WebP、SVGなど | 画像表示。SVGはソース表示も可能 |
| PDF、Officeファイル、その他バイナリ | ファイル情報のみ |
| ZIP | 制限付きの遅延展開・閲覧。元ZIPへの直接書き込みは行わない |

「開発用の隠しファイルも表示」を選択してフォルダやZIPを読み込むと、`.github`、`.agents`、`.claude` や許可リストに含まれる設定ファイルも表示する。選択変更は次回の読み込み・更新時に適用される。`.git`、`.env`、`settings.local.json` 等は引き続き除外する。ファイル名の除外規則は機密情報の検出・保護を保証しない。

## 保存とデータ保護

- フォルダ選択時は読み取り権限を要求し、保存時に書き込み権限を要求する。
- UTF-8（BOMあり・なし）、統一LF・CRLFのみ直接保存できる。Shift_JIS、UTF-16、文字コード不明、混在改行は上書きを禁止する。非対応文字コードの下書きは別名のUTF-8テキストとしてダウンロードできる。
- 保存中の追加入力は未保存として残る。保存中の破棄やフォルダ切替は制御する。未変更ファイルは書き込まない。
- 外部変更を検出すると保存を中止する。強制上書きは行わない。下書きのコピー・ダウンロード後に再読み込みし、必要な変更を再適用する。
- 保存前、書き込み開始後、コミット直前の比較と排他書き込みは競合低減策であり、外部アプリとの競合をOS全体で原子的に防止するものではない。
- フォルダ再読み込みでは未保存確認後にタブを閉じ、直前のファイルが残っていれば開く。ZIP・旧APIは再選択が必要。
- 外部画像は読み込まない。外部リンクはユーザーの操作で開く。解決不能のローカルリンクでは画面を離脱しない。
- Escを押してからTabでエディタから移動できる。

## プライバシーとGemini

アプリはファイル本文・ファイルハンドルを外部サービスへ送信・永続保存しない。アクセス解析、CDN、外部フォントは使用しない。GitHub Pages自体のアクセスログや、利用者がブラウザのAI機能に明示的に共有するデータはこの説明の対象外。GitHub Pagesに読み書きを許可する前に公開元を確認する。

マルチタブは描画済みDOMを保持する。Geminiが取得する内容・精度・上限は保証しない。CSVの未描画行はソース表示で確認できる。機密資料を開いた状態でページをAIへ共有しない。タブを閉じても過去のAI会話に送信した情報は消去されない。

## リソース制限

| 対象 | 上限 |
|---|---:|
| ファイル数 / 列挙項目数 | 20,000 / 50,000 |
| パス階層 | 64 |
| ファイル読み込み・ZIP内1ファイル | 16 MiB |
| 通常テキスト / Markdown / CSV・TSV | 4 / 1 / 2 MiB |
| ZIP入力 / 中央ディレクトリ上の展開合計 | 32 / 128 MiB |
| タブ数 / 同時読み込み（タブ生成・Markdown画像の合計） | 30 / 4 |
| 同時読み込み中の入力予約合計 | 32 MiB |
| 画像1ファイル / 全タブの画像画素数 | 1,600万 / 3,200万画素 |
| 開いているタブの内容バイト数の目安 | 32 MiB |
| CSV・TSV描画セル数 / Markdown要素数 | 100,000 / 50,000 |
| CSV・TSV初期表示 / 追加表示 | 1,000行かつ5,000データセル / 2,000行かつ10,000データセル |
| CSV・TSV解析行数 / 列数 / セル数 | 100,000 / 1,000 / 250,000 |
| 全タブの詳細プレビュー要素数 | 200,000（全文ソース表示の少数要素を除く） |
| 目次の表示件数 | 先頭1,000件（本文は保持） |

上限超過時はエラーかソース表示になる。CSVの解析上限を超えた場合は全文ソースを表示する。編集によりタブ合計サイズを超えた場合は下書きを保持し、プレビュー更新・新規タブを制限する。ZIP内のファイルは遅延展開時にサイズとCRC32を照合する。全タブの詳細プレビュー要素数の上限を超える場合は全文ソースに切り替える。構文ハイライトも制限する。他のタブを閉じた後、テーブル表示・プレビュー再試行で再描画できる。編集時の目次は本文直下の見出しに対応する。ZIP64、分割ZIP、暗号化ZIP、不正パス、重複パスなどは拒否する。画像はBlob URL生成前に形式別の寸法検査を行い、不明な寸法や上限超過は表示しない。PNG（APNG）・GIF・WebPはフレーム数も考慮し、アニメーションAVIFは表示しない。SVGはXMLとして検査する。絶対寸法または有効なviewBoxから寸法を評価し、一般的なインラインの描画属性と非再帰の内部参照を許容する。寸法不明、スタイルシート、外部参照、アニメーション、フィルターなど、負荷を評価できないSVGはソース表示のみとする。ICOは内部PNG・DIBの寸法とディレクトリ上の寸法を照合する。SVGの内部参照は循環や展開後のパス・座標列の量も検査する。検査はデコード負荷の抑制策であり、すべての画像の展開後メモリや描画負荷を保証するものではない。

## 開発

`.node-version` に指定したNode.js 26 LTSとnpmを使用する。CIも同じバージョンに固定し、`.npmrc` の `engine-strict=true` により `engines.node` を満たさない環境での依存関係インストールを拒否する。Pythonは不要。DependabotのモックテストはBashとjqが利用可能な環境で実行し、LinuxのCIでは必須とする。

```bash
npm ci
npx playwright install chromium
npm run dev
```

LinuxのCIでは `npx playwright install --with-deps chromium` を使用する。開発サーバーは `http://127.0.0.1:4173/local-folder-viewer/` のみにバインドする。編集したソースは再ビルドで反映する。

`package-lock.json` はGit管理済み。通常は `npm ci` を使用する。変更時は `npm run format`、`npm run verify` を実行し、依存関係変更時は `npm run audit:runtime` も実行する。Node.js自体のセキュリティ更新は毎日確認し、更新PRを作成する。初回の認証設定は [公開手順](docs/publishing.md#6-nodejsのセキュリティ更新) を参照。

| コマンド | 用途 |
|---|---|
| `npm run dev` | ビルドしてローカルサーバーを起動 |
| `npm run lint` | ESLint、Stylelint、html-validate |
| `npm run format` / `npm run format:check` | Prettierで整形 / 確認 |
| `npm run typecheck` | JavaScriptのcheckJs |
| `npm run test:unit` | Node.js標準の単体テスト |
| `npm run test:e2e` | Playwrightの回帰・操作テスト |
| `npm run test:perf` | 1ワーカーで大規模ツリー・プレビューの処理時間、Long Task、JSヒープ・DOMノード数を記録 |
| `npm run test` | 全自動テスト |
| `npm run build` | 正式配布物の生成 |
| `npm run audit:runtime` | 実行時依存関係の監査 |
| `npm run verify` | lint、整形確認、型検査、正式ビルド、全テスト |

構成・制約は [docs/architecture.md](docs/architecture.md)、実機検証は [tests/manual-validation.md](tests/manual-validation.md) を参照。正式ビルドは `dist/index.html` と同一内容の `dist/local-folder-viewer.html`、ライセンス情報を生成する。`dist/` やテスト専用ビルドはGit管理しない。


Dependabotはnpm・GitHub Actionsのセキュリティ更新のみを対象とします。専用ラベルとCI成功を確認したPRを自動でsquash mergeし、mainのCIとPages公開を実行します。公開時の必須設定は [docs/publishing.md](docs/publishing.md) を参照してください。

## ライセンス・不具合報告

ライセンス表記は [MIT License](LICENSE)。公開権利と権利者表記は管理者が確認する。第三者ライブラリのライセンスは正式ビルドに含める。通常の不具合はGitHub Issues、セキュリティ問題は [SECURITY.md](SECURITY.md) の手順に従う。報告に実際の業務データや機密情報を含めない。
