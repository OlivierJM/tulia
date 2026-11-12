# 0005 Server-side sessions, double-submit CSRF, Secure cookie only over https

- Status: accepted · 2026-11-12

## Context
E.4 asks for cookie sessions with CSRF protection, rate-limited login and secure, HttpOnly,
SameSite=Lax cookies. C.1's default install is plain http on `localhost:8080`, where browsers drop
cookies marked `Secure` (except on some localhost exceptions that are not universal).

## Decision
- Sessions are rows in `sessions`; the cookie `keelson_session` holds a random 256-bit token, the
  database stores only its SHA-256. 12 h sliding expiry.
- Each session has its own CSRF token, returned in the session payload. Every non-GET API request
  that carries a session must send it in `X-CSRF-Token` (compared in constant time).
- Cookies are `HttpOnly` and `SameSite=Lax` always, and `Secure` whenever `KEELSON_PUBLIC_URL`
  starts with `https://`. The install guide tells operators to put Keelson behind TLS.
- Login is rate-limited per IP + email (10/min) and uses a dummy argon2 verify for unknown users.
- The first-run setup token lives only as a SHA-256 in the data directory and is deleted on use.

## Consequences
Sessions can be revoked server-side. Plain-http installs work for evaluation; production installs set
an https public URL and get Secure cookies automatically.
