---
name: upstream-release
description: This skill should be used for /upstream-release, $upstream-release, or when the user asks to follow a new upstream T3 Code release ("upstream の新しいリリースに追従", "新しい T3 Code リリースに上げる", "aspulse-v0.1.xx を作る"). Audits and updates meta/devshell first, then orchestrates bounded-parallel composite-based delegates for each carry branch, updates meta:series, assembles the detached-HEAD release, and publishes the initial aspulse-<tag> release.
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

各タスクのモデル選定・パイプライン設計・進行規約は、環境にインストールされている **`composite` スキル**を参照して従う（本スキル内に重複記載しない）。

- **トップ（このスレッド）**: 事前確認、対象タグ確定、`meta:series` の精査、フェーズ 1 の `meta` 先行調査・更新、フェーズ 2 の `carry/*`（および `upstream-pr/*`）上限付き並列起動と回収、`meta:series` 更新、detached HEAD でのリリース組み立て・統合検証、`carry/*` と `aspulse-<tag>` タグの push、CI（Fork Release）結果の確認を担当する。
- **フェーズ 1（先行）: `meta`（`flake.nix` 等）調査・更新**: まず 1 本だけ隔離 worktree（`isolation: "worktree"`, `role: "general"`, `mode: "async"`）で起動し、`flake.nix`・`flake.lock`・`scripts/build-mac.sh`・`scripts/build-android.sh`・`hooks/*` 等に upstream 追従の変更が必要かを調査・一時検証させる。更新が必要ならトップが先に `meta` ブランチへ反映し、全 `carry/*` が新しい devshell で検証できる状態にしてからフェーズ 2 へ進む。
- **フェーズ 2（上限付き並列）: 各 `carry/*`（および `upstream-pr/*`）担当**: 独立したブランチごとに、`composite` スキルで各ブランチの規模・性質に応じたパイプラインを組み、隔離 worktree で並列実行する。
  - **同時実行上限**: 既定 **5 本**（開始前や途中でユーザーから上限変更の指示があれば従う）。1 本完了するたびに待機中の次のブランチを投入する。
  - 調査の結果 `drop`（不要）と判定したブランチは、コード変更・レビュー・ローカルコミットを行わず即座にトップへ報告して終了する。

> **注意（二重 worktree 防止）**: トップが `composite` スキルに従って各タスクのオーケストレーターを `isolation: "worktree"` で直接起動するため、子エージェント内でさらに `composite` スキルを起動させないこと（worktree が二重にネストする）。

## 手順

### 1. 前提確認と対象バージョンの確定

1. `composite` スキルを読み込み、その手順どおりに `orchestrator_capabilities` で利用可能なモデル・オプションを確認する。
2. リモートを最新化する:
   ```sh
   git fetch upstream --tags
   git fetch origin --tags
   ```
3. 対象タグを決める:
   - `NEW`: 引数があればそのタグ。なければ最新の安定版タグ（`git tag -l 'v*' --sort=-v:refname | grep -v nightly | head -1`）。
   - `OLD`: 直近の `aspulse-v*` リリース（`git tag -l 'aspulse-v*' --sort=-v:refname | head -5`）のベースになっている upstream タグ（例: `aspulse-v0.1.13-14` → `v0.1.13`）。
   - `aspulse-$NEW` がすでに存在する場合は、再リリース（`aspulse-$NEW-2` 等）が意図かユーザーに確認してから進める。
4. `git show meta:series` を読み、有効なブランチ一覧（`#` 以外の行の先頭単語）とメモ・依存関係を確認する。各ブランチについて `origin/<branch>` の存在、`git merge-base "$OLD" "origin/<branch>"`（または `git merge-base "$NEW" "origin/<branch>"`）を確認し、`composite` スキルの基準で `meta` 調査および各ブランチのパイプライン構成と並列実行順（既定同時上限 5 本）を決める。
5. 対象タグ（`$OLD` → `$NEW`）、`meta` 先行調査、各 `carry/*` のパイプライン構成案・同時実行上限（既定 5 本）を一覧でユーザーに提示して確認する（ユーザーから構成指定または即時実行の明示があれば確認を省いてよい）。
6. この作業 worktree が clean であることを確認し、`$NEW` に detached HEAD で切り替える:
   ```sh
   git switch --detach "$NEW"
   ```
   **重要**: 先に親の HEAD を `$NEW` にしておくことで、以降に起動するすべての `isolation: "worktree"` 子エージェントが、まっさらな `$NEW` コミットから分岐した隔離 worktree を受け取れる。既存の `carry/*` ブランチが別 worktree でチェックアウトされていても衝突しない。

### 2. `meta`（`flake.nix` 等）の先行調査と devshell 更新

1. `composite` スキルの基準でモデル・構成を選び、`meta` 調査担当を 1 本だけ `isolation: "worktree"`, `role: "general"`, `mode: "async"` で起動する（下の「`meta` 調査タスクの要件」を渡す）。起動したら子スレッドの `link` をユーザーに共有してターンを終える（ポーリングしない）。
2. 完了報告を受けたら、`no-change` / `needs-update` の判定、実測結果、懸念点を確認する。未確認の大きなリスクや判断が必要な変更があればユーザーに確認する。
3. **`needs-update` の場合**: `carry/*` を起動する前に `meta` ブランチを更新する:
   - `git worktree list` で `meta` ブランチの worktree（なければ `meta:README.md` の手順どおり一時 worktree を作成）を確認し、clean であることを確かめる（既存の `meta` worktree が dirty ならユーザーに確認する）。
   - 提案された `flake.nix` / `flake.lock` / `scripts/build-mac.sh` / `scripts/build-android.sh` / `hooks/*` / `README.md` 等の変更を内容確認のうえ反映する。
   - `hooks/*` を変更した場合は、`meta:README.md` の手順どおり共有の `.git/hooks/` にも反映する。
   - `meta` ブランチにコミットし、`git push origin meta` で push する。
4. `meta` 調査で得られた `carry/fork-release` 等への気づきがあれば、次ステップの該当ブランチのタスク要件に添える。

### 3. `carry/*`（および `upstream-pr/*`）の上限付き並列実行と回収

1. `composite` スキルの規約に従い、互いに独立な有効ブランチを**同時実行上限（既定 5 本、ユーザー指示があれば途中で調整可）**の範囲で並列起動する:
   - 各ブランチについて、`composite` で決めたパイプライン構成に合わせて下の「`carry` 追従タスクの要件」を組み込んで渡す。
   - タイトルは `<branch> の $NEW 追従` に `composite` スキルのパイプラインタグを付ける。
   - `series` 上で明確な依存関係があるブランチは、依存先が完了して新 SHA が確定してから待機キューへ入れ、その SHA をベースにするよう伝える。
   - 起動したら、実行中の子スレッド `link` 一覧・待機中ブランチ一覧・各構成をユーザーに共有してターンを終える（ポーリングしない）。
2. 完了通知が届くたびに結果を確認し、空きスロットができたら待機中の次のブランチを起動する（途中でユーザーから同時実行上限の変更指示があれば、その時点の待機分から反映する）。
3. 全ブランチの完了報告が揃ったら、次を精査する:
   - 各 carry の判定（`port` / `trim` / `drop`）、実行したパイプラインとレビュー対応結果、新 SHA、検証結果、懸念点を確認する。
   - 収束しなかった carry、仕様上の判断が必要な `trim` / `drop`、未解決の大きな懸念がある場合は、タグ打ちに進まずユーザーに確認を求める。
4. **`meta:series` の更新**（`drop` やメモ更新がある場合）:
   - `meta` ブランチの worktree が clean であることを確認し、`series` を更新する:
     - `drop` 判定のブランチは消さずに `# <branch> <NEW> で upstream に同等機能が入ったため外した（根拠 PR/コミット）` のようにコメントアウトする。
     - `trim` や仕様変更があったブランチはメモを更新する。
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
   - コンフリクトが出た場合は、どのブランチ同士の衝突かを把握して慎重に解決する（`rerere` が効く）。複雑で不安があれば別モデルへセカンドオピニオンを consult するかユーザーに相談する。
   - 各 carry について、必要なら `git range-diff "$OLD..origin/<branch>" "$NEW..<new-sha>"` で元の差分との対比をスポット確認する。
3. 統合状態で検証する（NixOS 上で PATH が足りない場合は `direnv exec . <cmd>` を使う）:
   - `direnv exec . vp i`
   - `direnv exec . vp run check` および関連テスト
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
- `meta`（`flake.nix` 等）先行調査の結果（変更有無、コミット、子スレッドの `link`）
- 各 `carry/*` / `upstream-pr/*` の結果表（判定 `port`/`trim`/`drop`、実行構成、新 SHA、要約、子スレッドの `link`）
- 意図的に実行していない後続の手作業（ユーザーが必要に応じて行うもの）:
  - Apple Silicon Mac での DMG ビルド／アップロード・インストール（`curl -fsSL https://raw.githubusercontent.com/AsPulse/t3code/meta/scripts/build-mac.sh | bash -s -- "aspulse-$NEW" --upload` 等）
  - dotfiles の更新・システム rebuild・稼働中 T3 Code の再起動
  - `drop` された旧ブランチの削除や dirty な既存 worktree の整理（該当がある場合）

---

## `meta` 調査タスクの要件

`meta` 調査担当へ渡すタスクには、選んだ構成に合わせて次の要件を組み込む（固定のプロンプト雛形に縛られず、`composite` の設計に合わせて自然に組み込むこと）:

- **対象情報**: 旧ベースタグ (`OLD`)、新ベースタグ (`NEW`)、確認対象の `meta` ファイル（`git show meta:flake.nix`, `flake.lock`, `scripts/build-mac.sh`, `scripts/build-android.sh`, `hooks/post-checkout`, `hooks/pre-commit`, `README.md`）。
- **制約と禁止事項**:
  - `meta` ブランチや既存 `meta` worktree を直接書き換えないこと。修正版 devshell の検証は自分の worktree 内の一時ディレクトリ（例: `.tmp-meta-test/`）に書き出して `nix develop path:./.tmp-meta-test -c ...` で行い、報告前に片付けるか場所を明記すること。
  - 子スレッド内で `composite` スキルを再度起動しないこと。
  - push・PR 作成、dotfiles 書き換え、システム rebuild、稼働中 T3 Code 再起動、`build-mac.sh` の実実行、`~/.t3/userdata` 書き込み、パターン指定 kill、非同期 `delegate_task` のポーリングを行わないこと。
- **調査・検証観点**:
  - `<OLD>..<NEW>` の開発環境・ビルド・リリース・hook に影響する差分を確認する（`package.json` の `packageManager`・`engines`・`vite-plus`・`@effect/tsgo`・Playwright・Electron・`electron-builder`、`pnpm-lock.yaml`、`rust-toolchain*`、`native/`、`.vite-hooks/`、`.github/workflows/release-desktop.yml`、`.github/actions/setup-ci-deps/`、`scripts/`）。
  - 現行 `meta:flake.nix` で `<NEW>` に対して `direnv exec . vp i` や `direnv exec . vp run check` 等が NixOS 上で実際に動くか実測する（`pins.pnpm` の `x86_64-linux` / `aarch64-darwin` 両ターゲットの一致、`patchNativeBinaries`・`vp` シム・Playwright Chromium・Node・Android devshell の動作確認）。
  - `meta:scripts/build-mac.sh`・`meta:scripts/build-android.sh`・`meta:hooks/*` が `<NEW>` と整合しているか静的に確認する（実行はしない）。
  - 原則単独で完結させ、複雑な判断や高リスクな変更案がある場合のみセカンドオピニオンを使うか論点を整理してトップへ報告する。
- **必須報告項目**:
  - 判定: `no-change`（変更不要） / `needs-update`（更新必要）
  - `<OLD>..<NEW>` で見つかったツールチェーン・ビルド・hook まわりの変化一覧（根拠のファイル・コミット付き）
  - NixOS 上での実測結果（実行したコマンドと結果）
  - 変更が必要な場合: 対象ファイルごとの具体的な修正内容・パッチ、修正版 devshell での検証結果、`flake.lock` の更新要否、`carry/fork-release` 等へ共有すべき気づき
  - 未確認の点や残った懸念（例: `aarch64-darwin` ハッシュの取得・確認有無）

## `carry` 追従タスクの要件

各 `carry/*`（および `upstream-pr/*`）について、`composite` スキルで構築するタスク記述には、選んだパイプライン構成に合わせて次の fork 固有要件を組み込む:

- **対象情報**: 対象ブランチ、`<series note>`、`OLD`、`NEW`、参照する既存ブランチ先端（`origin/<branch>` と `<old-sha>`）、依存関係（なし / 依存先ブランチとその新 SHA）、`meta` 先行調査からの共有事項（該当がある場合）。
- **ワークツリーと禁止事項**:
  - 隔離 worktree はすでに `<NEW>`（または依存先の新 SHA）をベースに作られている。既存 `<branch>` は別 worktree でチェックアウト中の可能性があるため、**`git switch <branch>` や `git rebase <NEW> <branch>` を直接実行せず**、現在の HEAD 上に新しいコミット列を作ること。
  - `vp` や Node / Playwright が PATH にない場合（NixOS 上の実行など）は `direnv exec . <cmd>` を使うこと。
  - 子スレッド内で `composite` スキルを再度起動しないこと（二重 worktree 防止）。
  - push・PR 作成、`meta` ブランチおよびその worktree の編集、dotfiles 書き換え、システム rebuild、稼働中 T3 Code 再起動、Mac ビルド／インストールスクリプト実行、`~/.t3/userdata` 書き込み、パターン指定 kill、非同期 `delegate_task` のポーリングを行わないこと。
- **上流調査と判定（必須）**:
  - `git log --reverse "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"` と `git diff "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"` で元の carry の目的・変更範囲・設計意図を把握し、`<OLD>..<NEW>` の upstream 変更で同等または類似の機能がすでに入っていないか確認する（特に `carry/backport-*` の元 PR 取り込み有無、`carry/fork-release` と `.github/workflows/release-desktop.yml` 等の差分）。
  - 判定基準:
    - **`drop`（不要）**: 上流で同等機能が十分に実装済み。**コード変更・レビュー委譲・ローカルコミットを一切行わず**、根拠となる上流 PR/コミット・機能比較・`series` のコメントアウト案をまとめて即座にトップへ報告して終了する。
    - **`trim`（縮小して継続）**: 一部だけ上流に入った。上流に足りない差分だけを残す設計にする。
    - **`port`（継続移植）**: `<NEW>` 向けに移植・追従する。
- **コミット整理・検証・レビュー観点（`port` / `trim`）**:
  - 元の carry に同じ carry の前のコミットを直す後追い修正（`fixup!` を含む）が混ざっていれば、直す対象のコミットに畳んだ構成で載せ直す。前のコミットを土台にした別の機能は分けたままにする（`meta:README.md`「パッチに修正を足す」）。
  - ローカル検証として `direnv exec . vp i`・`direnv exec . vp run check <対象パス...>`・関連する `vp test run`・`vp run check:changed` 等を通す。
  - レビュー観点には、元の carry 差分（`git diff "$(git merge-base <OLD> origin/<branch>)..origin/<branch>"`）と新しい差分・コミット列（`git range-diff` 相当）・上流コードの対比（差分整合性、意図しない機能欠落、上流変更との不整合）を必ず含める。
  - 調査・移植の過程で当初想定よりコンフリクト解消・`trim`・構造変更・境界条件変更・横断影響が大きくなった場合は、構成の見直しやレビューの補強を検討・報告すること。
- **必須報告項目**:
  - 判定: `port` / `trim` / `drop`
  - 上流の類似機能調査結果（根拠となる PR・コミット・コード箇所）
  - 新しい先頭コミット SHA（`git rev-parse HEAD`）と `<NEW>`（または依存先 SHA）からのコミット一覧（`drop` の場合は「なし」）
  - 元の carry からの差分変化の要点（削った点・仕様変更・注意点）
  - 実行した検証コマンドと実際の結果
  - 実行したパイプライン構成とレビュー指摘・対応内容（見送った指摘とその根拠を含む。`drop` の場合は「レビュー不要」）
  - `meta:series` の更新案（そのまま / メモ更新案 / コメントアウト案）
  - 残った懸念点
