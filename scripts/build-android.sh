#!/usr/bin/env bash
set -euo pipefail

prepare_checkout() {
  local checkout="$1" source_git_dir="$2" commit="$3"
  git init -q "$checkout"
  git -C "$checkout" config core.hooksPath /dev/null
  git -C "$checkout" fetch --no-tags --no-write-fetch-head "$source_git_dir" "$commit"
  git -C "$checkout" sparse-checkout set --no-cone '/*' '!/.repos/'
  git -C "$checkout" checkout --detach --force "$commit"
  # pnpm copies local file: dependencies into node_modules without a content hash in the lockfile.
  git -C "$checkout" clean -ffdx
}

build_release() (
  local checkout="$1" cache_dir="$2"
  cd "$checkout"

  unset "${!T3CODE_@}" "${!T3_@}" "${!EXPO_@}" "${!VITE_@}" "${!SENTRY_@}" "${!EAS_@}"
  unset MOBILE_VERSION_POLICY NODE_ENV
  export CI=1 EXPO_NO_DOTENV=1
  export APP_VARIANT=production T3CODE_MOBILE_UPDATES_ENABLED=0 T3CODE_ANDROID_PACKAGE=dev.aspulse.t3code
  export GRADLE_USER_HOME="$cache_dir/gradle" NPM_CONFIG_CACHE="$cache_dir/npm"
  export VP_HOME="$cache_dir/vite-plus"

  time vp i --frozen-lockfile
  cd apps/mobile
  time vp exec expo prebuild --clean --platform android --no-install

  cd android
  time ./gradlew --no-daemon --max-workers=4 \
    '-Dorg.gradle.jvmargs=-Xmx4g -XX:MaxMetaspaceSize=1g -XX:ActiveProcessorCount=4 -Dfile.encoding=UTF-8' \
    -Pkotlin.compiler.execution.strategy=in-process \
    -PreactNativeArchitectures=arm64-v8a :app:assembleRelease
)

prepare_signing_key() (
  local signing_dir="$1" stage
  umask 077
  mkdir -p "$(dirname "$signing_dir")"
  if [[ ! -e "$signing_dir" ]]; then
    stage="$(mktemp -d "${signing_dir}.XXXXXXXX")"
    trap 'rm -rf -- "$stage"' EXIT
    openssl rand -hex 32 > "$stage/password"
    keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$stage/keystore.p12" \
      -storepass:file "$stage/password" -alias t3code \
      -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=AsPulse T3 Code Android'
    mv -T -- "$stage" "$signing_dir"
  fi
)

sign_apk() {
  local input="$1" apk="$2" signing_dir="$3" aligned signed
  aligned="$(dirname "$input")/aligned.apk"
  signed="$(dirname "$input")/signed.apk"
  if [[ "$(aapt2 dump packagename "$input")" != dev.aspulse.t3code ]]; then
    printf 'Expected dev.aspulse.t3code. Include the Android package override in the build ref.\n' >&2
    return 1
  fi
  prepare_signing_key "$signing_dir"
  zipalign -f -P 16 4 "$input" "$aligned"
  apksigner sign --ks "$signing_dir/keystore.p12" --ks-key-alias t3code \
    --ks-pass "file:$signing_dir/password" --out "$signed" "$aligned"
  apksigner verify "$signed"
  mkdir -p "$(dirname "$apk")"
  mv -f -- "$signed" "$apk"
}

main() {
  local ref="${1:-}" install=false send_host=
  if [[ -z "$ref" || "$ref" == -* ]]; then
    printf 'Usage: build-android.sh <ref> [--install] [--send <host>]\n' >&2
    return 2
  fi
  shift
  while (($#)); do
    case "$1" in
      --install) install=true ;;
      --send)
        if [[ -z "${2:-}" || "$2" == -* ]]; then
          printf 'Missing host for --send.\n' >&2
          return 2
        fi
        send_host="$2"
        shift
        ;;
      *) printf 'Unknown option: %s\n' "$1" >&2; return 2 ;;
    esac
    shift
  done
  if [[ -z "${ANDROID_HOME:-}" || -z "${JAVA_HOME:-}" ]] || ! command -v apksigner > /dev/null; then
    printf 'Enter the Android shell with nix develop path:<meta-worktree>#android.\n' >&2
    return 1
  fi

  local source_git_dir commit cache_dir checkout signing_dir apk
  source_git_dir="$(git rev-parse --path-format=absolute --git-common-dir)"
  commit="$(git rev-parse --verify --end-of-options "$ref^{commit}")"
  cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/t3code-fork-build/android"
  checkout="$cache_dir/t3code"
  signing_dir="${XDG_DATA_HOME:-$HOME/.local/share}/t3code-fork-build/android"
  apk="$cache_dir/apks/T3-Code-$commit-arm64-v8a.apk"

  mkdir -p "$cache_dir"
  exec 9>"$cache_dir/build.lock"
  flock 9

  prepare_checkout "$checkout" "$source_git_dir" "$commit"
  build_release "$checkout" "$cache_dir" 9>&-
  sign_apk "$checkout/apps/mobile/android/app/build/outputs/apk/release/app-release.apk" "$apk" "$signing_dir"
  if $install; then
    adb install -r "$apk" 9>&-
  fi
  if [[ -n "$send_host" ]]; then
    tailscale file cp "$apk" "$send_host:"
  fi
  printf '%s\n' "$apk"
}

main "$@"
