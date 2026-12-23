#!/usr/bin/env bash
set -euo pipefail

readonly marker="# Managed by scripts/toggle-proxy.sh"
readonly profile_file="/etc/profile.d/xiaoan-backend-proxy.sh"
readonly docker_dropin="/etc/systemd/system/docker.service.d/90-xiaoan-backend-proxy.conf"
readonly k3s_dropin="/etc/systemd/system/k3s.service.d/90-xiaoan-backend-proxy.conf"
readonly k3s_agent_dropin="/etc/systemd/system/k3s-agent.service.d/90-xiaoan-backend-proxy.conf"
readonly default_no_proxy="localhost,127.0.0.1,::1,192.168.1.0/24,10.42.0.0/16,10.43.0.0/16,.svc,.cluster.local"
managed_files=()
active_units=()

usage() {
  cat <<'EOF'
Usage:
  sudo bash <path-to-script> enable <http(s)://host:port> [no-proxy-list]
  sudo bash <path-to-script> disable

Example:
  sudo bash /home/deployer/toggle-proxy.sh enable http://192.168.1.10:7890
  sudo bash /home/deployer/toggle-proxy.sh disable
EOF
}

fail() {
  echo "Error: $*" >&2
  exit 1
}

require_root() {
  [[ "${EUID}" -eq 0 ]] || fail "run this script with sudo/root"
}

validate_proxy_settings() {
  local proxy_url="$1"
  local no_proxy="$2"
  local proxy_port

  [[ "$proxy_url" =~ ^https?://([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\]):[0-9]{1,5}$ ]] ||
    fail "proxy URL must be http(s)://host:port without credentials"
  proxy_port="${proxy_url##*:}"
  (( 10#$proxy_port >= 1 && 10#$proxy_port <= 65535 )) ||
    fail "proxy port must be between 1 and 65535"
  [[ "$no_proxy" =~ ^[A-Za-z0-9.,:/_*.-]+$ ]] ||
    fail "no-proxy list contains unsupported characters"
}

check_managed_or_missing() {
  local file
  for file in "$@"; do
    if [[ -e "$file" ]] && ! grep -Fqx "$marker" "$file"; then
      fail "refusing to overwrite an unmanaged file: $file"
    fi
  done
}

write_managed_file() {
  local file="$1"
  local mode="$2"
  local content="$3"
  local temp_file

  install -d -m 755 "$(dirname "$file")"
  temp_file="$(mktemp "${file}.XXXXXX")"
  printf '%s\n' "$content" > "$temp_file"
  chmod "$mode" "$temp_file"
  mv -f "$temp_file" "$file"
}

unit_exists() {
  systemctl cat "$1" >/dev/null 2>&1
}

restart_active_units() {
  local unit
  systemctl daemon-reload
  for unit in "${active_units[@]}"; do
    if systemctl is-active --quiet "$unit"; then
      echo "Restarting $unit to apply proxy settings..."
      systemctl restart "$unit"
    fi
  done
}

enable_proxy() {
  local proxy_url="$1"
  local no_proxy="$2"
  local profile_content
  local service_content
  local unit
  local file

  managed_files=("$profile_file")
  for unit in docker.service k3s.service k3s-agent.service; do
    if unit_exists "$unit"; then
      case "$unit" in
        docker.service) file="$docker_dropin" ;;
        k3s.service) file="$k3s_dropin" ;;
        k3s-agent.service) file="$k3s_agent_dropin" ;;
      esac
      managed_files+=("$file")
      if systemctl is-active --quiet "$unit"; then
        active_units+=("$unit")
      fi
    else
      echo "Skipping $unit (not installed)."
    fi
  done

  check_managed_or_missing "${managed_files[@]}"

  profile_content="$marker
export HTTP_PROXY='$proxy_url'
export HTTPS_PROXY='$proxy_url'
export http_proxy='$proxy_url'
export https_proxy='$proxy_url'
export NO_PROXY='$no_proxy'
export no_proxy='$no_proxy'"
  write_managed_file "$profile_file" 644 "$profile_content"

  service_content="$marker
[Service]
Environment=\"HTTP_PROXY=$proxy_url\"
Environment=\"HTTPS_PROXY=$proxy_url\"
Environment=\"http_proxy=$proxy_url\"
Environment=\"https_proxy=$proxy_url\"
Environment=\"NO_PROXY=$no_proxy\"
Environment=\"no_proxy=$no_proxy\""

  for file in "${managed_files[@]:1}"; do
    write_managed_file "$file" 600 "$service_content"
  done

  restart_active_units
  echo "Proxy enabled for login shells and installed Docker/K3s services."
  echo "Open a new shell (or source $profile_file) to update this shell's environment."
}

disable_proxy() {
  local unit
  local file

  managed_files=("$profile_file" "$docker_dropin" "$k3s_dropin" "$k3s_agent_dropin")
  check_managed_or_missing "${managed_files[@]}"

  for file in "${managed_files[@]}"; do
    if [[ -f "$file" ]]; then
      rm -- "$file"
    fi
  done

  for unit in docker.service k3s.service k3s-agent.service; do
    if unit_exists "$unit" && systemctl is-active --quiet "$unit"; then
      active_units+=("$unit")
    fi
  done

  restart_active_units
  echo "Proxy settings managed by this script have been removed."
  echo "Existing proxy settings outside this script's files were not changed."
  echo "Open a new shell to clear proxy variables from the current login environment."
}

if [[ $# -lt 1 ]]; then
  usage >&2
  exit 2
fi

case "$1" in
  -h|--help)
    usage
    exit 0
    ;;
  enable)
    [[ $# -ge 2 && $# -le 3 ]] || {
      usage >&2
      exit 2
    }
    validate_proxy_settings "$2" "${3:-$default_no_proxy}"
    require_root
    enable_proxy "$2" "${3:-$default_no_proxy}"
    ;;
  disable)
    [[ $# -eq 1 ]] || {
      usage >&2
      exit 2
    }
    require_root
    disable_proxy
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
