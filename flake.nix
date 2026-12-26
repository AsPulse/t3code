{
  description = "AsPulse/t3code development environment";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    # Playwright の Chromium revision を維持しながら engines.node に追従する。
    nodepkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    {
      nixpkgs,
      nodepkgs,
      flake-utils,
      ...
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };
        nodejs = (import nodepkgs { inherit system; }).nodejs_26;

        # nix-direnv は flake.nix と flake.lock の変更だけを監視するので、ピン留めはここに置く。
        pins = {
          pnpm = {
            version = "12.26.0";
            targets = {
              x86_64-linux = {
                pkg = "linux-x64";
                hash = "sha256-Zy9oQsxn8hQbHUUvRW2NyyYtCR5Gca+qPGEmZ4BuVM4=";
              };
              aarch64-darwin = {
                pkg = "darwin-arm64";
                hash = "sha256-5M85mVHWFm6YQ79QwHqROcW1968CPfzxgbaJgJwPjDo=";
              };
            };
          };
        };

        # pnpm 12 はネイティブバイナリ配布で、corepack や pnpm 自身の自動ダウンロード版は
        # NixOS で動的リンクに失敗する。nixpkgs 側の追従も遅れるため、公式バイナリを patchelf して使う。
        pnpm =
          let
            target = pins.pnpm.targets.${system} or null;
          in
          if target == null then
            pkgs.pnpm
          else
            pkgs.stdenv.mkDerivation {
              pname = "pnpm";
              inherit (pins.pnpm) version;
              src = pkgs.fetchurl {
                url = "https://registry.npmjs.org/@pnpm/exe.${target.pkg}/-/exe.${target.pkg}-${pins.pnpm.version}.tgz";
                inherit (target) hash;
              };
              nativeBuildInputs = [
                pkgs.makeWrapper
              ]
              ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
                pkgs.autoPatchelfHook
              ];
              buildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
                pkgs.stdenv.cc.cc.lib
              ];
              dontStrip = true;
              installPhase = ''
                runHook preInstall
                install -Dm755 pnpm "$out/bin/pnpm"
                makeWrapper "$out/bin/pnpm" "$out/bin/pnpx" --add-flag "dlx"
                ln -s "$out/bin/pnpm" "$out/bin/pn"
                ln -s "$out/bin/pnpx" "$out/bin/pnx"
                runHook postInstall
              '';
            };

        # @effect/tsgo が同梱する tsrs は /lib64 の ld.so を前提に
        # 動的リンクされている。pnpm store とハードリンクを共有しているので、ワークツリー内で
        # コピーしてから patchelf する。interpreter が一致すれば何もしない。
        patchNativeBinaries =
          if pkgs.stdenv.hostPlatform.isLinux then
            ''
              interpreter="${pkgs.stdenv.cc.bintools.dynamicLinker}"
              root="$(find_up node_modules/.pnpm)" || return 0
              for bin in "$root"/node_modules/.pnpm/@effect+tsgo-linux-x64@*/node_modules/@effect/tsgo-linux-x64/artifacts/tsrs/*/tsrs; do
                [ -f "$bin" ] || continue
                [ "$(patchelf --print-interpreter "$bin")" = "$interpreter" ] && continue
                cp "$bin" "$bin.nixos"
                patchelf --set-interpreter "$interpreter" \
                  --set-rpath "${
                    pkgs.lib.makeLibraryPath [
                      pkgs.stdenv.cc.cc.lib
                      pkgs.stdenv.cc.libc
                    ]
                  }" "$bin.nixos"
                chmod +x "$bin.nixos"
                mv -f "$bin.nixos" "$bin"
              done
            ''
          else
            ":";

        # ワークツリーごとに node_modules/.bin/vp を解決するシム。
        # `vp i` は常に devshell の pnpm で入れる。vite-plus 1.8 未満のローカル CLI は自前で
        # 落とした未 patch の pnpm を使うため、古い node_modules が残ったワークツリーで失敗する。
        vp = pkgs.writeShellApplication {
          name = "vp";
          runtimeInputs = [
            pkgs.coreutils
            nodejs
            pkgs.patchelf
            pnpm
          ];
          text = ''
            search_dir="$PWD"
            if [ "''${1:-}" = "-C" ] && [ -n "''${2:-}" ] && [ -d "$2" ]; then
              search_dir="$(cd "$2" && pwd -P)"
            fi

            find_up() {
              local cur="$search_dir" parent
              while :; do
                if [ -e "$cur/$1" ]; then
                  printf '%s\n' "$cur"
                  return 0
                fi
                parent="$(dirname "$cur")"
                if [ "$parent" = "$cur" ]; then
                  return 1
                fi
                cur="$parent"
              done
            }

            patch_native_binaries() {
              local interpreter root bin
              ${patchNativeBinaries}
            }

            case "''${1:-}" in
              i|install)
                shift
                args=()
                for arg in "$@"; do
                  if [ "$arg" != "--" ]; then
                    args+=("$arg")
                  fi
                done
                pnpm install "''${args[@]}"
                patch_native_binaries
                exit 0
                ;;
            esac

            patch_native_binaries

            if root="$(find_up node_modules/.bin/vp)"; then
              exec "$root/node_modules/.bin/vp" "$@"
            fi
            echo "vp: node_modules/.bin/vp が見つかりません。先に 'vp i' (または 'pnpm install') を実行してください。" >&2
            exit 1
          '';
        };

        playwrightBrowsers = pkgs.playwright-driver.browsers.override {
          withFirefox = false;
          withWebkit = false;
          withFfmpeg = false;
        };

        nodePackages = [ nodejs pnpm vp ];
        nodeEnv = {
          # packageManager との差異で未 patch の pnpm ネイティブバイナリを自動ダウンロードするのを防ぐ。
          npm_config_manage_package_manager_versions = "false";
        };

        androidPkgs = import nixpkgs {
          inherit system;
          config = {
            allowUnfree = true;
            android_sdk.accept_license = true;
          };
        };
        androidBuildToolsVersion = "37.0.0";
        androidNdkVersion = "27.1.12297006";
        androidSdk = androidPkgs.androidenv.composeAndroidPackages {
          platformVersions = [ "37.0" ];
          # react-native-menu inherits AGP's default Build Tools version.
          buildToolsVersions = [ androidBuildToolsVersion "36.0.0" ];
          includeNDK = true;
          ndkVersions = [ androidNdkVersion ];
          cmakeVersions = [ "3.22.1" ];
          includeEmulator = false;
          includeSystemImages = false;
          includeSources = false;
        };
        androidHome = "${androidSdk.androidsdk}/libexec/android-sdk";
        androidBuildTools = "${androidHome}/build-tools/${androidBuildToolsVersion}";
      in
      {
        devShells = {
          default = pkgs.mkShell {
            name = "t3code";

            packages = nodePackages ++ [
              pkgs.cargo
              pkgs.rustc
              pkgs.python3
              pkgs.pkg-config
            ]
            ++ pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
              pkgs.libsecret
            ];

            env = nodeEnv
            // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
              # Vitest Browser Mode (Playwright) は NixOS で素のダウンロードバイナリが動かないため、
              # nixpkgs 側で patchelf 済みの Chromium を使う。
              PLAYWRIGHT_BROWSERS_PATH = "${playwrightBrowsers}";
              PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
              PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "1";
            };
          };
        } // pkgs.lib.optionalAttrs (system == "x86_64-linux") {
          android = androidPkgs.mkShell {
            name = "t3code-android";
            packages = nodePackages ++ [
              androidPkgs.jdk17
              androidSdk.androidsdk
              pkgs.git
              pkgs.openssl
              pkgs.util-linux
              (pkgs.writeShellScriptBin "build-android.sh" ''
                exec ${pkgs.bash}/bin/bash ${./scripts/build-android.sh} "$@"
              '')
            ];

            env = nodeEnv // {
              ANDROID_HOME = androidHome;
              ANDROID_SDK_ROOT = androidHome;
              ANDROID_NDK_ROOT = "${androidHome}/ndk/${androidNdkVersion}";
              JAVA_HOME = androidPkgs.jdk17.home;
              GRADLE_OPTS = "-Dorg.gradle.project.android.aapt2FromMavenOverride=${androidBuildTools}/aapt2";
            };

            # 版の違う adb は 5037 番の共有サーバーを立て直し、Device パネルのエミュレーター接続を切る。
            # androidenv は最新の platform-tools しか持たず版を指定できないので、dotfiles の SDK の adb に揃える。
            shellHook = ''
              export PATH="${androidBuildTools}:$PATH"
              if [ -x "$HOME/Android/Sdk/platform-tools/adb" ]; then
                export PATH="$HOME/Android/Sdk/platform-tools:$PATH"
              fi
            '';
          };
        };
      }
    );
}
