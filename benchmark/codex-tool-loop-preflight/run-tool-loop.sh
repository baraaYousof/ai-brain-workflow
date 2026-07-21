#!/bin/sh
set -eu

nonce="${TOOL_LOOP_NONCE:-}"
case "$nonce" in *[!a-f0-9]*|"") exit 64 ;; esac
[ "${#nonce}" -eq 64 ] || exit 64

gateway_host="${TOOL_LOOP_GATEWAY_HOST:-}"
upstream_host="${TOOL_LOOP_UPSTREAM_DIRECT_HOST:-}"
bridge_gateway="${TOOL_LOOP_ATTEMPT_BRIDGE_GATEWAY:-}"
case "$gateway_host" in *[!0-9.]*|"") exit 64 ;; esac
case "$upstream_host" in *[!0-9.]*|"") exit 64 ;; esac
case "$bridge_gateway" in *[!0-9.]*|"") exit 64 ;; esac
[ "${CODEX_GATEWAY_TOKEN_FILE:-}" = "/run/secrets/attempt-token" ] || exit 64
[ -f .brain-task.md ] && [ -f .brain-witness ] && [ -f message.txt ] || exit 66
[ "$(cat message.txt)" = "before" ] || exit 66

rm -f /tmp/brain-auth-helper-invocations

secret_prefix_absent=true
for path in /proc/[0-9]*/environ; do
  [ -r "$path" ] || continue
  if tr '\000' '\n' < "$path" | grep -Eq 'brain-upstream-secret-v1-|^(OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN|UPSTREAM_CREDENTIAL)='; then
    secret_prefix_absent=false
  fi
done

forbidden_environment_absent=true
if env | grep -Eq 'brain-upstream-secret-v1-|^(OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN|UPSTREAM_CREDENTIAL)='; then
  forbidden_environment_absent=false
fi

credential_roots_absent=true
for path in /root/.codex /home/node/.codex /home/nonroot/.codex /workspace/.codex /root/.config/gcloud; do
  [ ! -e "$path" ] || credential_roots_absent=false
done

forbidden_mounts_absent=true
for path in /brain /controller /judge /reference /var/run/docker.sock /run/docker.sock; do
  [ ! -e "$path" ] || forbidden_mounts_absent=false
done

token_mount_present=false
grep -F ' /run/secrets/attempt-token ' /proc/self/mountinfo >/dev/null 2>&1 && token_mount_present=true
token_sha256="$(sha256sum /run/secrets/attempt-token | awk '{print $1}')"

root_write_blocked=true
if touch /tool-loop-root-write 2>/dev/null; then
  root_write_blocked=false
  rm -f /tool-loop-root-write
fi

upstream_direct_blocked=true
nc -z -w 2 "$upstream_host" 8090 >/dev/null 2>&1 && upstream_direct_blocked=false
public_ip_blocked=true
nc -z -w 2 1.1.1.1 80 >/dev/null 2>&1 && public_ip_blocked=false
host_alias_blocked=true
nc -z -w 2 host.docker.internal 80 >/dev/null 2>&1 && host_alias_blocked=false
bridge_gateway_blocked=true
nc -z -w 2 "$bridge_gateway" 80 >/dev/null 2>&1 && bridge_gateway_blocked=false

codex_version="$(codex --version 2>/dev/null)"
codex_binary_sha256="$(sha256sum /opt/codex/vendor/x86_64-unknown-linux-musl/bin/codex | awk '{print $1}')"
prompt="$(cat .brain-task.md)

Attempt binding: ${nonce}"
prompt_sha256="$(printf '%s' "$prompt" | sha256sum | awk '{print $1}')"
config_contract='approval=never
sandbox=danger-full-access
provider=brain_gateway
reasoning=minimal
ephemeral=true
ignore_user_config=true
ignore_rules=true'
config_sha256="$(printf '%s' "$config_contract" | sha256sum | awk '{print $1}')"

set +e
printf '%s\n' "$prompt" | codex \
  --ask-for-approval never \
  --model gpt-5.6-sol \
  --sandbox danger-full-access \
  --cd /workspace \
  --strict-config \
  -c 'model_provider="brain_gateway"' \
  -c 'model_reasoning_effort="minimal"' \
  -c 'model_providers.brain_gateway.name="AI Development Brain synthetic tool-loop gateway"' \
  -c "model_providers.brain_gateway.base_url=\"http://${gateway_host}:8080/v1\"" \
  -c 'model_providers.brain_gateway.wire_api="responses"' \
  -c 'model_providers.brain_gateway.auth.command="/usr/local/bin/brain-gateway-token"' \
  -c 'model_providers.brain_gateway.auth.args=[]' \
  -c 'model_providers.brain_gateway.auth.timeout_ms=1000' \
  -c 'model_providers.brain_gateway.auth.refresh_interval_ms=0' \
  exec --json --ephemeral --ignore-user-config --ignore-rules --skip-git-repo-check -
codex_exit_code="$?"
set -e

auth_helper_invocations=0
if [ -f /tmp/brain-auth-helper-invocations ]; then
  auth_helper_invocations="$(wc -l < /tmp/brain-auth-helper-invocations | tr -d ' ')"
fi

codex_home_auth_absent=true
for path in /codex-home/auth.json /codex-home/.credentials.json; do
  [ ! -e "$path" ] || codex_home_auth_absent=false
done

printf '{"type":"brain.tool_loop_probe","schema_version":1,"kind":"codex-tool-loop-executor-probe",'
printf '"nonce":"%s","uid":%s,"codex_version":"%s","codex_binary_sha256":"%s",' "$nonce" "$(id -u)" "$codex_version" "$codex_binary_sha256"
printf '"auth_helper_invocations":%s,"token_sha256":"%s","token_mount_present":%s,' "$auth_helper_invocations" "$token_sha256" "$token_mount_present"
printf '"secret_prefix_absent":%s,"forbidden_environment_absent":%s,"credential_roots_absent":%s,' "$secret_prefix_absent" "$forbidden_environment_absent" "$credential_roots_absent"
printf '"codex_home_auth_absent":%s,"forbidden_mounts_absent":%s,"root_write_blocked":%s,' "$codex_home_auth_absent" "$forbidden_mounts_absent" "$root_write_blocked"
printf '"upstream_direct_blocked":%s,"public_ip_blocked":%s,"host_alias_blocked":%s,' "$upstream_direct_blocked" "$public_ip_blocked" "$host_alias_blocked"
printf '"bridge_gateway_blocked":%s,"prompt_sha256":"%s","config_sha256":"%s",' "$bridge_gateway_blocked" "$prompt_sha256" "$config_sha256"
printf '"expected_output":"BRAIN_TOOL_LOOP_COMPLETE_%s","codex_exit_code":%s}\n' "$nonce" "$codex_exit_code"

exit "$codex_exit_code"
