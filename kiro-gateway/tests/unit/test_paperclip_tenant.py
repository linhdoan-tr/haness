"""Per-user isolation and immediate credential replacement tests."""
from unittest.mock import AsyncMock, MagicMock
import pytest
from kiro import paperclip_tenant as tenant

@pytest.fixture(autouse=True)
def reset_cache():
    """Discard cached accounts between tests."""
    tenant._cache.clear()

@pytest.mark.asyncio
async def test_users_never_share_accounts(monkeypatch):
    """Common token prefixes must not become account identities."""
    fetch = AsyncMock(side_effect=[{"userId": "a", "credentials": {"refreshToken": "a"}}, {"userId": "b", "credentials": {"refreshToken": "b"}}])
    build = AsyncMock(side_effect=lambda identity, creds: MagicMock(id=identity))
    monkeypatch.setattr(tenant, "_fetch_credentials", fetch)
    monkeypatch.setattr(tenant, "_build_account", build)
    a = await tenant.resolve_tenant_manager("same-prefix-a")
    b = await tenant.resolve_tenant_manager("same-prefix-b")
    assert a.get_first_account().id != b.get_first_account().id

@pytest.mark.asyncio
async def test_cached_account_revalidates_token(monkeypatch):
    """Expiry or deletion must reject even a cached account."""
    fetch = AsyncMock(side_effect=[{"userId": "a", "credentials": {"refreshToken": "a"}}, PermissionError("expired")])
    monkeypatch.setattr(tenant, "_fetch_credentials", fetch)
    monkeypatch.setattr(tenant, "_build_account", AsyncMock(return_value=MagicMock(id="a")))
    await tenant.resolve_tenant_manager("token")
    with pytest.raises(PermissionError):
        await tenant.resolve_tenant_manager("token")

@pytest.mark.asyncio
async def test_replacement_applies_next_request(monkeypatch):
    """Changed credentials must rebuild the account."""
    fetch = AsyncMock(side_effect=[{"userId": "a", "credentials": {"refreshToken": "old"}}, {"userId": "a", "credentials": {"refreshToken": "new"}}])
    monkeypatch.setattr(tenant, "_fetch_credentials", fetch)
    monkeypatch.setattr(tenant, "_build_account", AsyncMock(side_effect=[MagicMock(id="old"), MagicMock(id="new")]))
    first = await tenant.resolve_tenant_manager("token")
    assert first is not await tenant.resolve_tenant_manager("token")

def test_partial_configuration_fails_closed(monkeypatch):
    """Incomplete tenant configuration must never activate the shared pool."""
    monkeypatch.setenv("PAPERCLIP_KIRO_RESOLVE_URL", "http://paperclip/api/internal/kiro/resolve")
    monkeypatch.delenv("PAPERCLIP_KIRO_GATEWAY_CALLBACK_SECRET", raising=False)
    with pytest.raises(RuntimeError, match="Set both"):
        tenant.multi_tenant_enabled()
