# 検証結果・公開前の残作業

対象: 添付の `local-folder-viewer_v00.zip` を基にした公開用ソースの整備。元ファイルは変更していない。

## 今回実施した検証

| 検証 | 結果 |
|---|---|
| Node.js標準単体テスト（`tests/core.test.js`） | 4 PASS、0 FAIL |
| Chromiumの互換性回帰テスト | 39 PASS、0 FAIL、1 SKIP |
| JavaScript構文確認 | 実施済み |
| TypeScript checkJs（YAMLの仮の型宣言を使用、`noUnusedLocals`追加） | PASS。実パッケージの型検査は未実施 |
| 正式ビルド・全Playwright Test | 未実施 |
| YAMLの単体テスト2件、ブラウザ回帰1件 | 未実施（依存関係未取得） |
| package-lock.json生成、npm ci | 未実施（npmレジストリのDNS解決失敗） |
| ESLint、Prettier、Stylelint、html-validate、npm audit | 未実施（依存関係未取得） |
| GitHub Actions・GitHub Pages | 未実施（リポジトリ未作成） |
| Windows・Edge・Firefox・Safariの実機、Gemini | 未実施 |

Chromiumの互換性回帰テストは、正式ビルドとは別の一時的なHTMLで行った。新しいアプリソースと移行したテストケースを実行し、環境内に既存のJSZip 3.10.1、marked 16.3.0、DOMPurify 3.2.6をテスト専用に使用した。旧版ライブラリ、仮のYAML型定義、一時HTMLは公開用成果物に含めていない。esbuild、正式ライブラリ、Playwright Testの実行を代替するものではない。YAMLが必要な1件は明示的にスキップした。File System Access APIの読み書きはモックで検証した。ダウンロードはクリックとBlob生成をモックで確認した。実際のブラウザダウンロード操作は公開版テストに含むが未実施。

## 公開用に追加したもの

- ES Modulesによる独立処理の分割とesbuildビルド。テスト専用成果物を正式版と分離。
- Node.jsへのテスト環境統一。旧32件を維持し、8件のブラウザ回帰、6件の単体テスト、正式UIの操作テストを追加。
- 読み取り権限からの開始、開発用隠しファイルの明示的な有効化、相対リンクの誤解決防止、CSVの空レコード保持・構文エラー時のソース表示、YAMLライブラリ利用、下書きダウンロード、モバイルフォーカス制御。
- GitHub Actionsの品質検査・Pages公開・公開後スモーク、SHA固定、Dependabot、開発用設定、公開文書、MITライセンス案。

## 公開の受入条件

現時点では正式版の公開準備を完了したとは判断しない。以下を全て実施する。

1. インターネット接続可能な環境で `npm install --package-lock-only --ignore-scripts`、`npm ci` を実行し、lockfileを生成・コミットする。指定した依存バージョン・ライセンスを確認する。
2. `npm run format`、`npm run audit:runtime`、`npm run verify` を実行し、指摘や失敗を修正する。正式版・単体テスト・全回帰テストを通過させる。
3. 公開権利、MITライセンス、機密情報の混入がないことを確認する。
4. `docs/publishing.md` に従いリポジトリを作成し、設定、CI、Pages公開、公開後スモークを確認する。
5. `tests/manual-validation.md` を実施する。Geminiの取得結果はDOM保持とは区別する。実機の動作を確認してから対応ブラウザや機能説明を確定する。

アプリ内のリンター・フォーマッターやCodeMirrorへの移行は、公開準備とは独立した機能変更であり、今回追加していない。状態を共有する処理は `app.js` に残した。別の状態管理ライブラリや不要な循環依存を導入していない。


## Dependabot設定変更の検証

- npm・GitHub Actionsとも通常のバージョン更新PRを停止し、セキュリティ更新のみを対象とする設定に変更。
- CI完了後に別workflowで対象PRを判定し、マージ成功後にmainのCIを明示的に起動する。既存の `ci.yml` とアプリソースは変更していない。
- YAML構文とBash構文を確認。GitHub CLIをモックに差し替えたシェル処理の検証15件が成功（正常マージ、CI失敗、CIスキップ、別workflow、別作成者、draft、head変更、別リポジトリ、別base、ラベルなし、複数候補、未検証署名、マージ拒否、マージ未成立、dispatch失敗）。GitHub Actionsの条件式評価や実際のAPI・権限・ブランチ保護は未検証。
- リポジトリ未作成のため、Dependabot有効化、ラベル作成、必須checkの設定、実際のPRマージ・Pages公開は未実施。`docs/publishing.md` に従い確認する。
