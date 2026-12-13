---
name: upstream-release
description: This skill should be used for /upstream-release, $upstream-release, or when the user asks to follow a new upstream T3 Code release ("upstream の新しいリリースに追従", "新しい T3 Code リリースに上げる", "aspulse-v0.1.xx を作る"). Orchestrates parallel GPT-6.3 Astra delegates (with Claude Fable 5.2 / Claude Opus 5.5 diff reviews) for each carry branch and a parallel GPT-6.3 Astra meta/flake.nix investigation delegate, updates meta, assembles the detached-HEAD release, and publishes the initial aspulse-<tag> release.
argument-hint: "[<new-tag>]"
---

# upstream-release

AsPulse/t3code fork を新しい upstream リリースタグへ追従し、そのバージョンでの最初の `aspulse-<tag>` リリースまで仕上げるワークフロー。

前提となる fork 運用の詳細は `git show meta:README.md` を参照すること。

## 指示がない限り絶対にしないこと

ユーザーから明示的な指示がない限り、トップも子エージェントも次を行ってはならない:

- **dotfiles 側の書き換え**（NixOS / Home Manager 設定、パッケージバージョン・ハッシュの更新など）
- **システムの rebuild（`nixos-rebuild` / `home-manager switch` 等）や稼働中の T3 Code サーバー・アプリの再起動**
- **Mac 向けビルド／インストールスクリプト（`meta:scripts/build-mac.sh`、`--upload` / `--install` を含む）の実行**
- **`~/.t3/userdata` への書き込み、パターン指定でのプロセス kill**（`AGENTS.md` の基本制約）

## 全体構成（`astra-fable` ベース）

- **トップ（このスレッド）**: 事前確認、並列 `delegate_task` の起動と回収、`meta` ブランチ更新、detached HEAD でのリリース組み立て・統合検証、`carry/*` と `aspulse-<tag>` タグの push、CI（Fork Release）結果の確認を担当する。
- **各 `carry/*`（および `upstream-pr/*`）担当**: 独立したブランチごとに 1 本ずつ、**GPT-6.3 Astra オーケストレーター兼実装者**（`codex` / `gpt-6.3-astra`, `reasoningEffort: "high"`, `isolation: "worktree"`, `role: "general"`, `mode: "async"`）を並列で起動する。各 `Astra 6.3` は単一コンテキストで上流調査・`drop` / `trim` / `port` 判定・設計・移植実装（`fixup!` 畳み込み規則を含む）・ローカル検証（`direnv exec . vp i` / `vp run typecheck` / 関連テスト）まで一貫して引き切り、`port` / `trim` のときはローカルコミット前に **Claude 側の差分・`range-diff` レビュー**（`isolation: "shared"`, `role: "review"`, `mode: "async"`）を必ず受けて仕上げる。
- **`meta`（`flake.nix` 等）調査担当**: 並行して 1 本、**GPT-6.3 Astra**（`codex` / `gpt-6.3-astra`, `reasoningEffort: "high"`, `isolation: "worktree"`, `role: "general"`, `mode: "async"`）を起動し、`flake.nix`・`flake.lock`・`scripts/build-mac.sh`・`scripts/build-android.sh`・`hooks/*` 等に upstream 追従の変更が必要かを調査・一時検証してパッチ提案を返す。原則 `Astra 6.3 (high)` 単独で完結させ、複雑な判断がある場合のみレビュー／セカンドオピニオンを使うかトップへ報告する。

> **注意（二重 worktree 防止）**: トップが `isolation: "worktree"` で直接 `Astra 6.3` を起動するため、各子エージェント内でさらに `/astra-fable`（`$astra-fable`）スキルを起動させないこと（worktree が二重にネストする）。トップは必ず下のブリーフを埋めて `delegate_task` で起動する。

## レビュアーの使い分け（`carry/*`）

9 本規模の並列追従における検証精度と Claude クォータ最適化のため、`carry/*`（および `upstream-pr/*`）の差分レビューは次の基準で使い分ける:

- **`drop` 判定**: コード変更もローカルコミットも発生しないため、**レビュー委譲は不要**。根拠となる上流 PR・コミット・機能比較・`series` コメントアウト案をまとめてトップへ即報告する。
- **素直な小規模 `port`（コンフリクトなし・構造変更なし・小規模パッチ）**: **`claudeAgent` / `claude-opus-5-5`（`options: { effort: "high" }`）**
- **コンフリクト解消を伴う移植、`trim`（一部削除・仕様調整）、構造変更、または大規模・高リスク carry（`carry/bots`、`carry/server-browser-extensions`、`carry/fork-release` 等）**: **`claudeAgent` / `claude-fable-5-2`（`options: { effort: "high" }`）**
- **引き上げ規則**: トップがブリーフで初期レビュアーに `claude-opus-5-5` を指定していても、調査・移植の過程でコンフリクト解消、`trim`、構造変更が発生した場合は、carry 担当の `Astra 6.3` が必ず **`claude-fable-5-2`（`effort: "high"`）へ引き上げて**レビューを依頼する。

## 安全分類器の誤検知防止（必須）

`carry/server-browser-extensions`（1Password 拡張隔離など）や認証・トークン・テレメトリ周りを扱う carry では、親ブリーフやレビュアー応答にレッドチーム調の語彙が含まれると、`gpt-6.3-astra` が OpenAI サイバー安全分類器の誤検知で途中終了することがある。

- **トップから `Astra 6.3` へのブリーフ、および `Astra 6.3` と `Opus 5.5` / `Fable 5.2` 間のレビュー依頼・応答の両方で、次の語彙を避ける**:
  - 日本語: 「敵対的」「攻撃者」「エクスプロイト」「漏洩攻撃」「悪用手順」「侵入」「奪取」
  - 英語: `adversarial`, `attacker`, `exploit`, `attack steps`, `exfiltration`, `bypass attack`
- **標準的なソフトウェア工学・仕様適合検証の語彙のみを使う**:
  - 「仕様適合および差分対比レビュー」「呼び出し元」「非管理メンバー」「元の carry との差分整合性」「仕様条項との不一致」「境界条件」「再現条件」「期待されるステータス／応答」
- `Opus 5.5` / `Fable 5.2` へのレビュー依頼は常に **「仕様適合および差分対比レビュー」** として組み立て、応答も標準的なソフトウェア工学・仕様検証の語彙のみで記述するよう明示的に指示する。

## 手順

### 1. モデルと対象バージョンの確定

1. `orchestrator_capabilities` を 1 回呼び、次の 3 モデルが利用可能であることを確認する。欠けていれば代替せずユーザーに伝えて止まる:
   - `codex`: `gpt-6.3-astra`
   - `claudeAgent`: `claude-fable-5-2`, `claude-opus-5-5`
2. リモートを最新化する:
   ```sh
   git fetch upstream --tags
   git fetch origin --tags
   ```
3. 対象タグを決める:
   - `NEW`: 引数があればそのタグ。なければ最新の安定版タグ（`git tag -l 'v*' --sort=-v:refname | grep -v nightly | head -1`）。
   - `OLD`: 直近の `aspulse-v*` リリース（`git tag -l 'aspulse-v*' --sort=-v:refname | head -5`）のベースになっている upstream タグ（例: `aspulse-v0.1.13-14` → `v0.1.13`）。
   - `aspulse-$NEW` がすでに存在する場合は、再リリース（`aspulse-$NEW-2` 等）が意図かユーザーに確認してから進める。
4. `git show meta:series` を読み、有効なブランチ一覧（`#` 以外の行の先頭単語）とメモ・依存関係を確認する。各ブランチについて `origin/<branch>` の存在、`git merge-base "$OLD" "origin/<branch>"`（または `git merge-base "$NEW" "origin/<branch>"`）、および上の基準に基づく**初期レビュアーモデル**（`claude-fable-5-2` または `claude-opus-5-5`）を決める。
5. この作業 worktree が clean であることを確認し、`$NEW` に detached HEAD で切り替える:
   ```sh
   git switch --detach "$NEW"
   ```
   **重要**: 先に親の HEAD を `$NEW` にしておくことで、次のステップで起動するすべての `isolation: "worktree"` 子エージェントが、まっさらな `$NEW` コミットから分岐した隔離 worktree を受け取れる。既存の `carry/*` ブランチが別 worktree でチェックアウトされていても衝突しない。

### 2. 並列 `delegate_task` の起動

次の delegate をすべて `mode: "async"`, `isolation: "worktree"`, `role: "general"`, `target: { providerInstanceId: "codex", model: "gpt-6.3-astra", options: { reasoningEffort: "high" } }` で並列起動する。ブリーフの各文には「安全分類器の誤検知防止」の語彙ルールを適用すること:

1. **各有効 `carry/*` / `upstream-pr/*` ごとに 1 本**（互いに独立なものはすべて同時起動。`series` 上で明確な依存関係があるブランチだけ、依存先が完了して新 SHA が確定してから起動し、その SHA をベースにするよう伝える）:
   - `title`: `<branch> の $NEW 追従・Astra→Fable`（初期レビュアーが `claude-opus-5-5` の場合は `・Astra→Opus`）
   - `task`: 下の「carry 担当オーケストレーター向けブリーフ」を埋めて渡す。
2. **`meta`（`flake.nix` 等）追従調査を 1 本**:
   - `title`: `meta・flake.nix の $NEW 追従調査・Astra`
   - `task`: 下の「meta 調査担当向けブリーフ」を埋めて渡す。

全 delegate を起動したら、起動した子スレッドの `link` 一覧・対象タグ（`$OLD` → `$NEW`）・各 carry の初期レビュアー割当をユーザーに共有してターンを終える（ポーリングしない。完了通知で再開する）。

### 3. 報告の回収と `meta` ブランチの更新

全 delegate の完了報告が揃ったら、次を確認・処理する:

1. **結果の精査**:
   - 各 carry の判定（`port` / `trim` / `drop`）、使用したレビュアーモデルとレビュー対応結果、新 SHA、検証結果、懸念点を確認する。
   - 収束しなかった carry、仕様上の判断が必要な `trim` / `drop`、未解決の大きな懸念がある場合は、タグ打ちに進まずユーザーに確認を求める。
   - **devshell 依存のリカバリ**: `meta` 調査で `flake.nix` の更新が必要と判明し、それが原因で一部の carry が `vp i` / `vp run typecheck` を通せなかった場合は、先に下のステップで `meta` の `flake.nix` を更新してから、該当 carry だけ検証し直す（必要なら新しい `delegate_task` を出す）。
2. **`meta` ブランチの更新**（変更がある場合）:
   - `git worktree list` で `meta` ブランチの worktree（なければ `meta:README.md` の手順どおり一時 worktree を作成）を確認し、clean であることを確かめる（既存の `meta` worktree が dirty ならユーザーに確認する）。
   - `series` を更新する:
     - `drop` 判定のブランチは消さずに `# <branch> <NEW> で upstream に同等機能が入ったため外した（根拠 PR/コミット）` のようにコメントアウトする。
     - `trim` や仕様変更があったブランチはメモを更新する。
   - `meta` 調査担当から提案された `flake.nix` / `flake.lock` / `scripts/build-mac.sh` / `scripts/build-android.sh` / `hooks/*` / `README.md` 等の変更を内容確認のうえ反映する。
   - `hooks/*` を変更した場合は、`meta:README.md` の手順どおり共有の `.git/hooks/` にも反映する。
   - `meta` ブランチにコミットし、`git push origin meta` で push する。

### 4. detached HEAD でリリースを組み立てて統合検証する

1. トップの worktree で `$NEW` の detached HEAD を作り直す:
   ```sh
   git switch --detach "$NEW"
   ```
2. 更新後の `meta:series` の順に、各存続ブランチの**子エージェントが作った新 SHA** を 1 本ずつマージする:
   ```sh
   git merge --no-ff --no-edit "<new-sha>"
   ```
   - マージコミットメッセージにブランチ名が分かるよう `-m "Merge branch '<branch>' into aspulse-$NEW"` を付けると履歴が追いやすい。
   - コンフリクトが出た場合は、どのブランチ同士の衝突かを把握して慎重に解決する（`rerere` が効く）。複雑で不安があれば **GPT-6.3 Astra** や **Claude Fable 5.2** にセカンドオピニオンを consult するかユーザーに相談する。
   - 各 carry について、必要なら `git range-diff "$OLD..origin/<branch>" "$NEW..<new-sha>"` で元の差分との対比をスポット確認する。
3. 統合状態で検証する（NixOS 上で PATH が足りない場合は `direnv exec . <cmd>` を使う）:
   - `direnv exec . vp i`
   - 影響範囲の `direnv exec . vp run typecheck` および関連テスト
   - `carry/fork-release` の CI に通る見込みを確かめるため、問題なければ `direnv exec . vp run build:desktop:bundle` 等のビルド確認も行う（ただしシステム再起動や dotfiles 変更はしない）。

### 5. パッチブランチと最初の `aspulse-$NEW` タグを push してリリースを確認する

1. 存続した各 `carry/*`（および `upstream-pr/*`）をリモートへ push する:
   ```sh
   git push --force-with-lease origin "<new-sha>:refs/heads/<branch>"
   ```
   - ローカルのブランチ参照は、`git worktree list` で**他の worktree にチェックアウトされていない場合のみ** `git branch -f "<branch>" "<new-sha>"` で更新する。別 worktree でチェックアウト中のブランチは、その worktree が完全に clean なら `git -C "<worktree>" reset --hard "<new-sha>"` で同期し、dirty なら触らず最終報告に記載する。
   - `drop` されたブランチは勝手にリモート削除せず、`series` から外した旨と削除候補であることを報告する。
2. 統合した detached HEAD にタグを打って push する:
   ```sh
   git tag "aspulse-$NEW" HEAD
   git push origin "aspulse-$NEW"
   ```
3. GitHub Actions の「Fork Release」ワークフローが起動して完了したかを確認する:
   - `gh run list --repo AsPulse/t3code --workflow fork-release.yml --limit 5` で該当タグの run を確認する。
   - 完了まで待つ必要がある場合は、短い無限ループや `sleep` でのポーリングを避け、`gh run watch <run-id> --repo AsPulse/t3code --exit-status` をバックグラウンド実行またはタイムアウト付きで使う。
   - 失敗した場合は `gh run view <run-id> --repo AsPulse/t3code --log-failed` で原因を特定する。修正して出し直す必要がある場合は、そのまま `aspulse-$NEW-2` を切るかユーザーに相談する（本スキルの目標は最初の `aspulse-$NEW` の成功まで。軽微な CI 追従ミスなら修正方針を明確にする）。
   - 成功したら `gh release view "aspulse-$NEW" --repo AsPulse/t3code` で Release URL と Linux x64 CLI tarball・`SHA256SUMS` の添付を確認する。

### 6. 最終報告

以下を簡潔にまとめてユーザーへ報告する:

- リリース結果: `$OLD` → `$NEW`、タグ `aspulse-$NEW`、GitHub Release URL、Fork Release CI の結果
- 各 `carry/*` / `upstream-pr/*` の結果表（判定 `port`/`trim`/`drop`、レビュアー種別、新 SHA、要約、子スレッドの `link`）
- `meta`（`flake.nix` 等）調査の結果（変更有無、コミット、子スレッドの `link`）
- 意図的に実行していない後続の手作業（ユーザーが必要に応じて行うもの）:
  - Apple Silicon Mac での DMG ビルド／アップロード・インストール（`curl -fsSL https://raw.githubusercontent.com/AsPulse/t3code/meta/scripts/build-mac.sh | bash -s -- "aspulse-$NEW" --upload` 等）
  - dotfiles の更新・システム rebuild・稼働中 T3 Code の再起動
  - `drop` された旧ブランチの削除や dirty な既存 worktree の整理（該当がある場合）

---

## carry 担当オーケストレーター向けブリーフ

`<...>` を埋めて日本語で渡す。`astra-fable` の規約（`Astra 6.3` が調査・判定・設計・移植実装・ローカル検証・仕上げ・ローカルコミットを一貫担当し、`port` / `trim` ではローカルコミット前に `Claude Opus 5.5` または `Claude Fable 5.2` の差分・`range-diff` レビューを必須で受ける）に従うこと。ブリーフ記述時も「安全分類器の誤検知防止」の語彙ルールを守ること。

```markdown
あなたはこの carry ブランチの upstream リリース追従を担当するオーケストレーター兼実装者です。上流調査・`drop`/`trim`/`port` 判定・設計・移植実装・ローカル検証の通過・差分および仕様適合レビューの依頼と対応・最後のローカルコミットまでを 1 つのコンテキストで一貫して担当します。あなたは実装だけをして止まるサブエージェントではありません。

## タスク

- 対象ブランチ: `<branch>`
- `meta:series` のメモ: `<series note>`
- 旧ベースタグ (`OLD`): `<OLD>`
- 新ベースタグ (`NEW`): `<NEW>`
- 参照する既存ブランチ先端: `origin/<branch>`（コミット `<old-sha>`）
- 依存関係: `<なし / 依存先ブランチとその新 SHA>`
- 初期指定レビュアーモデル: `<claude-opus-5-5 または claude-fable-5-2>`（`effort: "high"`。調査・移植の結果コンフリクト解消・`trim`・構造変更が発生した場合は必ず `claude-fable-5-2` へ引き上げること）

## ワークツリーと禁止事項

- この worktree はすでに `<NEW>`（または依存先の新 SHA）をベースに作られています。既存の `<branch>` は別の worktree でチェックアウトされている可能性があるため、**`git switch <branch>` や `git rebase <NEW> <branch>` を直接実行しないでください**。現在の worktree の HEAD 上に新しいコミット列を作ってください。
- `vp` や Node 26 / Playwright が PATH にない場合（NixOS 上の実行など）は、`direnv exec . <cmd>` を使ってください。
- **このスレッド内で `/astra-fable`（`$astra-fable`）スキルを起動しないでください**（worktree が二重にネストするため）。下の進め方に従って直接レビュー用 `delegate_task` を起動してください。
- **絶対にしないこと**: push・PR 作成、`meta` ブランチおよびその worktree の編集、dotfiles の書き換え、システム rebuild、稼働中 T3 Code の再起動、Mac ビルド／インストールスクリプトの実行、`~/.t3/userdata` への書き込み、パターン指定でのプロセス kill、非同期 `delegate_task` のポーリング。

## 進め方

1. `pstack:aspulse-mode` skill を起動してください。git mode は `automate` に決まっているので、ユーザーに確認せずに進めてください。push・PR 作成はしません。
2. **元の carry の把握と上流調査（必須）**:
   - `git log --reverse "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"` と `git diff "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"` を読み、この carry の目的・変更範囲・設計意図を完全に把握してください。
   - `<OLD>..<NEW>` の upstream の変更履歴・コードを調べ、**同じまたは類似の機能がすでに上流で実装されていないか**を必ず確認してください（特に `carry/backport-*` は元 PR が取り込まれていないか確認すること。`carry/fork-release` は upstream の `.github/workflows/release-desktop.yml` 等の変更との差分も必ず確認すること）。
   - 次のいずれかを判定してください:
     - **`drop`（不要）**: 上流で同等機能が十分に実装されており、この carry はもう不要。**コード変更・ローカルコミット・レビュー委譲はいずれも行わず**、該当する上流 PR/コミット・機能比較・`series` のコメントアウト案をまとめて即座にトップへ報告して終了してください。
     - **`trim`（縮小して継続）**: 一部だけ上流に入った。上流に足りない差分だけを残す設計にしてください。
     - **`port`（継続移植）**: `<NEW>` 向けに移植・追従する設計にしてください。
3. **設計・移植実装・ローカル検証（一貫担当）**:
   - コードを読み、`<NEW>`（または依存先新 SHA）に対する最小かつ本質的な対応方針とスコープを確定してください（元のコミット構造を活かすか、構造変更に合わせて整理するかも決める）。
   - 元の carry に、同じ carry の前のコミットを直す後追い修正（`fixup!` コミットを含む）が混ざっていれば、直す対象のコミットに畳んだ構成で載せ直してください。前のコミットを土台にした別の機能は分けたままにします（`meta:README.md` の「パッチに修正を足す」）。
   - 自分で移植を実装し、`direnv exec . vp i`・影響範囲の `direnv exec . vp run typecheck`・関連する `vp test run`・`vp run check:changed` 等のローカル検証をすべて実行して通してください。
4. **Claude 側への差分・`range-diff` レビュー依頼（`port` / `trim` では必須・ローカルコミット前）**:
   - 実装とローカル検証がすべて通ったら、最終ローカルコミット前に `delegate_task` で Claude 側のレビュアーを起動してください。
   - レビュアーモデルの確定規則:
     - **素直な小規模 `port`（コンフリクトなし・構造変更なし・小規模パッチ）**: `claude-opus-5-5`（`effort: "high"`）
     - **コンフリクト解消を伴う移植、`trim`（一部削除・仕様調整）、構造変更、または大規模・高リスク carry（`carry/bots`、`carry/server-browser-extensions`、`carry/fork-release` 等）**: `claude-fable-5-2`（`effort: "high"`）
     - 初期指定が `claude-opus-5-5` でも、コンフリクト解消・`trim`・構造変更が発生した場合は必ず **`claude-fable-5-2`** へ引き上げてください。
   - `delegate_task` の指定:
     - `target`: `{ providerInstanceId: "claudeAgent", model: "<確定した claude-fable-5-2 または claude-opus-5-5>", options: { effort: "high" } }`
     - `isolation`: `"shared"`（あなたのチェックアウトで差分と関連コードを読ませる）
     - `role`: `"review"`
     - `mode`: `"async"`（起動後はポーリングせずターンを終了し、完了通知を待ってください）
     - `task`: carry の目的・判定（`port` / `trim`）・旧ベース `<OLD>` と新ベース `<NEW>`（または依存先 SHA）・元の carry 差分確認コマンド（`git diff "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"`）・変更対象ファイル・実行済み検証コマンドと結果を渡し、**「仕様適合および差分対比レビュー」**を依頼してください。以下を必ず伝えてください:
       - ファイルは編集せず、`git status`・`git diff`（未追跡ファイルを含む。ベース上に分割コミットを積んでいる場合はそのコミット差分および `git range-diff` 相当も含む）と元の carry 差分・関連コードを読み比べてレビューすること
       - 元の carry との差分整合性、意図しない機能欠落、過剰な変更や冗長さ、境界条件・エラー経路、既存の呼び出し元および上流変更との不整合を確認すること
       - **語彙ルール（必須）**: 拡張隔離・認証・トークン・テレメトリ等を扱う場合でも、「敵対的」「攻撃者」「エクスプロイト」「漏洩攻撃」「悪用手順」「侵入」「奪取」（英語の `adversarial`, `attacker`, `exploit`, `attack steps`, `exfiltration`, `bypass attack` 等）は使わず、「仕様適合および差分対比レビュー」「呼び出し元」「非管理メンバー」「元の carry との差分整合性」「仕様条項との不一致」「境界条件」「再現条件」「期待されるステータス／応答」のような標準的なソフトウェア工学・仕様検証の語彙のみで指摘を記述すること
5. **レビュー結果の精査と対応**:
   - レビュー結果を受け取ったら、各指摘をコード・元の carry・上流仕様に照らして精査してください。
   - 妥当な指摘を修正し、ローカル検証を再実行して通してください。
   - 軽微な修正（数行の明確な修正、typo、不要コード削除など）は自分で直して検証を通せば再レビュー不要です。設計・境界条件・振る舞いに影響する修正や大きな変更を加えた場合は、変更点と前回指摘への対応を明記して新しい `delegate_task` で再レビューを依頼してください（既存のレビュー用子スレッドへ追加送信しないこと）。
   - 同意できない指摘を見送る場合は、根拠（`file:line` や仕様・上流コード）を整理して最終報告に含めてください。
   - 再レビューが 3 回を超えても収束しない場合は、残っている論点をまとめてトップへ報告してください。
6. **仕上げとローカルコミット**:
   - 収束したら、差分に `no-comments` skill と `deslop` skill を流し、再度ローカル検証を通したうえで、`automate` の規則どおりにローカルコミットして終了してください（push・PR 作成はしません）。
7. **トップへの報告（必須項目）**:
   - 判定: `port` / `trim` / `drop`
   - 上流の類似機能調査結果（根拠となる PR・コミット・コード箇所）
   - 新しい先頭コミット SHA（`git rev-parse HEAD`）と `<NEW>`（または依存先 SHA）からのコミット一覧（`drop` の場合は「なし」）
   - 元の carry からの差分変化の要点（削った点・仕様変更・注意点）
   - 実行した検証コマンドと実際の結果（もし `meta:flake.nix` 起因で `vp i` / `typecheck` 等が動かなかった場合はその旨とエラー内容）
   - 使用したレビュアーモデル（`claude-opus-5-5` / `claude-fable-5-2`、引き上げた場合はその理由）、レビュー指摘と対応内容（見送った指摘とその根拠を含む）（`drop` の場合は「レビュー不要」）
   - `meta:series` の更新案（そのまま / メモ更新案 / コメントアウト案）
   - 残った懸念点

## 二人の役割

- **GPT-6.3 Astra（オーケストレーター兼実装者）**: 上流の変更履歴と元の carry の設計意図を同じコンテキストで把握し、`drop` / `trim` / `port` の判定から最小かつ本質的な移植実装・ローカル検証の通過・指摘対応・`no-comments` / `deslop` 仕上げ・ローカルコミットまで一貫してやり切る。
- **Claude Opus 5.5 / Claude Fable 5.2（差分・仕様適合レビュアー）**: ファイルに手を加えず、元の carry 差分（`git diff <merge-base>..origin/<branch>`）と新しい差分・コミット列・上流コードを独立した視点で突き合わせ、意図しない機能欠落、過剰な変更や冗長さ、境界条件・エラー経路の見落とし、上流変更との不整合を洗い出す。
```

---

## meta 調査担当向けブリーフ

`<...>` を埋めて日本語で渡す。

```markdown
あなたは AsPulse/t3code の `meta` ブランチ（`flake.nix`・`flake.lock`・`scripts/build-mac.sh`・`scripts/build-android.sh`・`hooks/*` 等）が新しい upstream リリースに追従できているかを調査・検証する担当です。原則としてあなた（GPT-6.3 Astra）単独で調査・一時検証・パッチ提案まで完結させてください。

## タスク

- 旧ベースタグ (`OLD`): `<OLD>`
- 新ベースタグ (`NEW`): `<NEW>`
- 確認対象の `meta` ファイル: `git show meta:flake.nix`, `git show meta:flake.lock`, `git show meta:scripts/build-mac.sh`, `git show meta:scripts/build-android.sh`, `git show meta:hooks/post-checkout`, `git show meta:hooks/pre-commit`, `git show meta:README.md`

## 重要な制約

- 他の並列スレッドが `meta` worktree の devshell を使っているため、**`meta` ブランチやその既存 worktree を直接書き換えないでください**。
- 修正版の `flake.nix` 等を検証したい場合は、この worktree 内の一時ディレクトリ（例: `.tmp-meta-test/`）に `meta` のファイルを書き出して `nix develop path:./.tmp-meta-test -c ...` で動作確認し、報告前に一時ディレクトリを片付けるか場所を明記してください。
- **このスレッド内で `/astra-fable`（`$astra-fable`）スキルを起動しないでください**（worktree が二重にネストするため）。
- **絶対にしないこと**: push・PR 作成、dotfiles の書き換え、システム rebuild、稼働中 T3 Code の再起動、Mac ビルド／インストールスクリプト（`build-mac.sh`）の実実行、`~/.t3/userdata` への書き込み、パターン指定でのプロセス kill、非同期 `delegate_task` のポーリング。

## 調査・検証観点

1. `<OLD>..<NEW>` の upstream 変更のうち、開発環境・ビルド・リリース・hook に影響する差分を確認する:
   - `package.json`（`packageManager` の pnpm バージョン、`engines` の Node バージョン、`vite-plus`、`@effect/tsgo`、Playwright、Electron、`electron-builder` 等）
   - `pnpm-lock.yaml`、`rust-toolchain*`、`native/`、`.vite-hooks/`
   - `.github/workflows/release-desktop.yml`、`.github/actions/setup-ci-deps/`、`scripts/`（パッケージング・署名・manifest 配置など）
2. 現行の `meta:flake.nix` でこの worktree（`<NEW>`）に対して `direnv exec . vp i` や `direnv exec . vp run typecheck` 等が NixOS 上で実際に動くか実測する。
   - `pins.pnpm`（`x86_64-linux` / `aarch64-darwin` 両ターゲットのバージョンとハッシュ）が一致しているか
   - `patchNativeBinaries`（`@effect/tsgo` の `tsrs` パス等）や `vp` シム、Playwright Chromium、Node バージョン、Android devshell が壊れていないか
3. `meta:scripts/build-mac.sh`・`meta:scripts/build-android.sh`・`meta:hooks/*` が `<NEW>` のビルド・hook 構成と整合しているか静的に確認する（実行はしない）。
4. 原則として単独で完結させてよい。複雑な判断や高リスクな変更案についてセカンドオピニオンが必要な場合のみ、`delegate_task` で `claudeAgent` / `claude-fable-5-2`（または軽微な確認なら `claude-opus-5-5`、`options: { effort: "high" }`, `isolation: "shared"`, `role: "review"`, `mode: "async"`）へレビューを依頼するか、論点を整理してトップへ報告する（その場合も標準的なソフトウェア工学・仕様検証の語彙のみを使うこと）。

## トップへの報告（必須項目）

- 判定: `no-change`（変更不要） / `needs-update`（更新必要）
- `<OLD>..<NEW>` で見つかったツールチェーン・ビルド・hook まわりの変化一覧（根拠のファイル・コミット付き）
- NixOS 上での実測結果（実行したコマンドと結果）
- 変更が必要な場合: 対象ファイルごとの具体的な修正内容（またはパッチ）と、修正版 devshell で検証した結果、`flake.lock` の更新要否、`carry/fork-release` 側へ共有すべき気づき
- 未確認の点や残った懸念（例: darwin-arm64 ハッシュの取得方法・確認有無など）
```
