#!/usr/bin/env bash
# Runs "Vaani Test", a copy of this checkout that is safe beside your real Vaani.
# It has its own data (~/.vaani-test), hotkey and macOS permissions, and reads
# your saved API keys without ever changing them.
#
#   scripts/test-app.sh build    package, sign and install ~/Applications/Vaani Test.app
#   scripts/test-app.sh start    open it with fresh data and wait until it has loaded
#                                (extra arguments go to the app)
#   scripts/test-app.sh stop     quit it and keep its data for inspection
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
APP="$HOME/Applications/Vaani Test.app"
DATA="$HOME/.vaani-test"
LOG="$DATA/vaani-startup.log"

fail() { echo "$1" >&2; exit 1; }
app_pid() { pgrep -f "^$APP/Contents/MacOS/Vaani" || true; }

build() {
  [ -z "$(app_pid)" ] || fail "Vaani Test is running. Run: scripts/test-app.sh stop"
  security find-identity -p codesigning | grep -q '"Vaani Dev Signing"' \
    || fail 'The "Vaani Dev Signing" identity is missing from the login Keychain.'
  cd "$REPO"
  VAANI_TEST_BUILD=1 bun run build
  local built="out/Vaani Test-darwin-$(uname -m)/Vaani Test.app"
  codesign --verify --deep --strict "$built"
  mkdir -p "$HOME/Applications"
  rm -rf "$APP"
  ditto "$built" "$APP"
  echo "Installed $APP"
}

start() {
  [ -d "$APP" ] || fail "Not built yet. Run: scripts/test-app.sh build"
  [ -z "$(app_pid)" ] || fail "Vaani Test is already running."
  rm -rf "$DATA"
  mkdir -p "$DATA"
  cat > "$DATA/settings.json" <<'JSON'
{
  "onboardingCompleted": true,
  "dictionaryOnboarded": true,
  "snippetsOnboarded": true,
  "primaryHotkey": "Ctrl+Option+Shift+F9",
  "dictationMode": "push-to-talk",
  "pasteLatestHotkey": "Ctrl+Option+Shift+V",
  "providerApiKeys": [
    { "providerId": "groq", "key": "", "hasKey": true },
    { "providerId": "openrouter", "key": "", "hasKey": true }
  ]
}
JSON
  open -g "$APP" --args "$@"
  for _ in $(seq 1 60); do
    if grep -qs "bootstrap:complete" "$LOG" && grep -qs "renderer:ready$" "$LOG"; then
      echo "Vaani Test is open. PID $(app_pid), data $DATA"
      echo "It needs Microphone and Accessibility permission once before it can dictate."
      return
    fi
    sleep 0.5
  done
  fail "Vaani Test did not finish loading in 30 s. See $LOG"
}

stop() {
  local pid
  pid="$(app_pid)"
  [ -n "$pid" ] || { echo "Vaani Test is not running."; return; }
  kill "$pid"
  for _ in $(seq 1 20); do
    [ -n "$(app_pid)" ] || { echo "Stopped. Data kept in $DATA"; return; }
    sleep 0.5
  done
  fail "Vaani Test (PID $pid) did not quit in 10 s."
}

case "${1:-}" in
  build | start | stop) "$@" ;;
  *) fail "Usage: scripts/test-app.sh build|start|stop" ;;
esac
