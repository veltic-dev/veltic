#!/usr/bin/env bash
# A disposable Ubuntu 24.04 VM under QEMU/KVM, shaped like a small VPS, for
# rehearsing the release gates without renting a server. No root or sudo needed:
# user-mode networking forwards SSH, HTTP and HTTPS to 127.0.0.1 ports.
set -euo pipefail

state_root=${VELTIC_VM_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/veltic-gates-vm}
image_url=https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img
sums_url=https://cloud-images.ubuntu.com/noble/current/SHA256SUMS

die() { printf 'local-vm: %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
Usage: deploy/gates/local-vm.sh up NAME [--ssh-port 2222] [--https-port 18443] [--http-port 18080]
                                        [--cpus 2] [--memory-mb 4096] [--disk 40G]
       deploy/gates/local-vm.sh ssh-config NAME
       deploy/gates/local-vm.sh down NAME
Defaults mirror a Hetzner CPX22 (2 vCPU, 4 GB). `up` prints the ssh config path to
pass to deploy/verify-gates.sh --ssh-config. State lives in $VELTIC_VM_DIR
(default ~/.cache/veltic-gates-vm/NAME); `down` stops the VM and deletes it.
USAGE
}

command=${1:-}
name=${2:-}
[[ -n "$command" && "$command" != -h && "$command" != --help ]] || { usage; exit 0; }
[[ "$name" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || die 'NAME must be lowercase letters, digits and dashes.'
shift 2
directory="$state_root/$name"

case $command in
  up)
    ssh_port=2222 https_port=18443 http_port=18080 cpus=2 memory=4096 disk=40G
    while (($#)); do
      (($# >= 2)) || die "Missing value after $1"
      case $1 in
        --ssh-port) ssh_port=$2 ;; --https-port) https_port=$2 ;; --http-port) http_port=$2 ;;
        --cpus) cpus=$2 ;; --memory-mb) memory=$2 ;; --disk) disk=$2 ;;
        *) die "Unknown option: $1" ;;
      esac
      shift 2
    done
    [[ -r /dev/kvm && -w /dev/kvm ]] || die '/dev/kvm is not accessible to this user.'
    for tool in qemu-system-x86_64 qemu-img xorriso ssh ssh-keygen curl; do
      command -v "$tool" >/dev/null || die "$tool is required."
    done
    [[ ! -e "$directory/pid" ]] || die "$name already exists; run down first."
    mkdir -p "$state_root" "$directory"
    base="$state_root/noble-server-cloudimg-amd64.img"
    if [[ ! -f "$base" ]]; then
      curl -fsSL "$image_url" -o "$base.partial"
      expected=$(curl -fsSL "$sums_url" | awk '$2 == "*noble-server-cloudimg-amd64.img" || $2 == "noble-server-cloudimg-amd64.img" {print $1}')
      [[ "$(sha256sum "$base.partial" | cut -d' ' -f1)" == "$expected" ]] || die 'Cloud image checksum mismatch.'
      mv "$base.partial" "$base"
    fi
    qemu-img create -q -f qcow2 -F qcow2 -b "$base" "$directory/disk.qcow2" "$disk"
    ssh-keygen -q -t ed25519 -N '' -C "veltic-gates-$name" -f "$directory/id_ed25519"
    mkdir -p "$directory/seed"
    printf 'instance-id: %s\nlocal-hostname: %s\n' "$name-$(date +%s)" "$name" >"$directory/seed/meta-data"
    cat >"$directory/seed/user-data" <<USERDATA
#cloud-config
disable_root: false
ssh_pwauth: false
ssh_authorized_keys:
  - $(cat "$directory/id_ed25519.pub")
USERDATA
    xorriso -as mkisofs -quiet -o "$directory/seed.iso" -V cidata -J -r "$directory/seed" 2>/dev/null
    qemu-system-x86_64 -name "veltic-gates-$name" -machine q35,accel=kvm -cpu host \
      -smp "$cpus" -m "$memory" \
      -drive "file=$directory/disk.qcow2,if=virtio,format=qcow2" \
      -drive "file=$directory/seed.iso,if=virtio,format=raw,readonly=on" \
      -netdev "user,id=net0,hostfwd=tcp:127.0.0.1:$ssh_port-:22,hostfwd=tcp:127.0.0.1:$https_port-:443,hostfwd=tcp:127.0.0.1:$http_port-:80" \
      -device virtio-net-pci,netdev=net0 \
      -display none -serial "file:$directory/console.log" \
      -pidfile "$directory/pid" -daemonize
    cat >"$directory/ssh_config" <<CONFIG
Host $name
  HostName 127.0.0.1
  Port $ssh_port
  User root
  IdentityFile $directory/id_ed25519
  IdentitiesOnly yes
  StrictHostKeyChecking no
  UserKnownHostsFile /dev/null
  LogLevel ERROR
  ServerAliveInterval 15
CONFIG
    printf 'https=127.0.0.1:%s\nhttp=127.0.0.1:%s\n' "$https_port" "$http_port" >"$directory/ports"
    for ((attempt=0; attempt<90; attempt++)); do
      if ssh -F "$directory/ssh_config" -o ConnectTimeout=5 "$name" 'cloud-init status --wait >/dev/null 2>&1; true' 2>/dev/null; then
        printf 'VM %s is up. ssh -F %s %s\nHTTPS forwarded to 127.0.0.1:%s\n' "$name" "$directory/ssh_config" "$name" "$https_port"
        exit 0
      fi
      sleep 4
    done
    die "VM did not accept SSH in time; see $directory/console.log"
    ;;
  ssh-config)
    [[ -f "$directory/ssh_config" ]] || die "No VM named $name."
    printf '%s\n' "$directory/ssh_config"
    ;;
  down)
    [[ -d "$directory" ]] || exit 0
    if [[ -f "$directory/pid" ]]; then
      pid=$(<"$directory/pid")
      # Only stop the process this script started, identified by its pidfile and VM name.
      if [[ -r "/proc/$pid/cmdline" ]] && tr '\0' ' ' <"/proc/$pid/cmdline" | grep -q -- "-name veltic-gates-$name "; then
        kill "$pid"
        for ((attempt=0; attempt<30; attempt++)); do [[ -d "/proc/$pid" ]] || break; sleep 1; done
      fi
    fi
    rm -rf -- "$directory"
    printf 'VM %s removed.\n' "$name"
    ;;
  *) die "Unknown command: $command" ;;
esac
