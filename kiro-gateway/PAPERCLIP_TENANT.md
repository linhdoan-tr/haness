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

In the `deepseek_harness` agent adapter config:

```
gatewayBaseUrl = http://<gateway-host>:8000/v1
kiroUserId     = <paperclip user id>      # the user whose Kiro profile this agent runs as
```

## What changed

- `kiro/paperclip_tenant.py` (new): token→creds resolution, per-user account build, cache.
- `kiro/routes_openai.py`: `verify_api_key` resolves the token in tenant mode; `/v1/models` and `/v1/chat/completions` use the resolved per-user account.
- `kiro/routes_anthropic.py`: same for `verify_anthropic_api_key` and `/v1/messages`.

## Paperclip side (already implemented)

- `server/src/services/kiro/token.ts` — mint/verify per-user gateway tokens.
- `server/src/services/kiro/service.ts` — `resolveCredentials(userId)`.
- `server/src/routes/kiro-gateway.ts` — `POST /internal/kiro/resolve`.

## License note

kiro-gateway is AGPL-3.0. This patch keeps it a **separate service** (not linked
into Paperclip), and this directory stays AGPL — its source must be offered to
users of the running service.

## Not yet verified

The Kiro-facing path (real token refresh + `generateAssistantResponse`) needs a
real Kiro credential and a Python runtime to run end to end; this machine has
neither, so the patch is written to the existing code's contract but not yet
executed live.
