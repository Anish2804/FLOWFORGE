#!/bin/sh
# Generates the nginx password gate from environment variables at container start.
# The password is never written to the image or to logs; only an APR1 hash is stored.
set -eu
INC=/etc/nginx/flowforge-auth.inc
if [ -n "${BASIC_AUTH_USER:-}" ] && [ -n "${BASIC_AUTH_PASSWORD:-}" ]; then
  HASH=$(printf '%s' "$BASIC_AUTH_PASSWORD" | openssl passwd -apr1 -stdin)
  printf '%s:%s\n' "$BASIC_AUTH_USER" "$HASH" > /etc/nginx/.htpasswd
  chown root:nginx /etc/nginx/.htpasswd
  chmod 0640 /etc/nginx/.htpasswd
  printf 'auth_basic "FlowForge";\nauth_basic_user_file /etc/nginx/.htpasswd;\n' > "$INC"
  echo "flowforge: password gate enabled for user '$BASIC_AUTH_USER'"
else
  echo 'auth_basic off;' > "$INC"
  echo "flowforge: password gate disabled (set BASIC_AUTH_USER and BASIC_AUTH_PASSWORD to enable)"
fi
