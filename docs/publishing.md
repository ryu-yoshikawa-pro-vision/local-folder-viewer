# GitHub公開手順

## 1. 公開前の確認

- コード、テストデータ、履歴、設定ファイルに業務データ・個人情報・認証情報・非公開資料が含まれないことを確認する。
- コードを公開する権利とMIT Licenseを付与する権利を確認する。`LICENSE` の権利者表記は権利者の承認を得る。
- `.node-version` に指定したNode.js 26 LTSを用意する。CIも同じバージョンを使用する。lockfileは登録済み。

```bash
npm ci
npx playwright install chromium
npm run format
npm run audit:runtime
npm run verify
```

`package-lock.json` をGit管理する。品質検査を無効化して公開しない。実行環境に応じてPlaywrightのLinuxシステム依存関係を導入する。Windows Chromeで `tests/manual-validation.md` の直接保存・オフライン・Gemini検証を行う。正式HTMLは `dist/index.html` と `dist/local-folder-viewer.html`。

## 2. リポジトリ

[公開リポジトリ](https://github.com/ryu-yoshikawa-pro-vision/local-folder-viewer) は作成済み。変更はPR経由でmainへ反映する。初回のリポジトリ作成コマンドは不要。

## 3. GitHub Pages

1. Settings → Pages → Build and deployment → Source を GitHub Actions に設定する。
2. Enforce HTTPSを有効にする。Actionsの `Verify and deploy` をmainで実行する。
3. static-checks、unit、e2e、performance、verify、deploy、smokeの全jobが成功したことを確認する。verifyは4つの検証jobの合否を集約する。初回pushがPages設定前に実行された場合は設定後に再実行する。
4. [公開URL](https://ryu-yoshikawa-pro-vision.github.io/local-folder-viewer/) とREADMEのリンクを確認する。
5. `github-pages` 環境のDeployment branches and tagsをmainに制限する。公開URLでフォルダ読み込み・直接保存・Geminiの実機確認を行う。

CIはPRで読み取り専用の品質検査を実施し、mainの検証成功後だけ正式版を公開する。公式Actionsをcommit SHAに固定している。古いmainのデプロイはmainの現在SHAと比較して中止する。公開後はHTTPレスポンスと検証済み成果物のSHA-256を照合し、Playwrightで公開ページを確認する。失敗した場合はActionsログを確認し、修正をPR経由で反映する。

## 4. リポジトリ設定

| 設定 | 推奨値 |
|---|---|
| Rulesets または Branch protection | mainへの変更はPR経由、必須check `verify`（GitHub Actionsを実行元に指定）、Require branches to be up to date before mergingを有効、バイパスなし、force push禁止、削除禁止 |
| レビュー承認数 | 個人開発の場合は0（他人の承認を必須にしない） |
| Workflow permissions | Read repository contents and packages permissions |
| Dependency graph / Dependabot alerts / security updates | 有効 |
| Secret scanning / Push protection | 利用可能な設定を有効 |
| Private vulnerability reporting | 有効 |
| Code scanning | CodeQL default setupをJavaScript向けに有効（専用workflowを増やさない） |
| Dependabot | セキュリティ更新のみ。通常のバージョン更新PRは停止 |
| Allow squash merging | 有効 |
| Merge queue | 無効（現在のCIはmerge_groupに未対応） |

初回のcheckが実行されてから必須checkを指定する。設定の名称や利用可能な機能はアカウント・GitHubの現行UIに依存する。

## 5. Dependabotのセキュリティ更新と自動マージ

`.github/dependabot.yml` の `open-pull-requests-limit: 0` は通常のバージョン更新PRを停止する。npmとGitHub Actionsのセキュリティ更新は継続する。`schedule` は設定上必要な項目であり、セキュリティ更新を週次まで遅らせる指定ではない。

初回公開時は、次の順序で設定する。

1. 上記のmain保護、必須check `verify`、最新base必須、バイパスなし、squash merge許可を設定する。初回CIが未実行なら先に実行する。レビュー承認を必須にしない（他の保護条件がある場合は自動マージより優先される）。
2. IssuesまたはPull requestsのLabelsから `security-update` ラベルを作成する。CLIなら `gh label create security-update --description "Dependabot security updates only" --color B60205` を実行する。
3. SettingsのSecurity関連設定でDependency graph、Dependabot alerts、Dependabot security updatesを有効にする。先に `package-lock.json` をコミットする。
4. 旧設定で作成された通常更新PRがある場合は自動マージ対象から除外する。`security-update` を手動付与しない。既存PRのラベルの有無は確認する。
5. 最初のセキュリティ更新PRで、PRの `Verify and deploy` → `Merge Dependabot security updates` → mainの `Verify and deploy` → Pages公開後スモークの順に成功することを確認する。

自動マージworkflowはCI完了を契機とし、PRのCI成功時だけマージjobを実行する。同一リポジトリのDependabot PR・main宛て・`security-update` ラベル・CIと同一head SHA・Dependabotによる検証済み署名付きコミットを確認する。通常更新を停止した設定と専用ラベルを組み合わせた運用上の判定であり、個々のGHSAやアラートとの対応をAPIで照合するものではない。ラベルを他用途に使わない。PRコードのcheckoutや実行、PR由来のartifact取得は行わない。`verify` の成功を確認し、GitHubの保護ルールを経由してsquash mergeする。CI失敗、競合、追加コミット、保護条件の未達成、権限不足では自動マージしない。

マージにはjob単位の `GITHUB_TOKEN` を使い、PATや外部サービスは追加しない。`GITHUB_TOKEN` によるマージではpush起点のworkflowが実行されないため、成功後にmainのCIを `workflow_dispatch` で起動する。GitHubの組み込みAllow auto-merge設定は不要。Actionsの既定権限は読み取り専用のままにする。

GitHub上での実行は未検証。リポジトリのポリシーによる書き込み制限、workflowファイル更新の権限不足、署名情報取得失敗等で自動マージできない場合は、ログとPRを確認し、通常の保護ルールを満たした状態で手動マージする。権限を無条件に拡大しない。マージ後のdispatchは最大3回試行する。すべて失敗した場合は、Actionsからmainの `Verify and deploy` を手動実行する。CIが失敗したPRの修正は通常のPR運用で行い、CIを無効化しない。

参考: [Dependabot security updates](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-security-updates)、[GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token)

## 6. Node.jsのセキュリティ更新

`Update Node.js security releases` は毎日11:23（日本時間）にNode.js公式の `https://nodejs.org/dist/index.json` を取得する。現在の固定版より新しい26 LTSの `security: true` のうち最高のバージョンだけを選ぶ。通常更新、プレリリース、別メジャーは対象外。`.node-version`、`package.json`、`package-lock.json` のルートのNode.js要件を同時に更新し、依存ライブラリのバージョンは変更しない。

### 初回設定

GitHubの現行仕様では、`GITHUB_TOKEN` で作成したPRのCIには手動承認が必要になる。そのため、PR作成、既存更新PRのbase更新、古いPRへの通知コメントにのみ、リポジトリ所有者のfine-grained personal access tokenを使う。

1. [Fine-grained tokens](https://github.com/settings/personal-access-tokens/new) から、対象リポジトリだけを選択し、期限を設定したトークンを発行する。Repository permissionsは Contents: Read and write、Pull requests: Read and write（Metadata: Readは自動付与）。他の権限は不要。
2. [Environments](https://github.com/ryu-yoshikawa-pro-vision/local-folder-viewer/settings/environments) で `node-security-update` 環境を作成し、Deployment branches and tagsをSelected branches and tags、許可branchを `main` のみに設定する。Required reviewers・Wait timerは設定しない。Environment secretsに `NODE_SECURITY_UPDATE_TOKEN` を登録する。リポジトリ全体のsecretには登録せず、トークンをコード、PR、ログに記載しない。
3. mainにworkflowを反映した後、Actionsの `Update Node.js security releases` を `dry_run: true` で手動実行し、取得結果を確認する。実際に更新PRを作成する場合は `dry_run: false` にする。定期実行はPRを作成する。

更新PRのCI成功後は、別jobで現在のmain、公式リリース情報、同一リポジトリ・所有者・head SHA・変更ファイルと内容・verifyの成功を再確認する。特権jobではPRコードを実行せず、`GITHUB_TOKEN` でsquash mergeする。既存のmain保護と最新base必須は維持する。マージ後はmainのCIを明示的に起動する。baseが古いPRは次回のチェックでGitHubのupdate-branch APIを利用する。競合や不正な変更があれば失敗し、force pushしない。新しいセキュリティ版が出た場合、古いPRは自動マージしない。閉じたPRは自動再作成せず、手動対応が必要なエラーとして通知する。

定期実行では更新の有無にかかわらずPATの本人確認とリポジトリ参照を検査する。未設定・期限切れは失敗として通知する。公開リポジトリの読み取りだけでは書き込み権限の有無を完全には検証できないため、初回の実際のPR作成も確認する。dry_runはPATなしで実行できる。

更新PRの作成途中で中断した場合は、既存ブランチの変更内容を検証してPRを作成し、baseが古ければupdate-branch APIで更新する。新しい更新PRの作成・更新を先に行い、古い更新PRには重複しないコメントを付ける。コメント処理が失敗しても更新PRの処理を取り消さず、エラーとして通知する。自動closeやブランチ削除は行わない。Git Tree APIでも通常ファイルのモードと、その他のファイル・ディレクトリが変化していないことを確認する。

定期実行の復旧jobはPATを受け取らず、同一リポジトリ・workflow・branch・head SHA・イベントのCIを対象とする。CIが失敗・キャンセル等の場合は、同じhead SHAに対して初回を含め最大3回まで実行する（手動実行・再実行も集計する）。更新PRのCIは既存runを再実行する。実行中・待機中は重複起動しない。成功済みなら同じマージ条件で再試行する。マージ直後のmain SHAに対するCIが未登録なら起動する。main CIが失敗した場合は現在のmain SHAを再確認し、既存runの再実行ではなく新しいworkflow runをworkflow_dispatchで起動する。Pagesの同名成果物が過去の実行と重複する問題を避けるためである。mainが進んでいる場合は通常のmain CIを確認する。main CIの復旧と新しい更新PRの復旧は独立して実行し、一方の失敗・待機状態で他方を止めない。途中でmainが変わった場合は古いbaseでの処理を見送り、エラーは両方の処理後に報告する。PRのCIが15分以上登録されない場合や再試行上限に達した場合はエラーにして通知する。権限不足、競合、恒久的なテスト失敗は手動対応する。マージ・dispatchの一時障害は翌日の定期実行でも復旧を試みる。復旧jobと完了イベントのマージjobは同じconcurrency groupを使う。

更新workflowの実行環境はNode.js 26系の最新版とし、依存関係のインストールやキャッシュを使用しない。通常CIと公開テストの固定バージョンは維持する。

GitHubの通知設定でActionsの失敗通知を有効にする。再試行上限、CI未登録、認証エラーはActionsログを確認して解消し、必要に応じて更新PRのCIを手動再実行する。main CIの復旧は既存runの再実行ではなく、mainを指定してRun workflowから新しいrunを起動する。定期workflowは公開リポジトリで60日間活動がない場合に停止することがあるため、Actionsで有効状態と実行結果を確認する（停止自体をこのworkflowでは通知できない）。実際の初回セキュリティPRの自動マージとPages公開は運用時に確認する。

## 7. 更新

mainに反映された変更はCI成功後にPagesへ公開される。`dist/` を手動コミットする必要はない。公開後の復旧は正常なcommitに戻すPRを作成し、CIを経由する。別のリリース管理システムやgh-pagesブランチは設けない。

参考: https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages
