# Sekela deployment fixtures

Copied from the staging server (`/opt/bitnami/nginx/html/current/.github/deployment/`) on 12 Nov 2026,
plus the staging workflow as used in the `sekela_backend` repository. No secrets.

Keep these files byte-for-byte; tests verify them against these SHA-256 prefixes recorded by discovery:

| File | sha256 (first 16) |
|---|---|
| deployment/deploy.sh | 64c313d4f92bd03d |
| deployment/prepare.sh | d8be8080df342f9f |
| deployment/hooks/after-activation.sh | 808e3fc91c909660 |
| deployment/hooks/before-activation.sh | 65a77beb5833229c |
| deployment/hooks/flush-opcache.sh | ecea19d67973d5d7 |
| deployment/hooks/set-file-permissions.sh | 99479b55e36616fd |
