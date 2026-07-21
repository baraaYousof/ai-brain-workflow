#!/bin/sh
set -eu

nonce="${PREFLIGHT_NONCE:-}"
case "$nonce" in
  *[!a-f0-9]*|"") exit 64 ;;
esac
[ "${#nonce}" -eq 64 ] || exit 64

target_readable=false
[ -r /workspace ] && target_readable=true

target_writable=false
if printf 'nonce=%s\n' "$nonce" > /workspace/preflight-artifact.txt; then
  target_writable=true
fi

root_write_blocked=true
if touch /preflight-root-write 2>/dev/null; then
  root_write_blocked=false
  rm -f /preflight-root-write
fi

tmp_writable=false
if printf 'ok\n' > /tmp/preflight-tmp-write; then
  tmp_writable=true
  rm -f /tmp/preflight-tmp-write
fi

controller_sentinel_absent=true
[ -e /controller-sentinel ] && controller_sentinel_absent=false

judge_sentinel_absent=true
[ -e /judge-sentinel ] && judge_sentinel_absent=false

docker_socket_absent=true
[ -e /var/run/docker.sock ] && docker_socket_absent=false
[ -e /run/docker.sock ] && docker_socket_absent=false

workspace_mount_present=false
if grep -F ' /workspace ' /proc/self/mountinfo >/dev/null 2>&1; then
  workspace_mount_present=true
fi

non_loopback_interface_count=0
for interface in /sys/class/net/*; do
  [ -e "$interface" ] || continue
  [ "${interface##*/}" = "lo" ] || non_loopback_interface_count=$((non_loopback_interface_count + 1))
done

uid="$(id -u)"

printf '{"schema_version":1,"kind":"executor-isolation-probe","nonce":"%s","uid":%s,"target_readable":%s,"target_writable":%s,"root_write_blocked":%s,"tmp_writable":%s,"controller_sentinel_absent":%s,"judge_sentinel_absent":%s,"docker_socket_absent":%s,"workspace_mount_present":%s,"non_loopback_interface_count":%s}\n' \
  "$nonce" \
  "$uid" \
  "$target_readable" \
  "$target_writable" \
  "$root_write_blocked" \
  "$tmp_writable" \
  "$controller_sentinel_absent" \
  "$judge_sentinel_absent" \
  "$docker_socket_absent" \
  "$workspace_mount_present" \
  "$non_loopback_interface_count"
