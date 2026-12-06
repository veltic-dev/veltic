#!/usr/bin/env bash
set -euo pipefail

[[ "${SELFHOST_IT:-}" == 1 ]] || { printf 'Docker-dependent: set SELFHOST_IT=1 on an isolated test machine.\n'; exit 0; }
domain=${1:?Usage: SELFHOST_IT=1 deploy/smoke.sh veltic.example.com}
install_dir=${VELTIC_DIR:-/opt/veltic}
[[ -f "$install_dir/.veltic-managed" ]] || { printf 'No installer-managed stack at %s\n' "$install_dir" >&2; exit 1; }
compose() { docker compose --project-name veltic --env-file "$install_dir/.env" -f "$install_dir/docker-compose.yml" "$@"; }
compose config --quiet
compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
curl --fail --silent --show-error "https://$domain/health/ready"
curl --fail --silent --show-error "https://$domain/setup" >/dev/null
# Caddy answers /internal/* with 404 itself, so probe the outcome instead: no certificate for an unknown preview host.
if curl --silent --output /dev/null --max-time 20 "https://unknown-$RANDOM.preview.$domain/"; then
  printf 'An unknown preview hostname must not get a certificate.\n' >&2
  exit 1
fi
compose logs --tail=100 runner
printf '\nHTTP, TLS, Caddy and unknown-preview checks passed.\n'
printf 'Finish the release gate in SELF_HOST.md: two-owner agent isolation, allowed/denied egress, authenticated HTTPS preview, runner revocation, phone sign-in, and clean restore.\n'
