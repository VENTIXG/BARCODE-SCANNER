#!/usr/bin/env bash
# The e-shop's Docker setup, for real (docker-compose.shop.yml):
#   - builds the image and starts the shop with its own PostgreSQL;
#   - checks the pages, image resizing (sharp) and signs in with the administrator from the environment;
#   - makes backups (admin and command line), changes something, restores from the command line
#     (old sessions end, the change is undone, the data before the restore is kept);
#   - recreates the containers: the data and the backups are still there;
#   - puts HTTPS (Caddy) in front and checks the shop through it;
#   - with ZAP=1, scans the running shop with OWASP ZAP (passive baseline): any failure fails.
# Cleans up after itself.
#
# Usage, from the repository root (needs Docker with Compose 2.24+):
#   deploy/test/shop-docker.sh
#   SHOP_IMAGE=warehouse-shop:test deploy/test/shop-docker.sh    # an image built beforehand
set -euo pipefail
cd "$(dirname "$0")/../.."

ENV_FILE=shop/.env
PROJECT=shop-docker-test
BASE=http://127.0.0.1:4100
if [ -e "$ENV_FILE" ]; then
  echo "shop/.env exists: this test writes its own; move yours away first." >&2
  exit 1
fi

WORK=$(mktemp -d)
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "---- logs ----"
    compose --profile https logs --tail 60 2>/dev/null || true
  fi
  compose --profile https down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f "$ENV_FILE"
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT

cat > "$ENV_FILE" <<EOF
SHOP_DB_PASSWORD=$(openssl rand -hex 16)
SHOP_JWT_SECRET=$(openssl rand -hex 32)
SHOP_ADMIN_EMAIL=owner@example.com
SHOP_ADMIN_PASSWORD=Owner-Passw0rd-1
SHOP_PUBLIC_URL=https://localhost
SHOP_PORT=4100
SHOP_DOMAIN=localhost
EOF

compose() { docker compose -p "$PROJECT" -f docker-compose.shop.yml --env-file "$ENV_FILE" "$@"; }
step() { echo "==> $*"; }
fail() {
  echo "FAILED: $*" >&2
  exit 1
}
wait_for() { # url, what
  for _ in $(seq 1 90); do
    if curl -ksf "$1" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  fail "$2 did not answer at $1"
}
login() { # cookie jar
  curl -sf -c "$1" -H 'content-type: application/json' \
    -d '{"email":"owner@example.com","password":"Owner-Passw0rd-1"}' "$BASE/api/admin/auth/login" >/dev/null || fail "sign-in"
}
api() { # method, path, cookie jar, [body]
  curl -s -o "$WORK/out" -w '%{http_code}' -X "$1" -b "$3" -H 'x-shop-csrf: 1' -H 'content-type: application/json' ${4:+-d "$4"} "$BASE$2"
}

if [ -n "${SHOP_IMAGE:-}" ]; then
  step "Using the image $SHOP_IMAGE"
  docker tag "$SHOP_IMAGE" warehouse-shop:local
else
  step "Building the image"
  compose build shop
fi

step "Starting the shop and its database"
compose up -d --no-build
wait_for "$BASE/health" "the shop"
curl -sf "$BASE/health" | grep -q '"database":"ok"' || fail "health"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/admin/")" = 200 ] || fail "admin page"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")" = 200 ] || fail "storefront"
[ -z "$(docker port "$(compose ps -q shop-db)")" ] || fail "the database port is published"
# Smaller image copies need sharp's native library inside the image.
compose exec -T shop node -e "require('sharp')({create:{width:800,height:600,channels:3,background:'#c86'}}).resize({width:320}).webp().toBuffer({resolveWithObject:true}).then(r=>console.log('sharp', r.info.width))" \
  | grep -q '^sharp 320$' || fail "sharp does not work in the image"

step "Signing in; backups from the admin and the command line"
login "$WORK/jar"
[ "$(api PUT /api/admin/settings "$WORK/jar" '{"storeName":"Before"}')" = 200 ] || fail "settings"
[ "$(api POST /api/admin/backups "$WORK/jar")" = 201 ] || fail "backup from the admin: $(cat "$WORK/out")"
NAME=$(sed -E 's/.*"name":"([^"]+)".*/\1/' "$WORK/out")
compose exec -T shop node shop/dist/cli.js backup | grep -q '^Backup /data/backups/eshop_' || fail "backup from the command line"
[ "$(api GET "/api/admin/backups/$NAME" "$WORK/jar")" = 200 ] || fail "download"
[ "$(head -c 2 "$WORK/out" | od -An -tx1 | tr -d ' ')" = 1f8b ] || fail "the download is not a gzip file"

step "Restoring from the command line"
[ "$(api PUT /api/admin/settings "$WORK/jar" '{"storeName":"After"}')" = 200 ] || fail "settings"
compose exec -T shop node shop/dist/cli.js restore "/data/backups/$NAME" --yes | tee "$WORK/restore"
grep -q '^Restored' "$WORK/restore" || fail "restore"
[ "$(api GET /api/admin/settings "$WORK/jar")" = 401 ] || fail "a session from before the restore still works"
login "$WORK/jar"
api GET /api/admin/settings "$WORK/jar" >/dev/null
grep -q '"storeName":"Before"' "$WORK/out" || fail "the restore did not bring the data back: $(cat "$WORK/out")"
compose exec -T shop sh -c 'ls /data/backups' | grep -q '_before-restore\.jsonl\.gz$' || fail "no backup of the data before the restore"
echo "not a backup" > "$WORK/bad.gz"
docker cp "$WORK/bad.gz" "$(compose ps -q shop):/tmp/bad.gz"
if compose exec -T shop node shop/dist/cli.js restore /tmp/bad.gz --yes; then fail "a bad file was restored"; fi

step "Recreating the containers: data and backups stay"
compose down
compose up -d --no-build
wait_for "$BASE/health" "the shop after recreating it"
login "$WORK/jar"
api GET /api/admin/settings "$WORK/jar" >/dev/null
grep -q '"storeName":"Before"' "$WORK/out" || fail "data lost when the containers were recreated"
[ "$(compose exec -T shop sh -c 'ls /data/backups | wc -l' | tr -d ' \r')" -ge 3 ] || fail "backups lost when the containers were recreated"

step "HTTPS in front (Caddy)"
compose --profile https up -d --no-build
wait_for https://localhost/health "the shop over HTTPS"
headers=$(curl -ksSI https://localhost/admin/)
echo "$headers" | grep -qi '^strict-transport-security' || fail "no HSTS header"
[ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost/)" = 308 ] || fail "plain HTTP is not redirected"
cookie=$(curl -ksS -o /dev/null -D - -H 'content-type: application/json' \
  -d '{"email":"owner@example.com","password":"Owner-Passw0rd-1"}' https://localhost/api/admin/auth/login | grep -i '^set-cookie' || true)
echo "$cookie" | grep -qi 'secure' || fail "the session cookie is not Secure over HTTPS"
echo "$cookie" | grep -qi 'httponly' || fail "the session cookie is readable by scripts"

# A dated stable release of ZAP, pinned by digest (update both together, to a release some weeks old).
ZAP_IMAGE=${ZAP_IMAGE:-ghcr.io/zaproxy/zaproxy:20261103-stable@sha256:9624669db72f54d86c4b46a7064518bd9bf79d8c61a4c31befa9923489f328af}
if [ "${ZAP:-0}" = 1 ]; then
  step "OWASP ZAP baseline scan of the running shop"
  mkdir -p "$WORK/zap" && chmod 777 "$WORK/zap"
  docker run --rm --network host -v "$WORK/zap:/zap/wrk:rw" "$ZAP_IMAGE" \
    zap-baseline.py -t "$BASE/" -j -m 2 -I -r zap.html > "$WORK/zap.log" 2>&1 || true
  grep -E '^(WARN-NEW|FAIL-NEW)' "$WORK/zap.log" || true
  summary=$(grep -E '^FAIL-NEW: [0-9]+' "$WORK/zap.log" || true)
  [ -n "$summary" ] || fail "ZAP did not finish: $(tail -5 "$WORK/zap.log")"
  echo "$summary" | grep -q '^FAIL-NEW: 0[[:space:]]' || fail "ZAP found problems: $summary"
fi

echo "OK: the e-shop works in Docker (PostgreSQL, backups, restore, HTTPS)"
