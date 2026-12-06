#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
scripts=(install.sh deploy/veltic deploy/check.sh deploy/smoke.sh deploy/bundle.sh deploy/verify-gates.sh deploy/gates/local-vm.sh)
bash -n "${scripts[@]}"
node --check deploy/gates/flow.mjs
if command -v shellcheck >/dev/null; then
  shellcheck "${scripts[@]}"
else
  printf 'SKIP shellcheck: executable is not installed.\n'
fi
node --test deploy/test/*.test.mjs
if docker compose version >/dev/null 2>&1; then
  VELTIC_DOMAIN=veltic.example.test ACME_EMAIL=admin@example.test POSTGRES_PASSWORD=static-validation-only \
    docker compose -f deploy/docker-compose.yml config --quiet
  SERVICE_FQDN_VELTIC=veltic.example.test SERVICE_URL_VELTIC_8787=https://veltic.example.test \
    SERVICE_PASSWORD_POSTGRES=static-validation-only COOLIFY_RESOURCE_UUID=static-test-network API_TRUSTED_PROXIES=172.18.0.0/16 \
    docker compose -f deploy/coolify/docker-compose.yml config --quiet
else
  printf 'SKIP docker compose config: Compose plugin is not installed.\n'
fi
