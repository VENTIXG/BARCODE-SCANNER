#!/usr/bin/env bash
# The whole life of an e-shop server, for real, on this machine (Docker):
#   install-shop.sh -> update -> watchdog -> repair install -> a broken update rolled back
#   automatically -> backup / restore -> password reset -> manual rollback; with
#   SHOP_TEST_S3=1, copies of the backups in cloud storage (S3-compatible, encrypted) and a new
#   server restored from them.
# A local web server plays GitHub Releases; three versions are made from this checkout.
#
#   sudo -E deploy/test/shop-lifecycle.sh
#
# Needs root, Docker with buildx and compose, python3, curl, node.
# SHOP_TEST_IMAGE=<image>: an e-shop image of this checkout built beforehand (no build here).
# SHOP_TEST_CA=<file>: extra CA certificate for npm inside the image build (proxies that re-sign TLS).
# SHOP_TEST_S3_IMAGE: the S3-compatible server's image (default versity/versitygw:v1.8.0).
# KEEP=1 leaves everything running for inspection.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d /tmp/eshop-lifecycle.XXXX)"
WWW="$WORK/www"
REL="$WWW/releases"
export ESHOP_HOME="$WORK/opt"
export COMPOSE_PROJECT_NAME=eshop-lifecycle-test
WEB_PORT=18199
HTTP_PORT=18180
HTTPS_PORT=18543
DOMAIN=shop.test.local
WWW_DOMAIN="www.$DOMAIN"
ADMIN_EMAIL=owner@shop.test.local
ADMIN_PASSWORD='Lifecycle-shop-pass-1'
S3_NAME=eshop-lifecycle-s3
ARCH="$(uname -m | sed -e 's/x86_64/amd64/' -e 's/aarch64/arm64/')"
V1="$(node -p "require('$ROOT/package.json').version")"
IFS=. read -r MAJ MIN PAT <<<"$V1"
V2="$MAJ.$MIN.$((PAT + 1))"
V3="$MAJ.$MIN.$((PAT + 2))"
COOKIES="$WORK/cookies"
PASSED=0
# With systemd (CI), the nightly update must not start in the middle of the test: 12 hours away.
UPDATE_TIME="$(TZ=Europe/Athens date -d '+12 hours' +%H:%M)"

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
ok() {
  PASSED=$((PASSED + 1))
  printf '\033[32m  ✔ %s\033[0m\n' "$*"
}
fail() {
  printf '\033[31m  ✘ %s\033[0m\n' "$*" >&2
  exit 1
}
check() { # DESCRIPTION COMMAND...
  local d="$1"
  shift
  if "$@"; then ok "$d"; else fail "$d"; fi
}
env_val() { grep -E "^$1=" "$ESHOP_HOME/.env" | tail -n1 | cut -d= -f2- | tr -d "'"; }
env_put() { # KEY VALUE: as eshop writes it
  sed -i "/^$1=/d" "$ESHOP_HOME/.env"
  echo "$1='$2'" >>"$ESHOP_HOME/.env"
}
https() { # PATH [curl args]
  curl -sk --noproxy '*' --max-time 20 --resolve "$DOMAIN:$HTTPS_PORT:127.0.0.1" "https://$DOMAIN:$HTTPS_PORT$1" "${@:2}"
}
api() { # PATH [curl args]: the admin API, signed in
  https "/api/admin$1" -b "$COOKIES" -c "$COOKIES" -H 'x-shop-csrf: 1' "${@:2}"
}
json() { # EXPRESSION over j [value when the answer is not JSON]
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);console.log(eval(process.argv[1]))}catch{console.log(process.argv[2])}})' "$1" "${2:-error}"
}
health_version() { https /health | json 'j.ok ? j.version : "down"' down; }
login() { # EMAIL PASSWORD -> HTTP status
  rm -f "$COOKIES"
  https /api/admin/auth/login -c "$COOKIES" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"password\":\"$2\"}"
}
brands() { api /brands | json 'j.data.map(b => b.name).sort().join(",")'; }
add_brand() { api /brands -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"name\":\"$1\"}"; }
dcl() { docker compose --project-directory "$ESHOP_HOME" --env-file "$ESHOP_HOME/.env" "$@" </dev/null; }
schema_now() { dcl run --rm --no-deps -T shop node shop/dist/cli.js schema-version | tail -n1; }
status_of() { grep -E "^$1=" "$ESHOP_HOME/state/update.env" | tail -n1 | cut -d= -f2-; }
backups() { ls "$ESHOP_HOME/data/backups/"; }

cleanup() {
  local code=$?
  if [[ "${KEEP:-0}" == 1 ]]; then
    echo "KEEP=1: left running. ESHOP_HOME=$ESHOP_HOME"
  else
    # The systemd jobs first: the watchdog would start a stack again while it is taken down.
    if [[ -d /run/systemd/system ]]; then
      for u in eshop-update.timer eshop-watchdog.timer; do systemctl disable --now "$u" >/dev/null 2>&1 || true; done
      rm -f /etc/systemd/system/eshop-*.{service,timer}
      systemctl daemon-reload || true
    fi
    # The storage container next: it is attached to the shops' networks.
    docker rm -f "$S3_NAME" >/dev/null 2>&1 || true
    for pair in opt:eshop-lifecycle-test opt-new:eshop-lifecycle-new; do
      home="$WORK/${pair%%:*}"
      [[ -f "$home/.env" ]] || continue
      docker compose -p "${pair#*:}" --project-directory "$home" --env-file "$home/.env" down -v >/dev/null 2>&1 || true
    done
    docker rmi "warehouse-shop:$V2" "warehouse-shop:$V3" >/dev/null 2>&1 || true
    [[ -n "${WEB_PID:-}" ]] && kill "$WEB_PID" 2>/dev/null || true
    if [[ -L /usr/local/bin/eshop && "$(readlink /usr/local/bin/eshop)" == "$WORK"/* ]]; then rm -f /usr/local/bin/eshop; fi
    rm -rf "$WORK"
  fi
  if ((code == 0)); then printf '\n\033[32mAll %d checks passed.\033[0m\n' "$PASSED"; else printf '\n\033[31mFailed (exit %d) after %d checks.\033[0m\n' "$code" "$PASSED"; fi
}
trap cleanup EXIT

[[ $EUID -eq 0 ]] || fail "run as root (sudo -E)"

publish_latest() { # VERSION
  mkdir -p "$REL/latest/download"
  cp "$REL/download/v$1/VERSION" "$REL/download/v$1/install-shop.sh" "$REL/latest/download/"
}

release_from_image() { # VERSION: release files around an already built image
  local dir="$REL/download/v$1"
  mkdir -p "$dir"
  echo "$1" >"$dir/VERSION"
  cp "$ROOT/deploy/install-shop.sh" "$dir/install-shop.sh"
  tar -czf "$dir/shop-server.tar.gz" -C "$ROOT/deploy/shop" --owner=0 --group=0 docker-compose.yml caddy eshop systemd
  docker save "warehouse-shop:$1" | gzip -1 >"$dir/shop-image-$ARCH.tar.gz"
  (cd "$dir" && sha256sum VERSION install-shop.sh shop-server.tar.gz "shop-image-$ARCH.tar.gz" >SHA256SUMS)
}

step "Release $V1 (this checkout) and test versions $V2 (good) and $V3 (broken)"
if [[ -n "${SHOP_TEST_IMAGE:-}" ]]; then
  docker tag "$SHOP_TEST_IMAGE" "warehouse-shop:$V1"
  release_from_image "$V1"
else
  build_env=()
  if [[ -n "${SHOP_TEST_CA:-}" ]]; then
    mkdir -p "$WORK/ca"
    cp "$SHOP_TEST_CA" "$WORK/ca/ca.crt"
    sed -E '/^FROM (--platform=\$BUILDPLATFORM )?node:22-bookworm-slim AS (build|deps)$/a COPY --from=ca ca.crt /tmp/extra-ca.crt\nENV NODE_EXTRA_CA_CERTS=/tmp/extra-ca.crt npm_config_cafile=/tmp/extra-ca.crt' \
      "$ROOT/shop/Dockerfile" >"$WORK/Dockerfile"
    build_env=(SHOP_DOCKERFILE="$WORK/Dockerfile" SHOP_BUILD_ARGS="--build-context ca=$WORK/ca")
  fi
  env "${build_env[@]}" RELEASE_PARTS=shop "$ROOT/deploy/build-release.sh" "$REL/download/v$V1" "linux/$ARCH" >/dev/null
fi
check "release $V1 built" test -s "$REL/download/v$V1/shop-image-$ARCH.tar.gz"
check "its checksums cover the e-shop files" bash -c "cd '$REL/download/v$V1' && sha256sum -c --status SHA256SUMS && grep -q ' install-shop.sh\$' SHA256SUMS && grep -q ' shop-server.tar.gz\$' SHA256SUMS"

docker build -q -t "warehouse-shop:$V2" - >/dev/null <<EOF
FROM warehouse-shop:$V1
USER root
RUN sed -i 's/"version": *"$V1"/"version": "$V2"/' /app/shop/package.json
USER node
EOF
release_from_image "$V2"
cat >"$WORK/broken.js" <<'EOF'
// A release that upgrades the database and then crashes on every start.
const { Client } = require('pg');
(async () => {
  const db = new Client({ connectionString: process.env.SHOP_DATABASE_URL });
  await db.connect();
  await db.query("INSERT INTO schema_migrations (version, name) VALUES (999, 'broken_release') ON CONFLICT DO NOTHING");
  await db.end();
  console.error('simulated failure after upgrading the database');
  process.exit(1);
})();
EOF
docker build -q -t "warehouse-shop:$V3" -f - "$WORK" >/dev/null <<EOF
FROM warehouse-shop:$V1
USER root
RUN sed -i 's/"version": *"$V1"/"version": "$V3"/' /app/shop/package.json
COPY broken.js /app/broken.js
USER node
CMD ["node", "/app/broken.js"]
EOF
release_from_image "$V3"
# The installer must download versions $V2/$V3, not find them already loaded.
docker rmi "warehouse-shop:$V2" "warehouse-shop:$V3" >/dev/null
for img in postgres:18 caddy:2; do docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img" >/dev/null; done
python3 -m http.server "$WEB_PORT" --bind 127.0.0.1 --directory "$WWW" >/dev/null 2>&1 &
WEB_PID=$!
sleep 1

step "Install $V1 with install-shop.sh (no questions)"
publish_latest "$V1"
curl -fsS "http://127.0.0.1:$WEB_PORT/releases/latest/download/install-shop.sh" |
  SHOP_DOMAIN="https://$DOMAIN/" SHOP_ADMIN_EMAIL="$ADMIN_EMAIL" SHOP_ADMIN_PASSWORD="$ADMIN_PASSWORD" SHOP_REDIRECT_DOMAINS="$WWW_DOMAIN" \
    ESHOP_RELEASES_URL="http://127.0.0.1:$WEB_PORT/releases" HTTP_PORT="$HTTP_PORT" HTTPS_PORT="$HTTPS_PORT" SHOP_TLS='tls internal' \
    ESHOP_UPDATE_TIME="$UPDATE_TIME" ESHOP_NO_OS_SETUP=1 bash -s -- --yes
check "HTTPS answers with version $V1" test "$(health_version)" == "$V1"
check "the storefront loads over HTTPS" bash -c "curl -sk --noproxy '*' --resolve $DOMAIN:$HTTPS_PORT:127.0.0.1 https://$DOMAIN:$HTTPS_PORT/ | grep -q '<html lang='"
check "the domain was cleaned up (no https://, no slash)" test "$(env_val SHOP_DOMAIN)" == "$DOMAIN"
check "the public address is the HTTPS one" test "$(env_val SHOP_PUBLIC_URL)" == "https://$DOMAIN:$HTTPS_PORT"
loc="$(curl -sk --noproxy '*' -o /dev/null -w '%{http_code} %{redirect_url}' --resolve "$WWW_DOMAIN:$HTTPS_PORT:127.0.0.1" "https://$WWW_DOMAIN:$HTTPS_PORT/el/products?page=2")"
check "www. is sent to the main address, path kept ($loc)" test "$loc" == "301 https://$DOMAIN/el/products?page=2"
check "plain HTTP is sent to HTTPS" bash -c "[[ \$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' --resolve $DOMAIN:$HTTP_PORT:127.0.0.1 http://$DOMAIN:$HTTP_PORT/) == 308 ]]"
check "security headers through Caddy (HSTS, nosniff, no Server)" bash -c "h=\$(curl -skI --noproxy '*' --resolve $DOMAIN:$HTTPS_PORT:127.0.0.1 https://$DOMAIN:$HTTPS_PORT/); grep -qi '^strict-transport-security: max-age=31536000' <<<\"\$h\" && grep -qi '^x-content-type-options: nosniff' <<<\"\$h\" && ! grep -qi '^server:' <<<\"\$h\""
check "the administrator signs in with the password given to the installer" test "$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")" == 200
check "the initial password is no longer kept in .env" test -z "$(env_val SHOP_ADMIN_PASSWORD)"
check "nor in the running shop's environment" bash -c "! docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' \$(docker compose --project-directory '$ESHOP_HOME' --env-file '$ESHOP_HOME/.env' ps -q shop) | grep -q '^SHOP_ADMIN_PASSWORD=.'"
check ".env is readable by root only" test "$(stat -c %a "$ESHOP_HOME/.env")" == 600
check "generated secrets: database password, JWT secret, secrets key" bash -c "[[ \$(grep -cE \"^(SHOP_DB_PASSWORD='[0-9a-f]{64}'|SHOP_JWT_SECRET='[0-9a-f]{96}'|SHOP_SECRETS_KEY='[0-9a-f]{64}')\$\" '$ESHOP_HOME/.env') == 3 ]]"
check "a brand is created in the admin" test "$(add_brand 'Lifecycle One')" == 201
check "the database is not reachable from outside (no published port)" test -z "$(docker port "$(dcl ps -q db)")"
check "the database files are in postgres/" test -f "$ESHOP_HOME/postgres/18/docker/PG_VERSION"
check "the backups folder belongs to the shop's user only" test "$(stat -c '%u %a' "$ESHOP_HOME/data/backups")" == "1000 750"
check "the eshop command is installed" test "$(eshop version)" == "$V1"
schema_v1="$(schema_now)"
check "the database is at this version's schema ($schema_v1)" test "$schema_v1" -gt 0
for _ in $(seq 1 60); do [[ "$(docker inspect -f '{{.State.Health.Status}}' "$(dcl ps -q shop)")" == healthy ]] && break; sleep 1; done
status_out="$(eshop status)"
status_ok() { grep -qF "https://$DOMAIN:$HTTPS_PORT" <<<"$status_out" && grep -qE "Έκδοση: +$V1 " <<<"$status_out" && grep -qE "Κατάσταση: +healthy \(τρέχει η $V1\)" <<<"$status_out"; }
check "eshop status shows the address, version and health" status_ok

step "Automatic update to $V2"
publish_latest "$V2"
eshop update --auto
check "now running $V2" test "$(health_version)" == "$V2"
check "the brand is kept" test "$(brands)" == "Lifecycle One"
check "a database copy was taken before the update" bash -c "ls '$ESHOP_HOME/data/backups/' | grep -q '_before-update-v${V2//./-}\.jsonl\.gz\$'"
check "status: updated" test "$(status_of lastResult)" == updated
check "previous version recorded" test "$(env_val ESHOP_PREVIOUS_VERSION)" == "$V1"
check "the administrator is still signed in after the update" test "$(api /auth/me -o /dev/null -w '%{http_code}')" == 200
eshop update --auto
check "the next check finds nothing newer" test "$(status_of lastResult)/$(health_version)" == "up-to-date/$V2"

step "Watchdog brings a stopped shop back"
docker stop "$(dcl ps -q shop)" >/dev/null
eshop watchdog >/dev/null
for _ in $(seq 1 60); do [[ "$(health_version)" == "$V2" ]] && break; sleep 2; done
check "the shop runs again" test "$(health_version)" == "$V2"
touch "$ESHOP_HOME/state/stopped"
docker stop "$(dcl ps -q shop)" >/dev/null
eshop watchdog >/dev/null
check "but not after 'eshop stop' (state/stopped)" test "$(health_version)" == down
eshop start >/dev/null 2>&1
for _ in $(seq 1 60); do [[ "$(health_version)" == "$V2" ]] && break; sleep 2; done
check "'eshop start' starts it" bash -c "[[ ! -f '$ESHOP_HOME/state/stopped' ]] && [[ \$(curl -sk --noproxy '*' --resolve $DOMAIN:$HTTPS_PORT:127.0.0.1 https://$DOMAIN:$HTTPS_PORT/health) == *'\"version\":\"$V2\"'* ]]"

step "Run install-shop.sh again (repair): data and settings are kept"
jwt_before="$(env_val SHOP_JWT_SECRET)"
login "$ADMIN_EMAIL" "$ADMIN_PASSWORD" >/dev/null
curl -fsS "http://127.0.0.1:$WEB_PORT/releases/latest/download/install-shop.sh" | ESHOP_NO_OS_SETUP=1 bash -s -- --yes >/dev/null
check "same JWT secret (nobody signed out)" test "$(env_val SHOP_JWT_SECRET)" == "$jwt_before"
check "still $V2 and the data is there" test "$(health_version)/$(brands)" == "$V2/Lifecycle One"

step "Broken release $V3: upgrades the database, then never starts"
publish_latest "$V3"
if ESHOP_HEALTH_TIMEOUT=90 eshop update --auto; then fail "the broken update should report failure"; fi
check "back on $V2 automatically" test "$(health_version)" == "$V2"
check "the database copy from before the update was restored (schema $schema_v1 again)" test "$(schema_now)" == "$schema_v1"
# Restoring a copy signs everyone out (the staff table was replaced).
check "the administrator signs in after the rollback" test "$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")" == 200
check "the brand is intact" test "$(brands)" == "Lifecycle One"
check "the upgraded database was kept as a copy too" bash -c "ls '$ESHOP_HOME/data/backups/' | grep -q '_before-rollback\.'"
check "status: rolled back" test "$(status_of lastResult)" == rolled-back
check "$V3 is skipped by automatic updates" test "$(env_val ESHOP_SKIP_VERSION)" == "$V3"
check "'eshop rollback' would still go to $V1" test "$(env_val ESHOP_PREVIOUS_VERSION)" == "$V1"
eshop update --auto
check "the next automatic check leaves $V3 alone" test "$(health_version)" == "$V2"

step "Backups: backup, restore, password reset"
out="$(eshop backup)"
check "manual backup" bash -c "[[ '$out' == *_manual.jsonl.gz ]]"
copy="$(backups | grep "_before-update-v${V2//./-}\.jsonl\.gz\$" | head -n1)"
check "a brand made after the copy" test "$(add_brand 'Made after the copy')" == 201
eshop restore "$copy" >/dev/null
check "the shop is back after the restore" test "$(health_version)" == "$V2"
check "restore signed everyone out" test "$(https /api/admin/auth/me -b "$COOKIES" -o /dev/null -w '%{http_code}')" == 401
check "the administrator signs in again" test "$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")" == 200
check "the data of the copy is back: the later brand is gone" test "$(brands)" == "Lifecycle One"
check "the data before the restore was kept as a copy" bash -c "ls '$ESHOP_HOME/data/backups/' | grep -q '_before-restore\.jsonl\.gz\$'"
if eshop restore /etc/hostname >/dev/null 2>&1; then fail "a file that is not a backup must be refused"; fi
echo 'not a backup' | gzip >"$WORK/fake.jsonl.gz"
if eshop restore "$WORK/fake.jsonl.gz" >/dev/null 2>&1; then fail "a damaged backup must be refused"; fi
check "files that are not backups are refused; the shop is back with its data" test "$(health_version)/$(brands)" == "$V2/Lifecycle One"
temp="$(eshop reset-password "$ADMIN_EMAIL" | tail -n1)"
check "reset-password prints a temporary password" bash -c "[[ '$temp' =~ ^[A-Za-z0-9]{16}\$ ]]"
check "the old password no longer works" test "$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")" == 401
check "the temporary password works" test "$(login "$ADMIN_EMAIL" "$temp")" == 200
check "and must be changed" test "$(api /auth/me | json 'j.data.mustChangePassword')" == true
code="$(api /auth/change-password -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"currentPassword\":\"$temp\",\"newPassword\":\"$ADMIN_PASSWORD\"}")"
check "the administrator chooses a password and works again" test "$code/$(brands)" == "200/Lifecycle One"
check "reset-password of an unknown account fails" bash -c "! eshop reset-password nobody@example.com >/dev/null 2>&1"
check "reset-two-factor reaches the shop (nothing to turn off here)" bash -c "eshop reset-two-factor '$ADMIN_EMAIL' | grep -q 'not on for'"

if [[ "${SHOP_TEST_S3:-0}" == 1 ]]; then
  step "Copies in cloud storage (S3-compatible, encrypted), and a new server restored from them"
  docker run -d --name "$S3_NAME" --network "${COMPOSE_PROJECT_NAME}_default" -p 127.0.0.1::7070 \
    "${SHOP_TEST_S3_IMAGE:-versity/versitygw:v1.8.0}" --access testkey --secret testsecret123456 posix /tmp >/dev/null
  s3_port="$(docker port "$S3_NAME" 7070/tcp | head -n1 | sed 's/.*://')"
  for _ in $(seq 1 30); do curl -s --noproxy '*' -o /dev/null "http://127.0.0.1:$s3_port/" && break; sleep 1; done
  curl -sf --noproxy '*' -X PUT --aws-sigv4 aws:amz:us-east-1:s3 --user testkey:testsecret123456 "http://127.0.0.1:$s3_port/shop-backups" >/dev/null
  s3_settings() {
    env_put S3_ENDPOINT "http://$S3_NAME:7070"
    env_put S3_REGION us-east-1
    env_put S3_BUCKET shop-backups
    env_put S3_ACCESS_KEY_ID testkey
    env_put S3_SECRET_ACCESS_KEY testsecret123456
    env_put BACKUP_PASSPHRASE 'Lifecycle backup passphrase'
  }
  s3_settings
  eshop restart >/dev/null
  check "the shop runs with the cloud settings" test "$(health_version)" == "$V2"
  # Output captured first: with pipefail, "command | grep -q" fails when grep stops reading early.
  offsite_test() { local out; out="$(dcl exec -T shop node shop/dist/cli.js offsite-test)" && grep -q 'Cloud storage works' <<<"$out"; }
  check "the connection test passes" offsite_test
  login "$ADMIN_EMAIL" "$ADMIN_PASSWORD" >/dev/null
  check "a brand only the cloud copy will have" test "$(add_brand 'Saved in the cloud')" == 201
  name="$(eshop backup | sed 's|.*/||')"
  dcl exec -T shop node shop/dist/cli.js offsite-sync >/dev/null
  in_bucket_encrypted() { local out; out="$(dcl exec -T shop node shop/dist/cli.js offsite-list)" && [[ -n "$(awk -F'\t' -v n="$1" '$1 == n && $4 == "encrypted"' <<<"$out")" ]]; }
  check "the backup is in the bucket, encrypted" in_bucket_encrypted "$name"
  check "the admin sees the cloud copies" test "$(api /backups | json 'j.data.offsite.configured + "/" + j.data.offsite.encrypted')" == "true/true"
  cloud_on() { local out; out="$(eshop status)" && grep -qE 'Cloud backup: +ναι \(shop-backups\)' <<<"$out"; }
  check "eshop status shows cloud backup on" cloud_on

  # A new server: same settings file as the old one (its secrets key), empty database.
  old_env="$ESHOP_HOME/.env"
  export ESHOP_HOME="$WORK/opt-new"
  export COMPOSE_PROJECT_NAME=eshop-lifecycle-new
  HTTP_PORT=18181
  HTTPS_PORT=18544
  curl -fsS "http://127.0.0.1:$WEB_PORT/releases/latest/download/install-shop.sh" |
    ESHOP_VERSION="$V2" ESHOP_UPDATE_TIME="$UPDATE_TIME" SHOP_DOMAIN="$DOMAIN" SHOP_ADMIN_EMAIL="other@shop.test.local" SHOP_ADMIN_PASSWORD='New-server-pass-1' \
      SHOP_JWT_SECRET="$(grep -E '^SHOP_JWT_SECRET=' "$old_env" | cut -d= -f2- | tr -d "'")" \
      SHOP_SECRETS_KEY="$(grep -E '^SHOP_SECRETS_KEY=' "$old_env" | cut -d= -f2- | tr -d "'")" \
      ESHOP_RELEASES_URL="http://127.0.0.1:$WEB_PORT/releases" HTTP_PORT="$HTTP_PORT" HTTPS_PORT="$HTTPS_PORT" SHOP_TLS='tls internal' \
      ESHOP_NO_OS_SETUP=1 bash -s -- --yes >/dev/null
  check "a new server runs $V2" test "$(health_version)" == "$V2"
  check "it has the secrets key of the old one" test "$(env_val SHOP_SECRETS_KEY)" == "$(grep -E '^SHOP_SECRETS_KEY=' "$old_env" | cut -d= -f2- | tr -d "'")"
  check "and an empty shop (its own administrator, no brands)" test "$(login other@shop.test.local 'New-server-pass-1')/$(brands)" == "200/"
  docker network connect "${COMPOSE_PROJECT_NAME}_default" "$S3_NAME"
  s3_settings
  eshop restart >/dev/null
  eshop offsite-restore >/dev/null
  check "eshop offsite-restore brought the newest copy back" test "$(health_version)" == "$V2"
  check "the old server's administrator signs in" test "$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")" == 200
  check "with all the old server's data" test "$(brands)" == "Lifecycle One,Saved in the cloud"
  (cd "$ESHOP_HOME" && docker compose --env-file .env down -v >/dev/null 2>&1) || true
  export ESHOP_HOME="$WORK/opt"
  export COMPOSE_PROJECT_NAME=eshop-lifecycle-test
  HTTP_PORT=18180
  HTTPS_PORT=18543
  ln -sf "$ESHOP_HOME/eshop" /usr/local/bin/eshop
  # The new server's installation pointed the systemd jobs at itself: back to this one.
  eshop auto-update on "$UPDATE_TIME" >/dev/null
  login "$ADMIN_EMAIL" "$ADMIN_PASSWORD" >/dev/null
fi

step "Manual rollback to $V1"
ESHOP_FORCE=1 eshop rollback
check "running $V1" test "$(health_version)" == "$V1"
check "data intact after the rollback" test "$(login "$ADMIN_EMAIL" "$ADMIN_PASSWORD")/$(brands | cut -d, -f1)" == "200/Lifecycle One"
check "status: rolled back" test "$(status_of lastResult)" == rolled-back
check "the update history has every step" test "$(cut -f4 "$ESHOP_HOME/state/history.tsv" | tr '\n' ' ')" == "updated rolled-back rolled-back "
