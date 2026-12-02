# Local Folder Viewer

ローカルのフォルダやZIPファイルをブラウザで閲覧・編集するツールです。複数ファイルの描画内容をDOMに保持し、ChromeのGeminiなどにページの内容を共有する際に使えます。

公開URLはGitHub Pages設定後に確定します（`https://<owner>.github.io/local-folder-viewer/`）。公開前の確認事項は [docs/publishing.md](docs/publishing.md) と [VALIDATION.md](VALIDATION.md) を参照してください。

## 使い方

1. GitHub Pagesを開くか、ビルド済みの単一HTMLをChromeで開く。
2. 「フォルダを開く」または「ZIPを開く」を選択する。ドラッグ&ドロップにも対応。
3. ファイルを選択する。マルチタブでは別のファイルを開いても既存タブの描画内容を保持する。
4. テキストファイルは「編集」またはCtrl+Eで編集できる。保存可能なファイルは「保存」またはCtrl+Sで上書きする。読み取り専用のファイルやZIPの下書きはダウンロードできる。
5. Web版では「オフライン版をダウンロード」から単一HTMLを取得できる。以後はネットワークやNode.jsなしで利用できる。

Chromeを主な対応ブラウザとする。File System Access APIが使えるブラウザでユーザーが許可した場合のみ、直接保存できる。その他の環境ではフォルダ選択用の旧API、ZIP、ダウンロードを利用する。Edge、Firefox、Safariの実機確認状況は `VALIDATION.md` に記録する。

## 主な機能

| 形式 | 表示・操作 |
|---|---|
| Markdown（md、markdown、mdx） | Markdownとして表示、目次、ローカル画像、相対リンク、YAML Frontmatter、テキスト編集 |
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
| タブ数 / 同時読み込み | 30 / 4 |
| 開いているタブの内容バイト数の目安 | 32 MiB |
| CSV・TSV描画セル数 / Markdown要素数 | 100,000 / 50,000 |

上限超過時はエラーかソース表示になる。ZIP64、分割ZIP、暗号化ZIP、不正パス、重複パスなどは拒否する。実メモリや画像デコード負荷を完全に制限できるわけではない。

## 開発

Node.js 22 LTS、npmを使用する。Pythonは不要。

```bash
npm ci
npx playwright install chromium
npm run dev
```

LinuxのCIでは `npx playwright install --with-deps chromium` を使用する。開発サーバーは `http://127.0.0.1:4173/local-folder-viewer/` のみにバインドする。編集したソースは再ビルドで反映する。

**現在の納品物は初回lockfileが未生成。** インターネット接続可能な開発環境で最初に `npm install --package-lock-only --ignore-scripts` を実行し、生成した `package-lock.json` をGit管理する。その後は `npm ci` を使用する。`npm run format` を最初に実行し、lint・型検査・テストの指摘を解消してから公開する。

| コマンド | 用途 |
|---|---|
| `npm run dev` | ビルドしてローカルサーバーを起動 |
| `npm run lint` | ESLint、Stylelint、html-validate |
| `npm run format` / `npm run format:check` | Prettierで整形 / 確認 |
| `npm run typecheck` | JavaScriptのcheckJs |
| `npm run test:unit` | Node.js標準の単体テスト |
| `npm run test:e2e` | Playwrightの回帰・操作テスト |
| `npm run test` | 全自動テスト |
| `npm run build` | 正式配布物の生成 |
| `npm run audit:runtime` | 実行時依存関係の監査 |
| `npm run verify` | lint、整形確認、型検査、正式ビルド、全テスト |

構成・制約は [docs/architecture.md](docs/architecture.md)、実機検証は [tests/manual-validation.md](tests/manual-validation.md) を参照。正式ビルドは `dist/index.html` と同一内容の `dist/local-folder-viewer.html`、ライセンス情報を生成する。`dist/` やテスト専用ビルドはGit管理しない。


Dependabotはnpm・GitHub Actionsのセキュリティ更新のみを対象とします。専用ラベルとCI成功を確認したPRを自動でsquash mergeし、mainのCIとPages公開を実行します。公開時の必須設定は [docs/publishing.md](docs/publishing.md) を参照してください。

## ライセンス・不具合報告

MIT Licenseを採用する案（公開前に権利者の確認が必要）。`LICENSE` を参照。第三者ライブラリのライセンスは正式ビルドに含める。通常の不具合はGitHub Issues、セキュリティ問題は [SECURITY.md](SECURITY.md) の手順に従う。報告に実際の業務データや機密情報を含めない。
