#!/usr/bin/env bash
set -euo pipefail
umask 077

install_dir=${VELTIC_INSTALL_DIR:-/opt/veltic}
source_repository=${VELTIC_SOURCE_REPOSITORY:-veltic-dev/veltic}
image_owner=${VELTIC_IMAGE_OWNER:-${source_repository%%/*}}
domain=
email=
version=${VELTIC_VERSION:-}
release_version=v0.1.0
assume_yes=0
temporary=
bundle=
bundle_directory=
tls=

die() { printf 'Veltic installer: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
Usage: sudo bash install.sh [--domain veltic.example.com] [--email admin@example.com]
                            [--yes] [--version vX.Y.Z] [--bundle veltic-bundle.tar]
                            [--tls acme|internal]
--yes requires --email on a new install. Without --domain, the server's public IPv4
address is used with sslip.io (https://1-2-3-4.sslip.io); existing values are reused.
Re-running backs up the current database and /data before updating images.
VELTIC_INSTALL_DIR defaults to /opt/veltic. VELTIC_SOURCE_REPOSITORY and
VELTIC_IMAGE_OWNER select a fork's source and published images.
--bundle installs from a local bundle made by deploy/bundle.sh (deploy files and
images, checksummed) instead of GitHub and the registry; its version wins.
--tls internal uses Caddy's own certificate authority and skips the public DNS
check, for rehearsals on a private network. The default is acme (Let's Encrypt).
USAGE
}
while (($#)); do
  case $1 in
    --domain|--email|--version|--bundle|--tls)
      (($# >= 2)) || die "Missing value after $1"
      case $1 in
        --domain) domain=$2 ;; --email) email=$2 ;; --version) version=$2 ;;
        --bundle) bundle=$(readlink -f -- "$2") || die "Bundle not found: $2" ;;
        --tls) tls=$2 ;;
      esac
      shift 2
      ;;
    --yes) assume_yes=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) die "Unknown argument: $1" ;;
  esac
done
[[ -z "$tls" || "$tls" == acme || "$tls" == internal ]] || die '--tls must be acme or internal.'

if ((EUID != 0)); then
  command -v sudo >/dev/null || die 'Root access or sudo is required.'
  [[ -f "$0" ]] || die 'Download this installer to a file before running it with sudo.'
  declare -a arguments=()
  [[ -z "$domain" ]] || arguments+=(--domain "$domain")
  [[ -z "$email" ]] || arguments+=(--email "$email")
  [[ -z "$version" ]] || arguments+=(--version "$version")
  [[ -z "$bundle" ]] || arguments+=(--bundle "$bundle")
  [[ -z "$tls" ]] || arguments+=(--tls "$tls")
  ((assume_yes == 0)) || arguments+=(--yes)
  exec sudo env VELTIC_INSTALL_DIR="$install_dir" VELTIC_SOURCE_REPOSITORY="$source_repository" VELTIC_IMAGE_OWNER="$image_owner" bash "$0" "${arguments[@]}"
fi

# A bundle is checked and unpacked before anything on the server changes.
if [[ -n "$bundle" ]]; then
  [[ -f "$bundle" ]] || die "Bundle not found: $bundle"
  bundle_directory=$(mktemp -d)
  trap 'rm -rf -- "$bundle_directory"' EXIT
  bundle_entries=$(tar -tf "$bundle") || die 'The bundle is not a readable tar file.'
  [[ "$(LC_ALL=C sort <<<"$bundle_entries" | tr '\n' ' ')" == 'Caddyfile SHA256SUMS docker-compose.yml images.tar.gz install.sh manifest veltic ' ]] \
    || die 'Unexpected bundle contents. Make bundles with deploy/bundle.sh.'
  tar -xf "$bundle" -C "$bundle_directory" --no-same-owner
  (cd "$bundle_directory" && sha256sum --check --strict --quiet SHA256SUMS) || die 'Bundle checksum verification failed.'
  bundle_value() { awk -F= -v key="$1" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "$bundle_directory/manifest"; }
  [[ "$(bundle_value format)" == 1 ]] || die 'Unknown bundle format.'
  bundle_version=$(bundle_value version)
  [[ -z "$version" || "$version" == "$bundle_version" ]] || die "The bundle contains $bundle_version, not $version."
  version=$bundle_version
  image_owner=$(bundle_value owner)
  printf 'Bundle verified: %s (%s)\n' "$version" "$(bundle_value revision)"
fi

[[ "$install_dir" == /* && "$install_dir" != / ]] || die 'VELTIC_INSTALL_DIR must be an absolute non-root directory.'
[[ "$source_repository" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die 'Invalid source repository.'
[[ "$image_owner" =~ ^[a-z0-9][a-z0-9_.-]*$ ]] || die 'Image owner must be a lowercase GHCR owner.'
[[ -f /etc/os-release ]] || die 'Ubuntu or Debian 12+ is required.'
# shellcheck source=/dev/null
. /etc/os-release
case ${ID:-} in
  debian) ((${VERSION_ID%%.*} >= 12)) || die 'Debian 12 or later is required.' ;;
  ubuntu) ((${VERSION_ID%%.*} >= 22)) || die 'Ubuntu 22.04 or later is required.' ;;
  *) die 'This installer supports Ubuntu and Debian. Use deploy/docker-compose.yml on other systems.' ;;
esac

existing=0
if [[ -e "$install_dir" ]]; then
  if [[ -f "$install_dir/.veltic-managed" ]]; then existing=1
  elif [[ -n "$(find "$install_dir" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
    die "Refusing to change non-Veltic files in $install_dir. Choose another VELTIC_INSTALL_DIR."
  fi
fi
env_value() { awk -F= -v key="$1" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "$install_dir/.env"; }
if ((existing)); then
  [[ -f "$install_dir/.env" && -f "$install_dir/docker-compose.yml" ]] || die 'Existing installation is incomplete; restore its .env and compose file first.'
  saved_domain=$(env_value VELTIC_DOMAIN)
  saved_email=$(env_value ACME_EMAIL)
  [[ -z "$domain" || "$domain" == "$saved_domain" ]] || die "This installation uses $saved_domain. Move it to another domain with: sudo $install_dir/veltic set-domain $domain --yes"
  domain=${domain:-$saved_domain}
  domain_source=$(env_value VELTIC_DOMAIN_SOURCE)
  email=${email:-$saved_email}
  version=${version:-$(env_value VELTIC_VERSION)}
  saved_owner=$(env_value VELTIC_IMAGE_OWNER)
  [[ -n "$bundle" ]] || image_owner=${saved_owner:-$image_owner}
  saved_tls=acme
  [[ "$(env_value CADDY_GLOBAL_OPTIONS)" != local_certs ]] || saved_tls=internal
  [[ -z "$tls" || "$tls" == "$saved_tls" ]] || die 'Changing the TLS mode of an installation is not supported by updates.'
  tls=$saved_tls
fi
tls=${tls:-acme}
if [[ -z "$domain" ]] && ((assume_yes == 0)); then
  read -r -p 'Domain (for example veltic.example.com; leave empty to use this server'\''s IP address with sslip.io): ' domain
fi
if [[ -z "$email" ]]; then
  ((assume_yes == 0)) || die '--email is required for a new non-interactive installation.'
  read -r -p 'Email for HTTPS certificate notices: ' email
fi
version=${version:-$release_version}
valid_domain() { [[ ${#1} -le 253 && "$1" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$ ]]; }
[[ -z "$domain" ]] || valid_domain "$domain" || die 'Use a lowercase public DNS name, without https://, a port or a path.'
[[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]] || die 'Enter a valid ACME contact email.'
[[ "$version" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die 'Version must be a published image tag such as v1.2.3.'

if ! command -v curl >/dev/null || ! command -v ss >/dev/null || ! command -v flock >/dev/null; then
  apt-get update
  apt-get install -y ca-certificates curl iproute2 util-linux
fi

check_project_ownership() {
  local containers volumes networks container directory
  if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then return; fi
  containers=$(docker ps -aq --filter label=com.docker.compose.project=veltic)
  volumes=$(docker volume ls -q --filter label=com.docker.compose.project=veltic)
  networks=$(docker network ls -q --filter label=com.docker.compose.project=veltic)
  if ((existing == 0)) && [[ -n "$containers$volumes$networks" ]]; then
    die 'A Docker Compose project named veltic already owns resources. This installer will not adopt or change it. Use its original deployment directory or an isolated server.'
  fi
  for container in $containers; do
    directory=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
    [[ "$directory" == "$(readlink -f -- "$install_dir")" ]] || die "The existing veltic project belongs to $directory, not $install_dir. Refusing to restart it."
  done
}
check_ports() {
  local port ids id project own
  for port in 80 443; do
    own=0
    if command -v docker >/dev/null && docker info >/dev/null 2>&1; then
      ids=$(docker ps --filter "publish=$port" -q)
      for id in $ids; do
        project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}' "$id")
        if ((existing)) && [[ "$project" == 'veltic caddy' ]]; then own=1
        else die "Port $port belongs to another Docker service. Leave it running and use the Coolify path in SELF_HOST.md, or choose a dedicated server."
        fi
      done
    fi
    if [[ -n "$(ss -H -ltn "sport = :$port")" || -n "$(ss -H -lun "sport = :$port")" ]] && ((own == 0)); then
      die "Port $port is in use. This installer will not stop another service. Use the Coolify path in SELF_HOST.md, or choose a dedicated server."
    fi
  done
}
check_project_ownership
check_ports

# Check public IPv4 against the server's observed address, including a fresh
# hostname beneath the preview wildcard. DNS is checked again on every update.
if [[ -z "$domain" || "$tls" != internal ]]; then
  server_ip=$(curl -4fsS --connect-timeout 10 --max-time 20 https://api.ipify.org) || die 'Cannot determine this server public IPv4 address.'
  [[ "$server_ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || die 'Public IPv4 lookup returned an invalid address.'
fi
# Without a domain, previews still need their own hostnames (never a path on the app
# origin), so use sslip.io, which resolves NAME.1-2-3-4.sslip.io to 1.2.3.4.
if [[ -z "$domain" ]]; then
  domain="${server_ip//./-}.sslip.io"
  domain_source=sslip
  valid_domain "$domain" || die "Cannot form a hostname from $server_ip."
  cat <<CHOSEN
No domain given. Using $domain, a public name that resolves to this server's IP address.
  App:      https://$domain
  Previews: https://WORKSPACE.preview.$domain
Trade-offs:
  - Name resolution depends on sslip.io, a free third-party DNS service. If it is down, the app and previews do not resolve.
  - sslip.io is not on the Public Suffix List, so all its users share one Let's Encrypt certificate budget. If Let's Encrypt refuses, Caddy tries ZeroSSL. Each workspace preview needs its own certificate.
  - Browsers treat every sslip.io name as the same site. Veltic's cookies are host-only (__Host-), but use your own domain for a team.
  - The name changes if this server's IP address changes.
Move to your own domain at any time with: sudo $install_dir/veltic set-domain veltic.example.com --yes
CHOSEN
fi
if [[ "$tls" == internal ]]; then
  printf 'TLS uses Caddy'\''s internal certificate authority; the public DNS check is skipped.\n'
else
  preview_probe="veltic-dns-$RANDOM.preview.$domain"
  for hostname in "$domain" "$preview_probe"; do
    addresses=$(getent ahostsv4 "$hostname" | awk '{print $1}' | LC_ALL=C sort -u) || true
    [[ -n "$addresses" ]] || die "DNS is not ready for $hostname. Set A $domain -> $server_ip and wildcard A *.preview.$domain -> $server_ip (DNS only), wait for propagation, then run this command again."
    while IFS= read -r address; do
      [[ "$address" == "$server_ip" ]] || die "DNS $hostname points to $address, but this server is $server_ip. Set A $domain and wildcard A *.preview.$domain to $server_ip. Disable CDN proxying during initial setup."
    done <<<"$addresses"
  done
  printf 'DNS verified: %s and *.preview.%s -> %s\n' "$domain" "$domain" "$server_ip"
fi

if ((assume_yes == 0)); then
  read -r -p "Install/update Veltic in $install_dir for $domain? [y/N] " answer
  [[ "$answer" == y || "$answer" == Y || "$answer" == yes ]] || die 'No changes made.'
fi

configure_docker_repository() {
  local repository_present=0 source
  for source in /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
    [[ -f "$source" ]] || continue
    if awk '/^[^#].*download[.]docker[.]com\/linux\// {found=1} END {exit !found}' "$source"; then repository_present=1; break; fi
  done
  if ((repository_present)); then apt-get update; return; fi
  install -m 0755 -d /etc/apt/keyrings
  [[ ! -e /etc/apt/keyrings/veltic-docker.asc && ! -e /etc/apt/sources.list.d/veltic-docker.sources ]] || die 'Veltic Docker repository files already exist but no usable repository was found; inspect them before retrying.'
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/veltic-docker.asc
  chmod 0644 /etc/apt/keyrings/veltic-docker.asc
  cat > /etc/apt/sources.list.d/veltic-docker.sources <<SOURCES
Types: deb
URIs: https://download.docker.com/linux/$ID
Suites: ${VERSION_CODENAME:?Missing OS codename}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/veltic-docker.asc
SOURCES
  apt-get update
}
if ! command -v docker >/dev/null; then
  for package in containerd runc; do
    if [[ "$(dpkg-query -W -f='${Status}' "$package" 2>/dev/null || true)" == 'install ok installed' ]]; then
      die "The existing $package package may serve another workload. Install Docker explicitly without replacing that runtime, or use a dedicated VPS."
    fi
  done
  configure_docker_repository
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
elif ! docker compose version >/dev/null 2>&1; then
  configure_docker_repository
  apt-get install -y --no-install-recommends docker-compose-plugin
fi
docker info >/dev/null 2>&1 || die 'The existing Docker daemon is unavailable. Start it explicitly, then retry.'
check_project_ownership
check_ports

mkdir -p "$install_dir"
exec 8>"$install_dir/.installer.lock"
flock -n 8 || die 'Another Veltic installer is running.'
temporary=$(mktemp -d)
cleanup() {
  local status=$?
  [[ -z "$temporary" ]] || rm -rf -- "$temporary"
  [[ -z "$bundle_directory" ]] || rm -rf -- "$bundle_directory"
  if ((existing == 0)) && [[ ! -f "$install_dir/.veltic-managed" ]]; then
    rm -f -- "$install_dir/.installer.lock"
    rmdir -- "$install_dir" 2>/dev/null || true
  fi
  exit "$status"
}
trap cleanup EXIT
for file in docker-compose.yml Caddyfile veltic; do
  if [[ -n "$bundle" ]]; then cp -- "$bundle_directory/$file" "$temporary/$file"
  else curl -fsSL --retry 3 "https://raw.githubusercontent.com/$source_repository/$version/deploy/$file" -o "$temporary/$file"
  fi
done
bash -n "$temporary/veltic"

compose() { docker compose --project-name veltic --env-file "$install_dir/.env" -f "$install_dir/docker-compose.yml" "$@"; }
if ((existing)); then
  awk -v version="$version" -v email="$email" -v owner="$image_owner" '
    /^VELTIC_VERSION=/ {$0="VELTIC_VERSION=" version}
    /^VELTIC_IMAGE_OWNER=/ {$0="VELTIC_IMAGE_OWNER=" owner}
    /^ACME_EMAIL=/ {$0="ACME_EMAIL=" email}
    {print}
  ' "$install_dir/.env" >"$temporary/.env"
else
  password=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  cat >"$temporary/.env" <<ENVIRONMENT
VELTIC_DOMAIN=$domain
ACME_EMAIL=$email
POSTGRES_PASSWORD=$password
VELTIC_VERSION=$version
VELTIC_IMAGE_OWNER=$image_owner
ENVIRONMENT
  [[ "${domain_source:-}" != sslip ]] || printf 'VELTIC_DOMAIN_SOURCE=sslip\n' >>"$temporary/.env"
  [[ "$tls" != internal ]] || printf 'CADDY_GLOBAL_OPTIONS=local_certs\n' >>"$temporary/.env"
  # Admission counts light workspaces at SANDBOX_RESERVE_MB, not their whole limit, so a
  # 4 GB server runs two or three. A smaller hard limit keeps one runaway workspace from
  # taking the memory the others and Veltic need.
  memory_mb=$(awk '/^MemTotal:/ {print int($2 / 1024)}' /proc/meminfo)
  if ((memory_mb < 6144)); then
    printf 'SANDBOX_MEMORY_MB=1536\n' >>"$temporary/.env"
    printf 'This server has %s MB of memory: each workspace is limited to 1536 MB.\n' "$memory_mb"
  fi
fi
chmod 0600 "$temporary/.env"
candidate() { docker compose --project-name veltic --env-file "$temporary/.env" -f "$temporary/docker-compose.yml" "$@"; }
# Validate the candidate stack before replacing the installed definition.
candidate config --quiet
if [[ -n "$bundle" ]]; then
  docker load --input "$bundle_directory/images.tar.gz" || die 'Loading the bundle images failed. Existing deployment files and containers were not changed.'
  candidate pull postgres caddy || die 'Image pull failed. Existing deployment files and containers were not changed. Check registry access, then retry.'
else
  candidate pull || die 'Image pull failed. Existing deployment files and containers were not changed. Check registry access and the release tag, then retry.'
fi
if ((existing)); then
  [[ -x "$install_dir/veltic" ]] || die 'Missing backup command; restore the previous deployment files before updating.'
  update_backup="$install_dir/backups/pre-update-$(date -u +%Y%m%dT%H%M%SZ)"
  VELTIC_DIR="$install_dir" "$install_dir/veltic" backup "$update_backup"
  compose stop runner veltic
  cp -- "$install_dir/.env" "$install_dir/.env.previous"
  cp -- "$install_dir/docker-compose.yml" "$install_dir/docker-compose.yml.previous"
  cp -- "$install_dir/Caddyfile" "$install_dir/Caddyfile.previous"
  printf '%s\n' "$update_backup" >"$install_dir/.update-backup"
fi
install -m 0600 "$temporary/.env" "$install_dir/.env"
install -m 0644 "$temporary/docker-compose.yml" "$install_dir/docker-compose.yml"
install -m 0644 "$temporary/Caddyfile" "$install_dir/Caddyfile"
install -m 0755 "$temporary/veltic" "$install_dir/veltic"
printf 'veltic-install-format=1\n' >"$install_dir/.veltic-managed"
if [[ ! -e /usr/local/bin/veltic && ! -L /usr/local/bin/veltic ]]; then
  ln -s "$install_dir/veltic" /usr/local/bin/veltic
fi
compose up -d --wait --wait-timeout 180
ready=0
for ((attempt=0; attempt<90; attempt++)); do
  if compose exec -T veltic node -e 'fetch("http://127.0.0.1:8787/health/ready").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
((ready)) || die "Readiness timed out. Inspect: cd $install_dir && docker compose logs --tail=100 veltic runner caddy"
# Sign-in cookies are Secure and __Host- prefixed, so Veltic is unusable until HTTPS works.
ca_options=()
if [[ "$tls" == internal ]]; then
  compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt >"$temporary/caddy-root.crt" 2>/dev/null </dev/null || true
  ca_options=(--cacert "$temporary/caddy-root.crt")
fi
https=0
for ((attempt=0; attempt<60; attempt++)); do
  if curl -fsS --max-time 10 "${ca_options[@]}" --resolve "$domain:443:127.0.0.1" "https://$domain/health/ready" >/dev/null 2>&1; then https=1; break; fi
  sleep 3
done
if ((https == 0)); then
  cat >&2 <<NOHTTPS

Veltic is running, but no trusted HTTPS certificate was issued for $domain within 3 minutes.
Until it is, Veltic is not usable: sign-in needs Secure cookies, and the phone app, Web Push
and previews need HTTPS. Plain HTTP is not offered as a fallback.
Caddy keeps retrying. Read why: cd $install_dir && sudo docker compose logs --tail=50 caddy
Common causes: ports 80/443 blocked by a firewall, DNS not pointing here, a contact email
the certificate authority rejects (it must be a real public domain), or certificate
authority rate limits$( [[ "${domain_source:-}" == sslip ]] && printf ' on the shared sslip.io name. Using your own domain avoids those: sudo %s set-domain veltic.example.com --yes' "$install_dir/veltic" ).
NOHTTPS
  exit 2
fi
if [[ "$tls" == internal ]]; then printf 'HTTPS verified: https://%s uses a certificate from Caddy'\''s internal CA (not trusted by browsers).\n' "$domain"
else printf 'HTTPS verified: https://%s has a publicly trusted certificate.\n' "$domain"
fi
if ((existing)); then
  # The first install finished setup; an update has no setup code to show.
  printf '\nVeltic is ready: %s is running. Open https://%s\n' "$version" "$domain"
else
  printf '\nVeltic is ready. Open https://%s/setup\n' "$domain"
  printf 'Read the one-time setup code on this server:\n  cd %q && sudo docker compose logs veltic | grep '\''enter this code'\'' | tail -1\n' "$install_dir"
fi
printf 'Health: curl -fsS https://%s/health/ready\nBackups: sudo %q backup\n' "$domain" "$install_dir/veltic"
[[ ! -f "$install_dir/.update-backup" ]] || ((existing == 0)) \
  || printf 'Roll back to the previous version and its pre-update backup: sudo %q rollback --yes\n' "$install_dir/veltic"
