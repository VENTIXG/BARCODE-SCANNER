#!/usr/bin/env bash
# E-shop: server installer.
# For a new cloud server (VPS) with Ubuntu 22.04/24.04 or Debian 12/13, x86_64 or arm64,
# with 2 GB of memory or more. The shop gets its own server: it is public, the warehouse is not.
#
# On the server, as root (SSH):
#   curl -fsSL https://github.com/ventixg/barcode-scanner/releases/latest/download/install-shop.sh | sudo bash
#
# Without questions, e.g. as "user data" (cloud-init) when the server is created:
#   #!/bin/bash
#   curl -fsSL https://github.com/ventixg/barcode-scanner/releases/latest/download/install-shop.sh | SHOP_DOMAIN=example.gr SHOP_ADMIN_EMAIL=owner@example.gr bash -s -- --yes
#
# Settings (environment variables):
#   SHOP_DOMAIN            address of the shop; its DNS A record must point to this server
#   SHOP_ADMIN_EMAIL       e-mail of the first administrator (signs in at https://<domain>/admin)
#   SHOP_ADMIN_PASSWORD    their password (12+ characters); generated when empty
#   SHOP_REDIRECT_DOMAINS  other names sent to SHOP_DOMAIN, comma separated (default: www.<domain>
#                          when its DNS already points here)
#   TZ                     time zone (default Europe/Athens)
#   ESHOP_UPDATE_TIME      time of the nightly automatic update (default 04:00)
#   ESHOP_VERSION          install this version instead of the newest
#   SHOP_JWT_SECRET, SHOP_SECRETS_KEY
#                          only when moving a shop to a new server: the old server's values (its
#                          .env), so the secrets stored in the restored data stay readable
# Options:
#   --yes                  no questions
#
# What it does: installs Docker, the shop with its own PostgreSQL and HTTPS (Caddy + Let's
# Encrypt); daily backups; nightly automatic updates with backup and rollback; a check every
# 5 minutes that restarts the shop if needed; automatic security updates of the operating system.
# Running it again repairs the installation and updates it. Data and settings are kept.
set -Eeuo pipefail
umask 022

export ESHOP_HOME="${ESHOP_HOME:-/opt/warehouse-shop}"
RELEASES_URL="${ESHOP_RELEASES_URL:-https://github.com/ventixg/barcode-scanner/releases}"
ENV_FILE="$ESHOP_HOME/.env"
YES=0

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
say() { printf '%s\n' "$*"; }
warn() { printf '\033[33mΠΡΟΣΟΧΗ:\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[31mΣΦΑΛΜΑ:\033[0m %s\n' "$*" >&2
  exit 1
}
has_tty() { [[ $YES -eq 0 ]] && (exec </dev/tty) 2>/dev/null; }
ask() { # PROMPT [default] -> REPLY
  REPLY=""
  if has_tty; then read -r -p "$1${2:+ [$2]}: " REPLY </dev/tty || true; fi
  REPLY="${REPLY:-${2:-}}"
}
env_get() {
  local v
  v="$(grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -n1 | cut -d= -f2-)" || true
  [[ "$v" == \'*\' || "$v" == \"*\" ]] && v="${v:1:${#v}-2}"
  printf '%s' "$v"
}
random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
random_password() {
  local alphabet='abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789' out='' i
  while :; do
    out=''
    for i in $(seq 1 16); do
      out+="${alphabet:$(($(od -An -N2 -tu2 /dev/urandom | tr -d ' ') % ${#alphabet})):1}"
      ((i % 4 == 0 && i < 16)) && out+='-'
    done
    # The shop wants letters and digits in a password.
    [[ "$out" =~ [0-9] && "$out" =~ [A-Za-z] ]] && break
  done
  printf '%s' "$out"
}
clean_domain() { # "https://Example.gr/x" -> "example.gr"
  local d="${1#http://}"
  d="${d#https://}"
  d="${d%%/*}"
  printf '%s' "${d,,}"
}
valid_domain() { [[ "$1" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; }
first_ip() { getent ahostsv4 "$1" 2>/dev/null | awk 'NR==1 {print $1}' || true; }

# Everything runs inside main(): bash reads the whole file before running it, so nothing
# (docker, apt) can swallow the rest of the script from stdin when it is piped from curl.
main() {
  local arg
  for arg in "$@"; do
    case "$arg" in
      --yes | -y) YES=1 ;;
      *)
        echo "Άγνωστη επιλογή: $arg" >&2
        exit 2
        ;;
    esac
  done

  [[ $EUID -eq 0 ]] || die "Τρέξτε τον εγκαταστάτη ως root: ... | sudo bash"

  bold "E-shop: εγκατάσταση server"

  # ---- Operating system and Docker -----------------------------------------------------------

  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    case "${ID:-}" in
      ubuntu | debian) ;;
      *) warn "Δοκιμασμένο σε Ubuntu και Debian. Συνεχίζω σε ${PRETTY_NAME:-άγνωστο σύστημα}." ;;
    esac
  fi
  case "$(uname -m)" in x86_64 | amd64 | aarch64 | arm64) ;; *) die "Υποστηρίζονται μόνο x86_64 και arm64 servers." ;; esac

  if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    missing=()
    for cmd in curl tar gzip flock sha256sum; do command -v "$cmd" >/dev/null || missing+=("$cmd"); done
    if ((${#missing[@]})); then
      say "Εγκατάσταση βασικών εργαλείων…"
      apt-get update -qq
      apt-get install -y -qq curl ca-certificates tar gzip util-linux coreutils >/dev/null
    fi
  fi

  if ! command -v docker >/dev/null; then
    say "Εγκατάσταση Docker…"
    curl -fsSL https://get.docker.com | sh >/dev/null || die "Η εγκατάσταση του Docker απέτυχε."
  fi
  if command -v systemctl >/dev/null && [[ -d /run/systemd/system ]]; then
    systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  docker info >/dev/null 2>&1 || die "Το Docker δεν τρέχει."
  docker compose version >/dev/null 2>&1 || die "Λείπει το Docker Compose (docker compose). Εγκαταστήστε το docker-compose-plugin."

  # ---- Settings -----------------------------------------------------------------------------

  mkdir -p "$ESHOP_HOME"
  chmod 755 "$ESHOP_HOME"
  FRESH=1
  [[ -f "$ENV_FILE" ]] && FRESH=0
  GENERATED_PASSWORD=0

  if ((FRESH)); then
    if [[ -z "${SHOP_DOMAIN:-}" ]]; then
      say ""
      say "Το κατάστημα χρειάζεται μια διεύθυνση (domain), π.χ. katastima.gr."
      say "Στον πάροχο του domain φτιάξτε μια εγγραφή DNS τύπου A που δείχνει στη διεύθυνση IP αυτού του server"
      say "(και μία για το www, αν τη θέλετε)."
      ask "Διεύθυνση (domain)"
      SHOP_DOMAIN="$REPLY"
    fi
    SHOP_DOMAIN="$(clean_domain "$SHOP_DOMAIN")"
    [[ -n "$SHOP_DOMAIN" ]] || die "Χρειάζεται SHOP_DOMAIN, η διεύθυνση του καταστήματος."
    valid_domain "$SHOP_DOMAIN" || die "Μη έγκυρο domain: $SHOP_DOMAIN"

    if [[ -z "${SHOP_ADMIN_EMAIL:-}" ]]; then
      ask "E-mail του διαχειριστή (σύνδεση στο https://$SHOP_DOMAIN/admin)"
      SHOP_ADMIN_EMAIL="$REPLY"
    fi
    SHOP_ADMIN_EMAIL="${SHOP_ADMIN_EMAIL,,}"
    [[ "$SHOP_ADMIN_EMAIL" =~ ^[^@[:space:]\']+@[^@[:space:]\']+\.[^@[:space:]\']+$ ]] || die "Χρειάζεται SHOP_ADMIN_EMAIL, ένα έγκυρο e-mail του διαχειριστή."

    if [[ -z "${SHOP_ADMIN_PASSWORD:-}" ]]; then
      SHOP_ADMIN_PASSWORD="$(random_password)"
      GENERATED_PASSWORD=1
    fi
    ((${#SHOP_ADMIN_PASSWORD} >= 12)) || die "Το SHOP_ADMIN_PASSWORD πρέπει να έχει τουλάχιστον 12 χαρακτήρες."
    [[ "$SHOP_ADMIN_PASSWORD" =~ [0-9] && "$SHOP_ADMIN_PASSWORD" =~ [[:alpha:]] ]] || die "Το SHOP_ADMIN_PASSWORD πρέπει να έχει γράμματα και αριθμούς."
    case "$SHOP_ADMIN_PASSWORD" in
      'Katastima-Kodikos-2026' | 'ΔΙΚΟΣ-ΣΑΣ' | 'a long password') die "Το SHOP_ADMIN_PASSWORD είναι το παράδειγμα των οδηγιών: βάλτε δικό σας κωδικό." ;;
    esac
    [[ "$SHOP_ADMIN_PASSWORD" != *"'"* ]] || die "Το SHOP_ADMIN_PASSWORD δεν μπορεί να περιέχει το σύμβολο '"

    # www.<domain> as well, when its DNS already points where the domain does.
    if [[ -z "${SHOP_REDIRECT_DOMAINS+x}" ]]; then
      SHOP_REDIRECT_DOMAINS=""
      if [[ "$SHOP_DOMAIN" != www.* ]]; then
        main_ip="$(first_ip "$SHOP_DOMAIN")"
        www_ip="$(first_ip "www.$SHOP_DOMAIN")"
        [[ -n "$main_ip" && "$www_ip" == "$main_ip" ]] && SHOP_REDIRECT_DOMAINS="www.$SHOP_DOMAIN"
      fi
    fi
    redirects=""
    if [[ -n "$SHOP_REDIRECT_DOMAINS" ]]; then
      IFS=',' read -ra names <<<"$SHOP_REDIRECT_DOMAINS"
      for d in "${names[@]}"; do
        d="$(clean_domain "${d// /}")"
        [[ -n "$d" ]] || continue
        valid_domain "$d" || die "Μη έγκυρο domain στο SHOP_REDIRECT_DOMAINS: $d"
        redirects+="${redirects:+, }$d"
      done
    fi

    # Ports 80 and 443 must be free (another web server, or the warehouse app on this server).
    if command -v ss >/dev/null; then
      for p in "${HTTP_PORT:-80}" "${HTTPS_PORT:-443}"; do
        if [[ -n "$(ss -Hltn "sport = :$p" 2>/dev/null)" ]]; then
          die "Η θύρα $p χρησιμοποιείται ήδη από άλλο πρόγραμμα (π.χ. web server ή την εφαρμογή αποθήκης). Το κατάστημα χρειάζεται δικό του server."
        fi
      done
    fi

    public_url="https://$SHOP_DOMAIN"
    [[ -n "${HTTPS_PORT:-}" && "${HTTPS_PORT:-}" != 443 ]] && public_url="$public_url:$HTTPS_PORT"
    {
      echo "# E-shop settings. Change with care; apply with: sudo eshop restart"
      echo "# Other settings of the shop (mail server, payments): shop/.env.example in the source; most are set in the admin."
      echo "SHOP_DOMAIN='$SHOP_DOMAIN'"
      echo "SHOP_PUBLIC_URL='$public_url'"
      [[ -n "$redirects" ]] && echo "SHOP_REDIRECT_DOMAINS='$redirects'"
      # Password of the PostgreSQL database (its own container, never reachable from outside).
      echo "SHOP_DB_PASSWORD='$(random_hex 32)'"
      echo "SHOP_JWT_SECRET='${SHOP_JWT_SECRET:-$(random_hex 48)}'"
      # Key of the secrets entered in the admin (stored encrypted). Keep a copy of this file off the server.
      echo "SHOP_SECRETS_KEY='${SHOP_SECRETS_KEY:-$(random_hex 32)}'"
      echo "SHOP_ADMIN_EMAIL='$SHOP_ADMIN_EMAIL'"
      echo "SHOP_ADMIN_PASSWORD='$SHOP_ADMIN_PASSWORD'"
      echo "SHOP_BACKUP_KEEP='14'"
      echo "TZ='${TZ:-Europe/Athens}'"
      echo "ESHOP_AUTO_UPDATE='true'"
      echo "ESHOP_UPDATE_TIME='${ESHOP_UPDATE_TIME:-04:00}'"
      # Optional settings (tests, or ports already taken by another program).
      for key in ESHOP_RELEASES_URL HTTP_PORT HTTPS_PORT SHOP_TLS COMPOSE_PROJECT_NAME; do
        if [[ -n "${!key:-}" ]]; then echo "$key='${!key}'"; fi
      done
    } >"$ENV_FILE"
    chmod 600 "$ENV_FILE"
  else
    say "Βρέθηκε υπάρχουσα εγκατάσταση στο $ESHOP_HOME: τα δεδομένα και οι ρυθμίσεις διατηρούνται."
    SHOP_DOMAIN="$(env_get SHOP_DOMAIN)"
    if [[ -z "${ESHOP_RELEASES_URL:-}" && -n "$(env_get ESHOP_RELEASES_URL)" ]]; then
      RELEASES_URL="$(env_get ESHOP_RELEASES_URL)"
    fi
  fi

  # ---- DNS check ----------------------------------------------------------------------------

  public_ip="$(curl -fsS4 --max-time 10 https://api.ipify.org 2>/dev/null || curl -fsS4 --max-time 10 https://ifconfig.me 2>/dev/null || true)"
  dns_ip="$(first_ip "$SHOP_DOMAIN")"
  if [[ -z "$dns_ip" ]]; then
    warn "Το $SHOP_DOMAIN δεν έχει ακόμα εγγραφή DNS. Φτιάξτε εγγραφή A → ${public_ip:-IP του server}. Το HTTPS θα ενεργοποιηθεί μόλις ισχύσει (συνήθως σε λίγα λεπτά)."
  elif [[ -n "$public_ip" && "$dns_ip" != "$public_ip" ]]; then
    warn "Το $SHOP_DOMAIN δείχνει στο $dns_ip, ενώ αυτός ο server είναι $public_ip. Διορθώστε την εγγραφή A. Το HTTPS θα ενεργοποιηθεί μόλις ισχύσει."
  else
    say "DNS: το $SHOP_DOMAIN δείχνει σε αυτόν τον server ($dns_ip)."
  fi

  # ---- Download and start -------------------------------------------------------------------

  version="${ESHOP_VERSION:-}"
  if ((!FRESH)) && [[ -z "$version" ]]; then
    version="$(env_get ESHOP_VERSION)"
  fi
  if [[ -z "$version" ]]; then
    version="$(curl -fsSL --retry 3 --max-time 30 "$RELEASES_URL/latest/download/VERSION" | tr -d '[:space:]')" ||
      die "Δεν βρέθηκε η τελευταία έκδοση στο $RELEASES_URL"
  fi
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Μη έγκυρη έκδοση: $version"
  bold "Έκδοση $version"

  dir="$ESHOP_HOME/releases/$version"
  mkdir -p "$dir"
  base="$RELEASES_URL/download/v$version"
  curl -fsSL --retry 3 --max-time 60 -o "$dir/SHA256SUMS" "$base/SHA256SUMS" || die "Η λήψη από $base απέτυχε."
  grep -qE ' \*?shop-server\.tar\.gz$' "$dir/SHA256SUMS" || die "Η έκδοση $version δεν περιέχει το e-shop (από την 1.7.0 και μετά)."
  curl -fsSL --retry 3 --max-time 300 -o "$dir/shop-server.tar.gz" "$base/shop-server.tar.gz" || die "Η λήψη από $base απέτυχε."
  (cd "$dir" && grep -E ' \*?shop-server\.tar\.gz$' SHA256SUMS | sha256sum -c --status) || die "Ο έλεγχος SHA-256 του shop-server.tar.gz απέτυχε."
  tmp="$(mktemp -d)"
  tar -xzf "$dir/shop-server.tar.gz" -C "$tmp" eshop
  install -m 755 "$tmp/eshop" "$ESHOP_HOME/eshop"
  rm -rf "$tmp"
  ln -sf "$ESHOP_HOME/eshop" /usr/local/bin/eshop
  grep -q '^ESHOP_VERSION=' "$ENV_FILE" || echo "ESHOP_VERSION='$version'" >>"$ENV_FILE"

  "$ESHOP_HOME/eshop" bootstrap "$version"

  if ((FRESH)); then
    # The password is needed only to create the first administrator; it now lives (hashed) in the
    # database. The shop is recreated so its container no longer has it either.
    sed -i "s/^SHOP_ADMIN_PASSWORD=.*/SHOP_ADMIN_PASSWORD=''/" "$ENV_FILE"
    "$ESHOP_HOME/eshop" restart >/dev/null || warn "Το κατάστημα δεν απάντησε μετά την επανεκκίνηση: sudo eshop logs"
  else
    # An existing installation also moves to the newest version.
    "$ESHOP_HOME/eshop" update || warn "Η ενημέρωση στη νεότερη έκδοση δεν έγινε (δείτε παραπάνω)."
  fi

  # ---- Operating system: security updates, swap, firewall ------------------------------------

  if [[ "${ESHOP_NO_OS_SETUP:-0}" != 1 ]] && command -v timedatectl >/dev/null; then
    # Server clock in the business's time zone: nightly jobs then really run at night.
    tz="$(env_get TZ)"
    if [[ -n "$tz" && -f "/usr/share/zoneinfo/$tz" ]] && timedatectl set-timezone "$tz" 2>/dev/null; then
      say "Ζώνη ώρας του server: $tz"
    fi
  fi

  if [[ "${ESHOP_NO_OS_SETUP:-0}" != 1 ]] && command -v apt-get >/dev/null; then
    say "Αυτόματες ενημερώσεις ασφαλείας του λειτουργικού…"
    apt-get install -y -qq unattended-upgrades >/dev/null 2>&1 || true
    cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
    cat >/etc/apt/apt.conf.d/52warehouse-shop <<'EOF'
// E-shop: restart at night when a security update needs it (the shop starts by itself).
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:45";
EOF
    # Small servers: 2 GB swap so updates and image processing never run out of memory.
    mem_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
    if ((mem_mb < 2000)) && ! swapon --show | grep -q . && [[ ! -e /swapfile ]]; then
      say "Δημιουργία swap 2 GB (λίγη μνήμη RAM: ${mem_mb} MB)…"
      (fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none) &&
        chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile &&
        echo '/swapfile none swap sw 0 0' >>/etc/fstab || warn "Το swap δεν δημιουργήθηκε."
    fi
    if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q 'Status: active'; then
      ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && ufw allow 443/udp >/dev/null
      say "Firewall (ufw): άνοιξαν οι θύρες 80 και 443."
    fi
  fi

  # ---- HTTPS check ---------------------------------------------------------------------------

  url="https://$SHOP_DOMAIN"
  port="$(env_get HTTPS_PORT)"
  [[ -n "$port" && "$port" != 443 ]] && url="$url:$port"
  say "Έλεγχος HTTPS (έκδοση πιστοποιητικού, έως 1 λεπτό)…"
  ok=0
  for _ in $(seq 1 20); do
    if curl -fsS -o /dev/null --max-time 5 --noproxy "*" $([[ -n "$(env_get SHOP_TLS)" ]] && echo -k) --resolve "$SHOP_DOMAIN:${port:-443}:127.0.0.1" "$url/health" 2>/dev/null; then
      ok=1
      break
    fi
    sleep 3
  done
  if ((ok)); then
    say "HTTPS: λειτουργεί."
  else
    warn "Το HTTPS δεν απάντησε ακόμα. Συνήθως σημαίνει ότι το DNS δεν δείχνει ακόμα εδώ ή ότι ο πάροχος κλείνει τις θύρες 80/443 (firewall στον πίνακα ελέγχου του παρόχου). Το κατάστημα ξαναδοκιμάζει μόνο του."
  fi

  if ((FRESH)) && has_tty; then
    ask "Ρύθμιση αντιγράφων ασφαλείας σε cloud storage τώρα; (ν/ο)" "ο"
    if [[ "$REPLY" =~ ^[νΝyY] ]]; then
      "$ESHOP_HOME/eshop" offsite || warn "Μπορείτε να το ξαναδοκιμάσετε με: sudo eshop offsite"
    fi
  fi

  say ""
  bold "Η εγκατάσταση ολοκληρώθηκε."
  say "  Κατάστημα:      $url"
  say "  Διαχείριση:     $url/admin"
  if ((FRESH)); then
    say "  Χρήστης:        $SHOP_ADMIN_EMAIL"
    if ((GENERATED_PASSWORD)); then
      bold "  Κωδικός:        $SHOP_ADMIN_PASSWORD"
      say "  Σημειώστε τον κωδικό τώρα: δεν εμφανίζεται ξανά (νέος κωδικός: sudo eshop reset-password $SHOP_ADMIN_EMAIL)."
    else
      say "  Κωδικός:        αυτός που δώσατε στο SHOP_ADMIN_PASSWORD"
    fi
    [[ -n "$(env_get SHOP_REDIRECT_DOMAINS)" ]] && say "  Επίσης:         $(env_get SHOP_REDIRECT_DOMAINS) → $url"
  fi
  say ""
  say "  Επόμενα βήματα: στη διαχείριση, Συγχρονισμός αποθήκης → Νέο κλειδί, και στην εφαρμογή της αποθήκης"
  say "  Ρυθμίσεις → E-shop: διεύθυνση $url και το κλειδί. Μετά: προϊόντα, πληρωμές, αποστολές, Εμφάνιση."
  say "  Κρατήστε ένα αντίγραφο του $ENV_FILE εκτός server (χρειάζεται για μεταφορά σε νέο server)."
  say "  Αυτόματα: backup κάθε μέρα, ενημέρωση κάθε βράδυ στις $(env_get ESHOP_UPDATE_TIME) με backup και επιστροφή αν κάτι πάει στραβά."
  say "  Εντολές:        sudo eshop status | update | rollback | backup | restore | reset-password | offsite | logs"
}

main "$@"
