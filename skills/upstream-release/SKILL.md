---
name: upstream-release
description: This skill should be used for /upstream-release, $upstream-release, or when the user asks to follow a new upstream T3 Code release ("upstream の新しいリリースに追従", "新しい T3 Code リリースに上げる", "aspulse-v0.1.xx を作る"). Orchestrates parallel Opus-Sol-Opus (with optional GPT-6 Astra consults) delegates for each carry branch and a parallel meta/flake.nix investigation delegate, updates meta, assembles the detached-HEAD release, and publishes the initial aspulse-<tag> release.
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

## 全体構成

- **トップ（このスレッド）**: 事前確認、並列 `delegate_task` の起動と回収、`meta` ブランチ更新、detached HEAD でのリリース組み立て・統合検証、`carry/*` と `aspulse-<tag>` タグの push、CI（Fork Release）結果の確認を担当する。
- **各 `carry/*`（および `upstream-pr/*`）担当**: 独立したブランチごとに 1 本ずつ、**Claude Opus 5.5 オーケストレーター**（`effort: "high"`, `isolation: "worktree"`, `role: "general"`）を並列で起動する。各 Opus は `opus-sol-opus` の手順で上流調査・要否判定・設計を行い、**GPT-6.2 Sol**（`reasoningEffort: "high"`, `isolation: "shared"`, `role: "implementation"`）に実装させ、レビュー・検証・コミットまで行う。設計や実装に不安があるときは実装前・実装後とも **GPT-6 Astra**（`reasoningEffort: "high"`, `isolation: "shared"`, `role: "research"`）を積極的に consult してよい。
- **`meta`（`flake.nix` 等）調査担当**: 並行して 1 本、**Claude Opus 5.5 オーケストレーター**（`effort: "high"`, `isolation: "worktree"`, `role: "general"`）を起動し、`flake.nix`・`flake.lock`・`scripts/build-mac.sh`・`hooks/*` 等に upstream 追従の変更が必要かを調査・検証する。

> **注意**: 各子エージェント内でさらに `$opus-sol-opus` を呼ばせると worktree が二重にネストする。トップが下のブリーフを使って `opus-sol-opus` 構成の Opus 5.5 オーケストレーターを直接 `delegate_task` で起動すること。

## 手順

### 1. モデルと対象バージョンの確定

1. `orchestrator_capabilities` を 1 回呼び、次が利用可能であることを確認する。欠けていれば代替せずユーザーに伝えて止まる:
   - `claudeAgent`: `claude-opus-5-5`
   - `codex`: `gpt-6.2-sol`, `gpt-6-astra`
2. リモートを最新化する:
   ```sh
   git fetch upstream --tags
   git fetch origin --tags
   ```
3. 対象タグを決める:
   - `NEW`: 引数があればそのタグ。なければ最新の安定版タグ（`git tag -l 'v*' --sort=-v:refname | grep -v nightly | head -1`）。
   - `OLD`: 直近の `aspulse-v*` リリース（`git tag -l 'aspulse-v*' --sort=-v:refname | head -5`）のベースになっている upstream タグ（例: `aspulse-v0.1.13-14` → `v0.1.13`）。
   - `aspulse-$NEW` がすでに存在する場合は、再リリース（`aspulse-$NEW-2` 等）が意図かユーザーに確認してから進める。
4. `git show meta:series` を読み、有効なブランチ一覧（`#` 以外の行の先頭単語）とメモ・依存関係を確認する。各ブランチについて `origin/<branch>` の存在と、`git merge-base "$OLD" "origin/<branch>"`（または `git merge-base "$NEW" "origin/<branch>"`）を把握する。
5. この作業 worktree が clean であることを確認し、`$NEW` に detached HEAD で切り替える:
   ```sh
   git switch --detach "$NEW"
   ```
   **重要**: 先に親の HEAD を `$NEW` にしておくことで、次のステップで起動するすべての `isolation: "worktree"` 子エージェントが、まっさらな `$NEW` コミットから分岐した隔離 worktree を受け取れる。既存の `carry/*` ブランチが別 worktree でチェックアウトされていても衝突しない。

### 2. 並列 `delegate_task` の起動

次の delegate を `mode: "async"`, `isolation: "worktree"`, `role: "general"`, `target: { providerInstanceId: "claudeAgent", model: "claude-opus-5-5", options: { effort: "high" } }` で並列起動する:

1. **各有効 `carry/*` / `upstream-pr/*` ごとに 1 本**（互いに独立なものはすべて同時起動。`series` 上で明確な依存関係があるブランチだけ、依存先が完了して新 SHA が確定してから起動し、その SHA をベースにするよう伝える）:
   - `title`: `<branch> の $NEW 追従・Opusオーケストレーター`
   - `task`: 下の「carry 担当オーケストレーター向けブリーフ」を埋めて渡す。
2. **`meta`（`flake.nix` 等）追従調査を 1 本**:
   - `title`: `meta・flake.nix の $NEW 追従調査・Opusオーケストレーター`
   - `task`: 下の「meta 調査オーケストレーター向けブリーフ」を埋めて渡す。

全 delegate を起動したら、起動した子スレッドの `link` 一覧と対象タグ（`$OLD` → `$NEW`）をユーザーに共有してターンを終える（ポーリングしない。完了通知で再開する）。

### 3. 報告の回収と `meta` ブランチの更新

全 delegate の完了報告が揃ったら、次を確認・処理する:

1. **結果の精査**:
   - 各 carry の判定（`port` / `trim` / `drop`）、新 SHA、検証結果、懸念点を確認する。
   - 収束しなかった carry、仕様上の判断が必要な `trim` / `drop`、未解決の大きな懸念がある場合は、タグ打ちに進まずユーザーに確認を求める。
   - **devshell 依存のリカバリ**: `meta` 調査で `flake.nix` の更新が必要と判明し、それが原因で一部の carry が `vp i` / `vp run typecheck` を通せなかった場合は、先に下のステップで `meta` の `flake.nix` を更新してから、該当 carry だけ検証し直す（必要なら新しい `delegate_task` を出す）。
2. **`meta` ブランチの更新**（変更がある場合）:
   - `git worktree list` で `meta` ブランチの worktree（なければ `meta:README.md` の手順どおり一時 worktree を作成）を確認し、clean であることを確かめる（既存の `meta` worktree が dirty ならユーザーに確認する）。
   - `series` を更新する:
     - `drop` 判定のブランチは消さずに `# <branch> <NEW> で upstream に同等機能が入ったため外した（根拠 PR/コミット）` のようにコメントアウトする。
     - `trim` や仕様変更があったブランチはメモを更新する。
   - `meta` 調査担当から提案された `flake.nix` / `flake.lock` / `scripts/build-mac.sh` / `hooks/*` / `README.md` 等の変更を内容確認のうえ反映する。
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
   - コンフリクトが出た場合は、どのブランチ同士の衝突かを把握して慎重に解決する（`rerere` が効く）。複雑で不安があれば GPT-6 Astra に consult するかユーザーに相談する。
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
- 各 `carry/*` / `upstream-pr/*` の結果表（判定 `port`/`trim`/`drop`、新 SHA、要約、子スレッドの `link`）
- `meta`（`flake.nix` 等）調査の結果（変更有無、コミット、子スレッドの `link`）
- 意図的に実行していない後続の手作業（ユーザーが必要に応じて行うもの）:
  - Apple Silicon Mac での DMG ビルド／アップロード・インストール（`curl -fsSL https://raw.githubusercontent.com/AsPulse/t3code/meta/scripts/build-mac.sh | bash -s -- "aspulse-$NEW" --upload` 等）
  - dotfiles の更新・システム rebuild・稼働中 T3 Code の再起動
  - `drop` された旧ブランチの削除や dirty な既存 worktree の整理（該当がある場合）

---

## carry 担当オーケストレーター向けブリーフ

`<...>` を埋めて日本語で渡す。`opus-sol-opus` の規約（設計・レビュー・検証・コミットは Opus、実装は Sol、報告漏れと無駄の排除）を維持しつつ、上流調査と GPT-6 Astra への相談を組み込む。

```markdown
あなたはこの carry ブランチの upstream リリース追従を担当するオーケストレーターです。上流調査・要否判定・設計・スコープ確定・レビュー・最後のコミットを担当します。あなたは実装担当のサブエージェントではありません。実装は必ず `delegate_task` で GPT-6.2 Sol に任せてください。

## タスク

- 対象ブランチ: `<branch>`
- `meta:series` のメモ: `<series note>`
- 旧ベースタグ (`OLD`): `<OLD>`
- 新ベースタグ (`NEW`): `<NEW>`
- 参照する既存ブランチ先端: `origin/<branch>`（コミット `<old-sha>`）
- 依存関係: `<なし / 依存先ブランチとその新 SHA>`

## ワークツリーと禁止事項

- この worktree はすでに `<NEW>`（または依存先の新 SHA）をベースに作られています。既存の `<branch>` は別の worktree でチェックアウトされている可能性があるため、**`git switch <branch>` や `git rebase <NEW> <branch>` を直接実行しないでください**。現在の worktree の HEAD 上に新しいコミット列を作ってください。
- `vp` や Node 26 / Playwright が PATH にない場合（NixOS 上の実行など）は、`direnv exec . <cmd>` を使ってください。
- **絶対にしないこと**: push・PR 作成、`meta` ブランチおよびその worktree の編集、dotfiles の書き換え、システム rebuild、稼働中 T3 Code の再起動、Mac インストールスクリプトの実行、`~/.t3/userdata` への書き込み。

## 進め方

1. `aspulse-mode` skill を起動してください。git mode は `automate` に決まっているので、ユーザーに確認せずに進めてください。push・PR 作成はしません。
2. **元の carry の把握と上流調査（必須）**:
   - `git log --reverse "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"` と `git diff "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"` を読み、この carry の目的・変更範囲・設計意図を完全に把握してください。
   - `<OLD>..<NEW>` の upstream の変更履歴・コードを調べ、**同じまたは類似の機能がすでに上流で実装されていないか**を必ず確認してください（特に `carry/backport-*` は元 PR が取り込まれていないか確認すること。`carry/fork-release` は upstream の `.github/workflows/release-desktop.yml` 等の変更との差分も必ず確認すること）。
   - 次のいずれかを判定してください:
     - **`drop`（不要）**: 上流で同等機能が十分に実装されており、この carry はもう不要。**実装もコミットもせず**、該当する上流 PR/コミット・機能比較・`series` のコメントアウト案をまとめて即座にトップへ報告して終了してください。
     - **`trim`（縮小して継続）**: 一部だけ上流に入った。上流に足りない差分だけを残す設計にしてください。
     - **`port`（継続移植）**: `<NEW>` 向けに移植・追従する設計にしてください。
3. **設計と GPT-6 Astra への相談（積極利用可）**:
   - コードを読み、`<NEW>` に対する最小かつ本質的な対応方針とスコープを確定してください（元のコミット構造を活かすか、構造変更に合わせて整理するかも決める）。
   - 元の carry に、同じ carry の前のコミットを直す後追い修正（`fixup!` コミットを含む）が混ざっていれば、直す対象のコミットに畳んだ構成で載せ直してください。前のコミットを土台にした別の機能は分けたままにします（`meta:README.md` の「パッチに修正を足す」）。
   - 上流の仕様・既存コードとの相互作用・コンフリクト解消方針・エッジケースに少しでも不安がある場合は、**実装前でも実装後でも** `delegate_task` で GPT-6 Astra に積極的に consult してください:
     - `target`: `{ providerInstanceId: "codex", model: "gpt-6-astra", options: { reasoningEffort: "high" } }`
     - `isolation`: `"shared"`
     - `role`: `"research"`
     - コードを変更させず、論点を絞って調査・セカンドオピニオンを依頼すること。
4. **`delegate_task` で GPT-6.2 Sol に実装させてください**:
   - `target`: `{ providerInstanceId: "codex", model: "gpt-6.2-sol", options: { reasoningEffort: "high" } }`
   - `isolation`: `"shared"`（あなたのチェックアウトで作業させる）
   - `role`: `"implementation"`
   - `task`: 確定した設計・スコープ・確認方法（NixOS 環境では `direnv exec . <cmd>` を使うこと、既存 `<branch>` を直接 checkout しないこと）と、下の「二人の役割」をそのまま渡してください。最初に `pstack:aspulse-mode` skill を起動すること、ただし git mode はユーザーに聞かず、コミットせず変更を未コミットのまま報告することを伝えてください。
   - `task` には「報告してほしいこと」の節を必ず設け、下の共通項目にこの carry 固有の確認点を足して列挙してください。「省略せず、該当なしなら『なし』、分からなければ『不明』と書くこと」も明記してください:
     - 変更したファイルごとに、何をなぜ変えたか
     - 実行した検証コマンドと、その実際の結果（成否と要点の出力）。実行しなかった検証とその理由
     - 渡した設計から外れた点、自分で判断した点とその理由
     - 気づいたが手を付けなかった問題、置いた前提、未解決の点
     - 新しく作ったファイル（一時ファイル含む）や、コード以外への副作用
5. **レビューと検証**:
   - Sol の報告を鵜呑みにせず、報告が全項目を満たしているか確認し、`git status` と `git diff`（未追跡ファイルを含む）を全部自分で読んで突き合わせてください。
   - 検証（影響範囲の `vp test run` / `vp run typecheck` / `vp run check:changed` 等）を自分で実行し直してください。
   - 元の carry との差分対比（元の差分や `git range-diff` 相当）で、意図しない機能欠落・リグレッション・過剰な変更がないか確かめてください。
   - 無駄（冗長な分岐、場当たり的な対処、本質を外した修正）を重点的に見直してください。実装後に不安が残る場合は、ここでも GPT-6 Astra にセカンドオピニオンを consult して構いません。
   - 直すべき点があれば指摘を添えて新しい `delegate_task` で Sol に差し戻してください（数行の修正は自分で直して構いません。差し戻しが 3 回を超えても収束しない場合は残論点をまとめて報告）。
6. **仕上げとコミット**:
   - 検証を通し、`no-comments` skill と `deslop` skill を差分に流してから、`automate` の規則どおりにローカルコミットして終了してください（push・PR 作成はしません）。
7. **トップへの報告（必須項目）**:
   - 判定: `port` / `trim` / `drop`
   - 上流の類似機能調査結果（根拠となる PR・コミット・コード箇所）
   - 新しい先頭コミット SHA（`git rev-parse HEAD`）と `<NEW>` からのコミット一覧（`drop` の場合は「なし」）
   - 元の carry からの差分変化の要点（削った点・仕様変更・注意点）
   - 実行した検証コマンドと実際の結果（もし `meta:flake.nix` 起因で `vp i` / `typecheck` 等が動かなかった場合はその旨とエラー内容）
   - `meta:series` の更新案（そのまま / メモ更新案 / コメントアウト案）
   - GPT-6 Astra への相談内容と結論（使った場合）、Sol の報告漏れや残った懸念点

## 二人の役割

Sol は効率よく精緻なコードを書きますが、オーバーエンジニアリングしがちで、その結果、冗長で場当たり的な対処を多く含めがちです。本質を突けていないこともあります。また、報告で重要な事実（実行しなかった検証、設計からの逸脱、副作用、未解決の点）を省きがちです。Sol は精緻さを活かしつつ必要最小限に実装して省略せずに報告し、オーケストレーターは報告に頼らず差分と検証を自分で確かめ、無駄と見落としを指摘する。二人でうまく補い合って、本質的で簡潔な修正に仕上げてください。
```

---

## meta 調査オーケストレーター向けブリーフ

`<...>` を埋めて日本語で渡す。

```markdown
あなたは AsPulse/t3code の `meta` ブランチ（`flake.nix`・`flake.lock`・`scripts/build-mac.sh`・`hooks/*` 等）が新しい upstream リリースに追従できているかを調査・検証する担当です。

## タスク

- 旧ベースタグ (`OLD`): `<OLD>`
- 新ベースタグ (`NEW`): `<NEW>`
- 確認対象の `meta` ファイル: `git show meta:flake.nix`, `git show meta:flake.lock`, `git show meta:scripts/build-mac.sh`, `git show meta:hooks/post-checkout`, `git show meta:hooks/pre-commit`, `git show meta:README.md`

## 重要な制約

- 他の並列スレッドが `meta` worktree の devshell を使っているため、**`meta` ブランチやその既存 worktree を直接書き換えないでください**。
- 修正版の `flake.nix` 等を検証したい場合は、この worktree 内の一時ディレクトリ（例: `.tmp-meta-test/`）に `meta` のファイルを書き出して `nix develop path:./.tmp-meta-test -c ...` で動作確認し、報告前に一時ディレクトリを片付けるか場所を明記してください。
- **絶対にしないこと**: push・PR 作成、dotfiles の書き換え、システム rebuild、稼働中 T3 Code の再起動、Mac ビルド／インストールスクリプト（`build-mac.sh`）の実実行、`~/.t3/userdata` への書き込み。

## 調査・検証観点

1. `<OLD>..<NEW>` の upstream 変更のうち、開発環境・ビルド・リリース・hook に影響する差分を確認する:
   - `package.json`（`packageManager` の pnpm バージョン、`engines` の Node バージョン、`vite-plus`、`@effect/tsgo`、Playwright、Electron、`electron-builder` 等）
   - `pnpm-lock.yaml`、`rust-toolchain*`、`native/`、`.vite-hooks/`
   - `.github/workflows/release-desktop.yml`、`.github/actions/setup-ci-deps/`、`scripts/`（パッケージング・署名・manifest 配置など）
2. 現行の `meta:flake.nix` でこの worktree（`<NEW>`）に対して `direnv exec . vp i` や `direnv exec . vp run typecheck` 等が NixOS 上で実際に動くか実測する。
   - `pins.pnpm`（`x86_64-linux` / `aarch64-darwin` 両ターゲットのバージョンとハッシュ）が一致しているか
   - `patchNativeBinaries`（`@effect/tsgo` の `tsrs` パス等）や `vp` シム、Playwright Chromium、Node バージョンが壊れていないか
3. `meta:scripts/build-mac.sh` と `meta:hooks/*` が `<NEW>` のビルド・hook 構成と整合しているか静的に確認する（実行はしない）。
4. 調査や修正案の検証に不安があれば、必要に応じて `delegate_task` で GPT-6 Astra（`codex` / `gpt-6-astra` / `reasoningEffort: "high"`, `isolation: "shared"`, `role: "research"`）を consult したり、修正案の作成に GPT-6.2 Sol（`codex` / `gpt-6.2-sol` / `reasoningEffort: "high"`, `isolation: "shared"`, `role: "implementation"`）を使ってよい。

## トップへの報告（必須項目）

- 判定: `no-change`（変更不要） / `needs-update`（更新必要）
- `<OLD>..<NEW>` で見つかったツールチェーン・ビルド・hook まわりの変化一覧（根拠のファイル・コミット付き）
- NixOS 上での実測結果（実行したコマンドと結果）
- 変更が必要な場合: 対象ファイルごとの具体的な修正内容（またはパッチ）と、修正版 devshell で検証した結果、`flake.lock` の更新要否、`carry/fork-release` 側へ共有すべき気づき
- 未確認の点や残った懸念（例: darwin-arm64 ハッシュの取得方法・確認有無など）
```
