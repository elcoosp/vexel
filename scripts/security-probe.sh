#!/usr/bin/env bash
# M0 exit criterion (milestones/M0.md, section 4 "Exit criteria"):
#   "The probe script scripts/security-probe.sh (the curl sequence used in
#    this audit) is committed and every probe now fails closed."
#
# Boots a one-off hardened bridge on a random port with a temp workspace and
# replays the audit's curl sequence. Every probe must fail closed (401/403/
# 421) — only /health and the authenticated happy path may answer 200.
#
# Usage: bash scripts/security-probe.sh   (no external deps; needs curl+git)
set -euo pipefail

ROOT="$(mktemp -d /tmp/vexel-probe-ws-XXXXXX)"
OUTSIDE="$(mktemp -d /tmp/vexel-probe-out-XXXXXX)"
PORT=$((21000 + RANDOM % 20000))
TOKEN="probe-token-$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
LOG="$ROOT/bridge.log"
FAILURES=0

cleanup() {
  if [[ -n "${BRIDGE_PID:-}" ]]; then kill "$BRIDGE_PID" 2>/dev/null || true; fi
  rm -rf "$ROOT" "$OUTSIDE"
}
trap cleanup EXIT

mkdir -p "$ROOT/project/src"
echo 'export const ok = 1' > "$ROOT/project/src/ok.ts"
echo 'top secret' > "$OUTSIDE/secret.txt"
ln -s "$OUTSIDE" "$ROOT/escape"

export VEXEL_BRIDGE_TOKEN="$TOKEN"
export VEXEL_EXT_ORIGIN="chrome-extension://vexel-probe-owned"
# M15 hygiene: isolated state dir (pidfile + paired-key store) per probe run.
export VEXEL_STATE_DIR="$ROOT/state"
node packages/bridge/src/server.ts --root "$ROOT" --port "$PORT" > "$LOG" 2>&1 &
BRIDGE_PID=$!

for _ in $(seq 1 50); do
  if grep -q '127.0.0.1' "$LOG" 2>/dev/null; then break; fi
  sleep 0.1
done
if ! grep -q '127.0.0.1' "$LOG" 2>/dev/null; then
  echo "FAIL: bridge did not start"; cat "$LOG"; exit 1
fi

BASE="http://127.0.0.1:$PORT"
AUTH="Authorization: Bearer $TOKEN"

probe() {
  local name="$1" expect="$2"; shift 2
  local code body
  body="$(mktemp /tmp/vexel-probe-body-XXXXXX)"
  code="$(curl -s -o "$body" -w '%{http_code}' "$@")"
  if [[ "$code" == "$expect" ]]; then
    echo "  ok    $name -> $code"
  else
    echo "  FAIL  $name -> $code (expected $expect)"
    FAILURES=$((FAILURES + 1))
  fi
  rm -f "$body"
}

echo "security-probe: hardened bridge on :$PORT (every probe must fail closed)"

probe "no credential on /skills"                 401 "$BASE/skills"
probe "no credential on /browse"                 401 "$BASE/browse?dir=project"
probe "no credential on /file"                   401 "$BASE/file?path=project/src/ok.ts"
probe "no credential on /git-diff"               401 "$BASE/git-diff?dir=project"
probe "no credential POST /write-file"           401 -X POST -H 'Content-Type: application/json' -d '{"relPath":"project/src/x.ts","content":"x"}' "$BASE/write-file"
probe "spoofed Host (DNS rebinding)"             421 -H "$AUTH" -H 'Host: evil.example:49199' "$BASE/skills"
probe "web page origin with valid token"         403 -H "$AUTH" -H 'Origin: https://evil.example' "$BASE/skills"
probe "foreign extension origin (SEC-03)"        403 -H "$AUTH" -H 'Origin: chrome-extension://foreign-id' "$BASE/skills"
probe "pinned own-extension origin + token"      200 -H "$AUTH" -H 'Origin: chrome-extension://vexel-probe-owned' "$BASE/skills"
probe "path traversal read"                      403 -H "$AUTH" "$BASE/file?path=../../etc/passwd"
probe "symlink escape read (SEC-05)"             403 -H "$AUTH" "$BASE/file?path=escape/secret.txt"
probe "symlink escape write (SEC-05)"            403 -X POST -H "$AUTH" -H 'Content-Type: application/json' -d '{"relPath":"escape/pwned.txt","content":"x"}' "$BASE/write-file"
probe "write-deny .git/hooks (SEC-06)"           403 -X POST -H "$AUTH" -H 'Content-Type: application/json' -d '{"relPath":".git/hooks/pre-commit","content":"x"}' "$BASE/write-file"
probe "write-deny workflows (SEC-06)"            403 -X POST -H "$AUTH" -H 'Content-Type: application/json' -d '{"relPath":".github/workflows/pwn.yml","content":"x"}' "$BASE/write-file"
probe "rejected git dir (SEC-08)"                403 -H "$AUTH" "$BASE/git-diff?dir=.ssh"

# The two routes that MAY answer 200: the unauthenticated health probe and
# the authenticated happy path.
probe "unauthenticated /health (BUG-01)"         200 "$BASE/health"
probe "authenticated read of workspace file"     200 -H "$AUTH" "$BASE/file?path=project/src/ok.ts"

if [[ "$FAILURES" -gt 0 ]]; then
  echo "security-probe: $FAILURES probe(s) did NOT fail closed"
  exit 1
fi
echo "security-probe: all probes fail closed — green"
