#!/usr/bin/env bash
# Build the app, runner and sandbox images from a Git revision and pack them with
# the deploy kit into one checksummed file that install.sh --bundle accepts.
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
ref=HEAD
owner=veltic-dev
version=
output=
keep_images=0

die() { printf 'bundle: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
Usage: deploy/bundle.sh [--ref GIT_REF] [--version TAG] [--owner OWNER] [--output FILE] [--keep-images]
Builds ghcr.io/OWNER/{veltic,veltic-runner,veltic-sandbox}:TAG from a clean export
of GIT_REF (default HEAD), then writes FILE (default veltic-bundle-TAG.tar) with
the images, install.sh, the deploy kit, a manifest and SHA256SUMS. TAG defaults to
v0.1.0-local.SHORT_SHA, which never collides with a published release. Nothing is
pushed. The built tags are removed afterwards unless --keep-images is given.
Install it on a server with: sudo bash install.sh --bundle FILE --domain ... --email ... --yes
USAGE
}
while (($#)); do
  case $1 in
    --ref|--version|--owner|--output)
      (($# >= 2)) || die "Missing value after $1"
      case $1 in --ref) ref=$2 ;; --version) version=$2 ;; --owner) owner=$2 ;; --output) output=$2 ;; esac
      shift 2
      ;;
    --keep-images) keep_images=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) die "Unknown argument: $1" ;;
  esac
done

revision=$(git -C "$root" rev-parse --verify "$ref^{commit}") || die "Unknown Git revision: $ref"
version=${version:-v0.1.0-local.${revision:0:7}}
[[ "$version" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die 'The version must be a valid image tag.'
[[ "$owner" =~ ^[a-z0-9][a-z0-9_.-]*$ ]] || die 'The owner must be a lowercase GHCR owner.'
output=$(readlink -f -- "${output:-veltic-bundle-$version.tar}")
[[ ! -e "$output" ]] || die "Output exists: $output"
command -v docker >/dev/null || die 'Docker is required.'

work=$(mktemp -d)
images=(
  "ghcr.io/$owner/veltic:$version"
  "ghcr.io/$owner/veltic-runner:$version"
  "ghcr.io/$owner/veltic-sandbox:$version"
)
cleanup() {
  local status=$?
  rm -rf -- "$work"
  if ((keep_images == 0)); then docker image rm "${images[@]}" >/dev/null 2>&1 || true; fi
  exit "$status"
}
trap cleanup EXIT

# Build from the committed tree only, so a bundle always names one exact revision.
mkdir "$work/source" "$work/bundle"
git -C "$root" archive --format=tar "$revision" | tar -x -C "$work/source"
labels=(--label "org.opencontainers.image.revision=$revision" --label "org.opencontainers.image.version=$version")
docker build "${labels[@]}" -t "${images[0]}" "$work/source"
docker build "${labels[@]}" -f "$work/source/apps/runner/Dockerfile" -t "${images[1]}" "$work/source"
docker build "${labels[@]}" -f "$work/source/images/sandbox/Dockerfile" -t "${images[2]}" "$work/source"

printf 'Saving images...\n'
docker save "${images[@]}" | gzip -1 >"$work/bundle/images.tar.gz"
cp "$work/source/install.sh" "$work/source/deploy/docker-compose.yml" "$work/source/deploy/Caddyfile" \
  "$work/source/deploy/veltic" "$work/bundle/"
printf 'format=1\nversion=%s\nowner=%s\nrevision=%s\ncreated=%s\n' \
  "$version" "$owner" "$revision" "$(date -u +%FT%TZ)" >"$work/bundle/manifest"
(cd "$work/bundle" && sha256sum Caddyfile docker-compose.yml images.tar.gz install.sh manifest veltic >SHA256SUMS)
tar -C "$work/bundle" -cf "$output.partial" Caddyfile SHA256SUMS docker-compose.yml images.tar.gz install.sh manifest veltic
mv -- "$output.partial" "$output"
printf 'Bundle: %s\nVersion: %s (%s)\nSize: %s\nSHA-256: %s\n' "$output" "$version" "$revision" \
  "$(du -h "$output" | cut -f1)" "$(sha256sum "$output" | cut -d' ' -f1)"
