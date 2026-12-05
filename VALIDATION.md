# 検証結果と残作業

最新の自動検証結果は [GitHub Actions](https://github.com/ryu-yoshikawa-pro-vision/local-folder-viewer/actions) を参照する。PRごとの結果をこの文書へ転記しない。

## 自動検証

`npm ci` と lockfile、lint、format、checkJs、正式ビルド、Node.js単体テスト、Playwright TestをCIで検証する。PR #1のCIではUbuntu 26.04がPlaywright 1.58.2に未対応だったため、Ubuntu 24.04へ固定した後に単体6件・ブラウザ41件が成功した（変更前の基準結果）。今回追加したテストの結果は対象PRの最新CIを確認する。

CodeQLの分析結果はSecurity画面で確認する。実行時依存関係の監査はHigh以上を失敗条件とする。開発用依存関係もDependabotと `npm audit --json` で確認する。

## 実機・運用確認

| 項目 | 状態 |
|---|---|
| Windows Chromeの実ファイル保存・権限・外部競合 | 未確認 |
| Edge・Firefox・Safari | 未確認 |
| 単一HTMLの実機オフライン動作 | 未確認 |
| Geminiによる複数タブ参照 | 未確認 |
| GitHub Pagesの初回デプロイと公開後スモーク | [PR #1マージ後に成功](https://github.com/ryu-yoshikawa-pro-vision/local-folder-viewer/actions/runs/46820519700) |
| Dependabotの実際のセキュリティ更新PR自動マージ | 未確認 |
| Node.jsの実際のセキュリティ更新PR自動マージ | トークン設定・初回更新時に確認 |
| 公開権利・ライセンスの権利者確認 | 管理者確認 |

実機検証は [tests/manual-validation.md](tests/manual-validation.md) に従う。モックでのファイル書き込み、DOM保持の確認は実機やGeminiの検証を代替しない。確認した環境・日付・結果を記録する。

## ファイル取り込み

差分表示・承認・保存・競合・キャンセルは自動検証の対象とする。Windows Chromeの実ファイル保存、Geminiの出力ファイルを使った差分確認、オフライン版の操作は実機確認が必要。

レビュー対応として、大規模変更の完全な差分表示、長い行の分割、再比較、不可視文字、コピーと別名ダウンロード、差分画面の反復開閉を自動検証に追加した。性能計測は `npm run test:perf` の `replacement_performance` を参照する。

差分専用性能テストは処理別のLong Task、準備・表示・コピー用差分生成・再比較・保存更新の時間、CDPによる各処理終了時のヒープ使用量を記録する。処理中の瞬間的なピークメモリを保証する測定ではない。32MiB付近のタブ容量、読み込み失敗、再比較失敗、正式配布版・オフライン版でのZIP取り込みと別名ダウンロードも自動検証の対象とする。
