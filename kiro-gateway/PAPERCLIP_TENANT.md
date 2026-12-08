# Paperclip multi-tenant patch

This vendored copy of kiro-gateway adds a **per-user (multi-tenant)** mode so one
always-on gateway can serve many Paperclip users, each with their own Kiro
profile. Upstream binds to one account pool at startup and guards requests with a
single shared `PROXY_API_KEY`; this patch is additive and **off by default**.

## How it works

```
dsh (run for user U) ──Bearer <per-user token>──▶ kiro-gateway (always-on)
                                                   │ POST /internal/kiro/resolve
                                                   ▼
                                               Paperclip ─▶ kiro_user_connections
                                                   │ (verify token, decrypt creds)
                          gateway builds KiroAuthManager(creds of U) ─▶ Kiro (profile U)
```

- dsh calls the gateway with a **per-user token** minted by Paperclip (HMAC,
  carries the user id + expiry). It is the `Authorization: Bearer` / `x-api-key`.
- The gateway, in tenant mode, exchanges that token at Paperclip's
  `POST /internal/kiro/resolve` (authed by a shared callback secret) for the
  user's Kiro credentials, builds a one-user account on the fly (cached), and
  serves the request with it — no shared account pool.

## Enable

Set both on the gateway (see `.env.example`):

```ini
PAPERCLIP_KIRO_RESOLVE_URL="http://127.0.0.1:3100/api/internal/kiro/resolve"
PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET="<shared secret>"
```

And on Paperclip (server env):

```ini
PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET="<same shared secret>"   # authenticates the gateway
PAPERCLIP_KIRO_GATEWAY_SECRET="<secret>"                        # signs per-user tokens (falls back to the signing secret)
```

Open **Agents > Profile** in Paperclip and upload the Kiro auth JSON and optional
AWS SSO credential JSON. Each user has exactly one Kiro profile. Saving replaces
that user's profile; credentials stay encrypted and are never returned to the UI.

Set `PAPERCLIP_DSH_GATEWAY_URL=http://<gateway-host>:8000/v1` on Paperclip, or
set `gatewayBaseUrl` on the `deepseek_harness` adapter. The persisted run owner
selects the profile automatically. `kiroUserId` and static fallback keys no longer
select profiles. Runs without a user, gateway URL, or signing secret fail before
launching dsh. Direct Agent Task execution also signs a token for the run creator.

Tenant mode starts without a shared Kiro account. Both tenant settings must be
present; partial configuration fails. Every model request revalidates its token
and resolves current credentials with Paperclip, so disconnects and replacements
apply to the next request. Already running upstream requests may finish. The
account cache is keyed by a digest of user identity and credential contents;
common token prefixes cannot cause users to share account IDs.

For Docker Desktop, the callback URL can use
`http://host.docker.internal:3100/api/internal/kiro/resolve` when Paperclip runs on
the Windows host. Keep the callback secret identical on both services and restart
them after updating environment configuration.

## What changed

- `kiro/paperclip_tenant.py` (new): token→creds resolution, per-user account build, cache.
- `kiro/routes_openai.py`: `verify_api_key` resolves the token in tenant mode; `/v1/models` and `/v1/chat/completions` use the resolved per-user account.
- `kiro/routes_anthropic.py`: same for `verify_anthropic_api_key` and `/v1/messages`.

## Paperclip side (already implemented)

- `backend/src/services/kiro/token.ts` — mint/verify per-user gateway tokens.
- `backend/src/services/kiro/service.ts` — `resolveCredentials(userId)`.
- `backend/src/routes/kiro-gateway.ts` — `POST /internal/kiro/resolve`.

## License note

kiro-gateway is AGPL-3.0. This patch keeps it a **separate service** (not linked
into Paperclip), and this directory stays AGPL — its source must be offered to
users of the running service.

## Verification

Paperclip's focused profile suite runs with:

```powershell
node node_modules/vitest/vitest.mjs run --config backend/vitest.kiro.config.ts
```

The suite covers token identity, expiry, tampering, missing signing settings,
run-owner selection, environment override rejection and credential refresh mode.
Gateway isolation and replacement tests are in
`tests/unit/test_paperclip_tenant.py`; run them after installing requirements:

```powershell
python -m pytest tests/unit/test_paperclip_tenant.py
```

A real Kiro refresh and model request remain unverified. On this checkout the
Python dependencies could not be installed because PyPI DNS resolution failed.
