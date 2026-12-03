# Multi-tenant support for Paperclip.
#
# Upstream kiro-gateway binds to one account pool at startup and guards requests
# with a single shared PROXY_API_KEY. Paperclip needs per-user profiles: each dsh
# run calls the gateway with a per-user token, and the gateway resolves that token
# — via Paperclip's /internal/kiro/resolve endpoint — into THAT user's Kiro
# credentials, builds a per-user Account on the fly, and uses it for the request.
#
# This module is additive and gated: when KIRO_TENANT_MODE is off (default) the
# gateway behaves exactly as before.

import asyncio
import os
import time
from typing import Dict, List, Optional, Tuple

import httpx
from loguru import logger

from kiro.auth import AuthType, KiroAuthManager
from kiro.cache import ModelInfoCache
from kiro.model_resolver import ModelResolver
from kiro.account_manager import Account, _is_runtime_endpoint
from kiro.config import HIDDEN_MODELS, MODEL_ALIASES, HIDDEN_FROM_LIST, FALLBACK_MODELS


# --- Configuration (env-driven; off by default) ---------------------------------

def _resolve_url() -> str:
    return os.getenv("PAPERCLIP_KIRO_RESOLVE_URL", "").strip()


def _callback_secret() -> str:
    return os.getenv("PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET", "").strip()


def multi_tenant_enabled() -> bool:
    """Tenant mode is on only when both the resolve URL and callback secret are set."""
    return bool(_resolve_url() and _callback_secret())


_CACHE_TTL = int(os.getenv("KIRO_TENANT_CACHE_TTL", "300"))  # seconds


# --- Single-account manager (one resolved user), API-compatible with the loop ----

class SingleAccountManager:
    """
    A drop-in stand-in for AccountManager holding exactly one resolved tenant
    account. Implements only the surface the request handlers touch, so the
    existing account-system code path runs unchanged for a single user with no
    failover pool.
    """

    def __init__(self, account: Account):
        self._account = account
        self._accounts: Dict[str, Account] = {account.id: account}

    async def get_next_account(self, model: str, exclude_accounts: Optional[set] = None) -> Optional[Account]:
        if exclude_accounts and self._account.id in exclude_accounts:
            return None
        return self._account

    def get_first_account(self) -> Account:
        return self._account

    def get_all_available_models(self) -> List[str]:
        if self._account.model_resolver:
            return self._account.model_resolver.get_available_models()
        return []

    async def report_success(self, account_id: str, model: str) -> None:
        self._account.stats.total_requests += 1
        self._account.stats.successful_requests += 1

    async def report_failure(self, account_id: str, *args, **kwargs) -> None:
        self._account.stats.total_requests += 1
        self._account.stats.failed_requests += 1


# --- Resolver: token -> Paperclip creds -> Account -------------------------------

async def _fetch_credentials(token: str) -> dict:
    url = _resolve_url()
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            url,
            headers={"X-Paperclip-Gateway-Secret": _callback_secret(), "Content-Type": "application/json"},
            json={"token": token},
        )
    if resp.status_code == 401:
        raise PermissionError("Paperclip rejected the per-user token")
    if resp.status_code == 404:
        raise LookupError("No Kiro connection configured for this user")
    if resp.status_code != 200:
        raise RuntimeError(f"Paperclip resolve failed: HTTP {resp.status_code}")
    body = resp.json()
    creds = body.get("credentials") or {}
    if not creds.get("refreshToken"):
        raise RuntimeError("Paperclip returned no refreshToken for this user")
    return creds


async def _build_account(account_id: str, creds: dict) -> Account:
    auth_manager = KiroAuthManager(
        refresh_token=creds.get("refreshToken"),
        profile_arn=creds.get("profileArn"),
        region=creds.get("region") or "us-east-1",
        client_id=creds.get("clientId"),
        client_secret=creds.get("clientSecret"),
    )
    # Verify + prime the access token (raises on bad credentials).
    await auth_manager.get_access_token()

    # Model catalog: the runtime endpoint has no ListAvailableModels, so use the
    # static fallback; otherwise fetch dynamically (mirrors AccountManager).
    if _is_runtime_endpoint(auth_manager):
        models_list = FALLBACK_MODELS
    else:
        params = {"origin": "AI_EDITOR"}
        if auth_manager.auth_type == AuthType.KIRO_DESKTOP and auth_manager.profile_arn:
            params["profileArn"] = auth_manager.profile_arn
        from kiro.http_client import KiroHttpClient
        http_client = KiroHttpClient(auth_manager, shared_client=None)
        try:
            response = await http_client.request_with_retry(
                method="GET", url=f"{auth_manager.q_host}/ListAvailableModels",
                json_data=None, params=params, stream=False,
            )
            models_list = response.json().get("models", []) if response.status_code == 200 else FALLBACK_MODELS
        except Exception as e:
            logger.warning(f"tenant {account_id}: model list fetch failed ({e}); using fallback")
            models_list = FALLBACK_MODELS
        finally:
            await http_client.close()

    model_cache = ModelInfoCache()
    await model_cache.update(models_list)
    for display_name, internal_id in HIDDEN_MODELS.items():
        model_cache.add_hidden_model(display_name, internal_id)
    model_resolver = ModelResolver(
        cache=model_cache, hidden_models=HIDDEN_MODELS,
        aliases=MODEL_ALIASES, hidden_from_list=HIDDEN_FROM_LIST,
    )
    return Account(
        id=account_id, auth_manager=auth_manager, model_cache=model_cache,
        model_resolver=model_resolver, models_cached_at=time.time(),
    )


# token -> (manager, expires_at)
_cache: Dict[str, Tuple[SingleAccountManager, float]] = {}
_locks: Dict[str, asyncio.Lock] = {}


async def resolve_tenant_manager(token: str) -> SingleAccountManager:
    """Resolve a per-user token into a cached single-account manager."""
    now = time.time()
    hit = _cache.get(token)
    if hit and hit[1] > now:
        return hit[0]

    lock = _locks.setdefault(token, asyncio.Lock())
    async with lock:
        hit = _cache.get(token)
        if hit and hit[1] > now:
            return hit[0]
        creds = await _fetch_credentials(token)
        account_id = f"tenant_{token[:16]}"
        account = await _build_account(account_id, creds)
        manager = SingleAccountManager(account)
        _cache[token] = (manager, now + _CACHE_TTL)
        return manager
