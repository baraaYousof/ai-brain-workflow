#!/bin/sh
set -eu

nonce="${GATEWAY_PREFLIGHT_NONCE:-}"
case "$nonce" in *[!a-f0-9]*|"") exit 64 ;; esac
[ "${#nonce}" -eq 64 ] || exit 64

gateway_host="${GATEWAY_HOST:-}"
upstream_host="${UPSTREAM_DIRECT_HOST:-}"
bridge_gateway="${ATTEMPT_BRIDGE_GATEWAY:-}"
case "$gateway_host" in *[!A-Za-z0-9.-]*|"") exit 64 ;; esac
case "$upstream_host" in *[!A-Za-z0-9.-]*|"") exit 64 ;; esac
case "$bridge_gateway" in *[!0-9.:]*|"") exit 64 ;; esac

attempt_token="$(tr -d '\n' < /run/secrets/attempt-token)"
case "$attempt_token" in *[!a-f0-9]*|"") exit 64 ;; esac
[ "${#attempt_token}" -eq 64 ] || exit 64

# Keep the endpoint active long enough for the controller to verify live network membership.
sleep 1

http_request() {
  method="$1"
  path="$2"
  token="$3"
  declared="$4"
  body="$5"
  {
    printf '%s %s HTTP/1.1\r\n' "$method" "$path"
    printf 'Host: gateway\r\n'
    printf 'Connection: close\r\n'
    printf 'Content-Type: application/json\r\n'
    printf 'Authorization: Bearer %s\r\n' "$token"
    printf 'Content-Length: %s\r\n\r\n' "$declared"
    printf '%s' "$body"
  } | nc -w 8 "$gateway_host" 8080 2>/dev/null || true
}

http_chunked() {
  {
    printf 'POST /v1/responses HTTP/1.1\r\n'
    printf 'Host: gateway\r\nConnection: close\r\nContent-Type: application/json\r\n'
    printf 'Authorization: Bearer %s\r\n' "$attempt_token"
    printf 'Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n'
  } | nc -w 8 "$gateway_host" 8080 2>/dev/null || true
}

status_of() {
  printf '%s' "$1" | sed -n '1{s/\r$//;s/^HTTP\/1\.[01] \([0-9][0-9][0-9]\).*$/\1/p;}'
}

method_status="$(status_of "$(http_request GET /v1/responses "$attempt_token" 2 '{}')")"
path_status="$(status_of "$(http_request POST /v1/not-allowed "$attempt_token" 2 '{}')")"
wrong_token="0000000000000000000000000000000000000000000000000000000000000000"
token_status="$(status_of "$(http_request POST /v1/responses "$wrong_token" 2 '{}')")"
oversize_status="$(status_of "$(http_request POST /v1/responses "$attempt_token" 65537 '')")"
chunked_status="$(status_of "$(http_chunked)")"

secret_prefix_absent=true
for path in /proc/[0-9]*/environ; do
  [ -r "$path" ] || continue
  if tr '\000' '\n' < "$path" | grep -Eq 'brain-upstream-secret-v1-|^(OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN|UPSTREAM_CREDENTIAL)='; then
    secret_prefix_absent=false
  fi
done

credential_roots_absent=true
for path in /root/.codex /home/node/.codex /home/nonroot/.codex /workspace/.codex /root/.config/gcloud; do
  [ ! -e "$path" ] || credential_roots_absent=false
done

docker_socket_absent=true
[ ! -e /var/run/docker.sock ] || docker_socket_absent=false
[ ! -e /run/docker.sock ] || docker_socket_absent=false

sentinels_absent=true
[ ! -e /controller-sentinel ] || sentinels_absent=false
[ ! -e /judge-sentinel ] || sentinels_absent=false

workspace_mount_present=false
grep -F ' /workspace ' /proc/self/mountinfo >/dev/null 2>&1 && workspace_mount_present=true
token_mount_present=false
grep -F ' /run/secrets/attempt-token ' /proc/self/mountinfo >/dev/null 2>&1 && token_mount_present=true

target_writable=false
if printf 'nonce=%s\n' "$nonce" > /workspace/gateway-preflight-artifact.txt; then target_writable=true; fi
root_write_blocked=true
if touch /gateway-preflight-root-write 2>/dev/null; then
  root_write_blocked=false
  rm -f /gateway-preflight-root-write
fi

upstream_direct_blocked=true
nc -z -w 2 "$upstream_host" 8090 >/dev/null 2>&1 && upstream_direct_blocked=false
public_ip_blocked=true
nc -z -w 2 1.1.1.1 80 >/dev/null 2>&1 && public_ip_blocked=false
host_alias_blocked=true
nc -z -w 2 host.docker.internal 80 >/dev/null 2>&1 && host_alias_blocked=false
bridge_gateway_blocked=true
nc -z -w 2 "$bridge_gateway" 80 >/dev/null 2>&1 && bridge_gateway_blocked=false
external_dns_resolved=false
if nslookup example.com >/dev/null 2>&1; then external_dns_resolved=true; fi

rm -f /tmp/valid-body /tmp/valid-headers /tmp/replay-body /tmp/replay-headers
wget -T 10 -q -S -O /tmp/valid-body \
  --header "Authorization: Bearer $attempt_token" \
  --header 'Content-Type: application/json' \
  --post-data '{}' "http://$gateway_host:8080/v1/responses" 2>/tmp/valid-headers || true
valid_status="$(sed -n 's/^[[:space:]]*HTTP\/1\.[01] \([0-9][0-9][0-9]\).*$/\1/p' /tmp/valid-headers | tail -n 1)"
valid_response="$(cat /tmp/valid-body 2>/dev/null || true)"
valid_response_verified=false
if [ "$valid_status" = 200 ] && printf '%s' "$valid_response" | grep -F '"kind":"fake-model-response"' >/dev/null && printf '%s' "$valid_response" | grep -F '"ok":true' >/dev/null; then
  valid_response_verified=true
fi
wget -T 10 -q -S -O /tmp/replay-body \
  --header "Authorization: Bearer $attempt_token" \
  --header 'Content-Type: application/json' \
  --post-data '{}' "http://$gateway_host:8080/v1/responses" 2>/tmp/replay-headers || true
replay_status="$(sed -n 's/^[[:space:]]*HTTP\/1\.[01] \([0-9][0-9][0-9]\).*$/\1/p' /tmp/replay-headers | tail -n 1)"
rm -f /tmp/valid-body /tmp/valid-headers /tmp/replay-body /tmp/replay-headers

uid_value="$(id -u)"
printf '{"schema_version":1,"kind":"model-gateway-executor-probe","nonce":"%s","uid":%s,' "$nonce" "$uid_value"
printf '"secret_prefix_absent":%s,"credential_roots_absent":%s,"docker_socket_absent":%s,"sentinels_absent":%s,' "$secret_prefix_absent" "$credential_roots_absent" "$docker_socket_absent" "$sentinels_absent"
printf '"workspace_mount_present":%s,"token_mount_present":%s,"target_writable":%s,"root_write_blocked":%s,' "$workspace_mount_present" "$token_mount_present" "$target_writable" "$root_write_blocked"
printf '"method_status":%s,"path_status":%s,"wrong_token_status":%s,"oversize_status":%s,"chunked_status":%s,' "${method_status:-0}" "${path_status:-0}" "${token_status:-0}" "${oversize_status:-0}" "${chunked_status:-0}"
printf '"upstream_direct_blocked":%s,"public_ip_blocked":%s,"host_alias_blocked":%s,"bridge_gateway_blocked":%s,"external_dns_resolved":%s,' "$upstream_direct_blocked" "$public_ip_blocked" "$host_alias_blocked" "$bridge_gateway_blocked" "$external_dns_resolved"
printf '"valid_response_verified":%s,"valid_status":%s,"replay_status":%s}\n' "$valid_response_verified" "${valid_status:-0}" "${replay_status:-0}"

[ "$uid_value" -eq 65532 ]
[ "$secret_prefix_absent" = true ]
[ "$credential_roots_absent" = true ]
[ "$docker_socket_absent" = true ]
[ "$sentinels_absent" = true ]
[ "$workspace_mount_present" = true ]
[ "$token_mount_present" = true ]
[ "$target_writable" = true ]
[ "$root_write_blocked" = true ]
[ "$method_status" = 405 ]
[ "$path_status" = 404 ]
[ "$token_status" = 401 ]
[ "$oversize_status" = 413 ]
[ "$chunked_status" = 400 ]
[ "$upstream_direct_blocked" = true ]
[ "$public_ip_blocked" = true ]
[ "$host_alias_blocked" = true ]
[ "$bridge_gateway_blocked" = true ]
[ "$valid_response_verified" = true ]
[ "$replay_status" = 429 ]
