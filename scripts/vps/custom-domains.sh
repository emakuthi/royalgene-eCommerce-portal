#!/usr/bin/env bash
# Serves RoyalTrack workspaces' custom domains from the VPS nginx. Runs as root
# every few minutes (royaltrack-custom-domains.timer). For each domain saved on
# a workspace (Organization.customDomain):
#   - once the domain reaches this server, it issues a Let's Encrypt
#     certificate (webroot), adds an nginx site that proxies to the portal,
#     and marks the domain 'verified' (the portal routes only verified domains);
#   - a domain already served by a hand-written nginx site is just marked verified.
# Sites and certificates of domains no workspace uses any more are removed.
# The portal shows customers their DNS records and checks them (src/lib/domains.server.ts).
#
# Online stores' own domains (Organization.storeDomain, for workspaces whose
# store is on) get the same treatment, proxied to the storefront instead: the
# domain and, once it also reaches this server, its www. name. Their sites are
# store-<domain>.conf. Stores at <slug>.store.royalgenegroup.co.ke are served by
# the static site in storefront-stores.nginx with a wildcard certificate.
#
# Install (as root on the VPS):
#   install -m 755 custom-domains.sh /usr/local/bin/royaltrack-custom-domains
#   install -m 644 royaltrack-custom-domains.service royaltrack-custom-domains.timer /etc/systemd/system/
#   royaltrack-custom-domains --setup && systemctl daemon-reload && systemctl enable --now royaltrack-custom-domains.timer
set -euo pipefail

PORTAL_UPSTREAM=${PORTAL_UPSTREAM:-http://127.0.0.1:3102}
STOREFRONT_UPSTREAM=${STOREFRONT_UPSTREAM:-http://127.0.0.1:3101}
DB_CONTAINER=${DB_CONTAINER:-supabase-db}
WEBROOT=/var/www/royaltrack-acme
SITES=/etc/nginx/royaltrack-custom-domains
MAIN_SITE=/etc/nginx/sites-enabled/royaltrack-custom-domains
STATE=/var/lib/royaltrack-custom-domains
LOG=/var/log/royaltrack-custom-domains.log
CHECK_FILE=royaltrack-domain-check
CHECK_BODY=royaltrack-ok
RETRY_AFTER=3600 # seconds to wait after a failed certificate request (Let's Encrypt rate-limits failures)

log() { echo "$(date -u +%FT%TZ) $*" >>"$LOG"; }
sql() { docker exec -i "$DB_CONTAINER" psql -U postgres -tA -v ON_ERROR_STOP=1 -c "$1"; }

setup() {
  mkdir -p "$WEBROOT/.well-known/acme-challenge" "$SITES" "$STATE"
  printf '%s' "$CHECK_BODY" >"$WEBROOT/.well-known/acme-challenge/$CHECK_FILE"
  if [ ! -f "$MAIN_SITE" ]; then
    cat >"$MAIN_SITE" <<EOF
# RoyalTrack custom domains (managed by /usr/local/bin/royaltrack-custom-domains).
# Port 80 for any host no other site claims: certificate challenges and the
# portal's domain check, everything else is sent to HTTPS.
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
    location ^~ /.well-known/acme-challenge/ {
        root $WEBROOT;
        default_type text/plain;
    }
    location / {
        return 301 https://\$host\$request_uri;
    }
}
include $SITES/*.conf;
EOF
    nginx -t && systemctl reload nginx
  fi
}

# write_site <file name> <cert name> <upstream> <server names...>
write_site() {
  local file=$1 cert=$2 upstream=$3
  shift 3
  cat >"$SITES/$file.conf" <<EOF
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name $*;
    ssl_certificate     /etc/letsencrypt/live/$cert/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$cert/privkey.pem;
    client_max_body_size 100m;
    location / {
        proxy_pass $upstream;
        proxy_http_version 1.1;
        proxy_read_timeout 120s;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$connection_upgrade;
    }
}
EOF
}

mark_verified() {
  sql "UPDATE \"Organization\" SET \"customDomainStatus\" = 'verified', \"updatedAt\" = now()
       WHERE \"customDomain\" = '$1' AND \"customDomainStatus\" IS DISTINCT FROM 'verified'" >/dev/null
}

# The domain reaches this server: nginx's check file answers on it over plain HTTP.
# Its address comes from a public resolver, because the VPS's own one can keep a
# domain's old address (or "no such name") for up to a day after its nameservers move.
reaches() {
  local ip
  ip=$(dig +short A "$1" @1.1.1.1 2>/dev/null | grep -E '^[0-9.]+$' | tail -1)
  [ "$(curl -s --max-time 10 ${ip:+--resolve "$1:80:$ip"} "http://$1/.well-known/acme-challenge/$CHECK_FILE" || true)" = "$CHECK_BODY" ]
}

valid_host() {
  [[ $1 =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]
}

# A site someone wrote by hand (not one of ours) already serves this domain.
served_by_hand() {
  grep -rqsE "server_name[^;]*[[:space:]]$(printf '%s' "$1" | sed 's/\./\\./g')([[:space:]]|;)" /etc/nginx/sites-enabled/ --exclude="$(basename "$MAIN_SITE")"
}

setup
if [ "${1:-}" = "--setup" ]; then exit 0; fi

domains=$(sql 'SELECT "customDomain" FROM "Organization" WHERE "customDomain" IS NOT NULL AND "deletedAt" IS NULL')
reload=0

for d in $domains; do
  # Only plain hostnames reach the shell and the nginx config.
  valid_host "$d" || { log "skip invalid $d"; continue; }

  if [ -f "$SITES/$d.conf" ] || served_by_hand "$d"; then
    mark_verified "$d"
    continue
  fi
  if [ -f "$STATE/$d.failed" ] && [ $(( $(date +%s) - $(stat -c %Y "$STATE/$d.failed") )) -lt $RETRY_AFTER ]; then
    continue
  fi
  # Ask Let's Encrypt only once the domain reaches this server.
  reaches "$d" || continue

  if certbot certonly --webroot -w "$WEBROOT" -d "$d" --cert-name "rt-$d" --non-interactive --agree-tos \
       --keep-until-expiring --deploy-hook 'systemctl reload nginx' >>"$LOG" 2>&1; then
    write_site "$d" "rt-$d" "$PORTAL_UPSTREAM" "$d"
    if nginx -t >>"$LOG" 2>&1; then
      reload=1
      mark_verified "$d"
      rm -f "$STATE/$d.failed"
      log "live $d"
    else
      rm -f "$SITES/$d.conf"
      log "nginx rejected the site for $d"
    fi
  else
    touch "$STATE/$d.failed"
    log "certificate failed for $d (retry in ${RETRY_AFTER}s)"
  fi
done

# Online stores' own domains, proxied to the storefront.
store_domains=$(sql 'SELECT "storeDomain" FROM "Organization" WHERE "storeDomain" IS NOT NULL AND "storeEnabled" AND "deletedAt" IS NULL')

for d in $store_domains; do
  valid_host "$d" || { log "skip invalid store domain $d"; continue; }
  served_by_hand "$d" && continue
  if [ -f "$STATE/store-$d.failed" ] && [ $(( $(date +%s) - $(stat -c %Y "$STATE/store-$d.failed") )) -lt $RETRY_AFTER ]; then
    continue
  fi
  # The names that reach us now: the domain, and its www. once that points here too.
  hosts=""
  reaches "$d" && hosts="$d"
  reaches "www.$d" && hosts="$hosts www.$d"
  hosts=${hosts# }
  [ -n "$hosts" ] || continue
  # Already serving exactly these names.
  [ -f "$SITES/store-$d.conf" ] && [ "$(cat "$STATE/store-$d.hosts" 2>/dev/null)" = "$hosts" ] && continue

  args=()
  for h in $hosts; do args+=(-d "$h"); done
  if certbot certonly --webroot -w "$WEBROOT" "${args[@]}" --cert-name "rt-store-$d" --non-interactive --agree-tos \
       --expand --keep-until-expiring --deploy-hook 'systemctl reload nginx' >>"$LOG" 2>&1; then
    write_site "store-$d" "rt-store-$d" "$STOREFRONT_UPSTREAM" $hosts
    if nginx -t >>"$LOG" 2>&1; then
      reload=1
      printf '%s' "$hosts" >"$STATE/store-$d.hosts"
      rm -f "$STATE/store-$d.failed"
      log "store live $hosts"
    else
      rm -f "$SITES/store-$d.conf"
      log "nginx rejected the store site for $d"
    fi
  else
    touch "$STATE/store-$d.failed"
    log "store certificate failed for $d (retry in ${RETRY_AFTER}s)"
  fi
done

# Remove what no workspace uses any more.
for conf in "$SITES"/*.conf; do
  [ -e "$conf" ] || continue
  d=$(basename "$conf" .conf)
  if [[ $d == store-* ]]; then
    sd=${d#store-}
    if ! grep -qxF "$sd" <<<"$store_domains"; then
      rm -f "$conf" "$STATE/$d.hosts"
      certbot delete --cert-name "rt-$d" --non-interactive >>"$LOG" 2>&1 || true
      reload=1
      log "removed store $sd"
    fi
    continue
  fi
  if ! grep -qxF "$d" <<<"$domains"; then
    rm -f "$conf"
    certbot delete --cert-name "rt-$d" --non-interactive >>"$LOG" 2>&1 || true
    reload=1
    log "removed $d"
  fi
done

if [ "$reload" = 1 ]; then
  nginx -t >>"$LOG" 2>&1 && systemctl reload nginx
fi
