#!/bin/sh
set -eu

[ "$#" -eq 0 ] || exit 64
token_file="${CODEX_GATEWAY_TOKEN_FILE:-}"
[ "$token_file" = "/run/secrets/attempt-token" ] || exit 64
[ -f "$token_file" ] || exit 66

token="$(tr -d '\n' < "$token_file")"
case "$token" in *[!a-f0-9]*|"") exit 65 ;; esac
[ "${#token}" -eq 64 ] || exit 65

printf '1\n' >> /tmp/brain-auth-helper-invocations
printf '%s\n' "$token"
