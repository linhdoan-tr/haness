# Critical Bugs - Priority Fix List

**Status**: ❌ 3 Critical Bugs Block Production Deployment

---

## 🔴 P0 - MUST FIX BEFORE PRODUCTION

### Bug #2: Undefined settlementId in Race Condition
**File**: `payment-callback-handler.ts:128`  
**Risk**: Runtime error, API contract violation  
**Likelihood**: Low but possible in distributed systems

**Current Code**:
```typescript
settlementId: existingSettlement?.id,  // Could be undefined
```

**Fix**: Add null check and return 500 error
```typescript
if (!existingSettlement) {
  this.auditLogger.log({
    event: 'callback_error',
    transactionId,
    error: 'Race condition: settlement not found after unique violation',
    elapsedMs,
    timestamp: new Date().toISOString()
  });
  res.status(500).json({ error: 'Internal server error' });
  return;
}
```

**Test**: `bug-reproduction-tests.ts` line 27

---

### Bug #3: Dangerous Transaction ID Fallback
**File**: `payment-callback-handler.ts:157`  
**Risk**: False idempotency matches, wrong settlements  
**Likelihood**: High with certain webhook formats

**Current Code**:
```typescript
return payload.transaction_id 
  || payload.transactionId 
  || payload.txn_id 
  || payload.id  // ← REMOVE THIS
  || null;
```

**Fix Option A** (Strict):
```typescript
return payload.transaction_id 
  || payload.transactionId 
  || payload.txn_id 
  || null;  // Reject if none found
```

**Fix Option B** (Configurable):
```typescript
private readonly transactionIdFields: string[];

constructor(
  private readonly settlementService: SettlementService,
  private readonly auditLogger: AuditLogger,
  config?: { transactionIdFields?: string[] }
) {
  this.transactionIdFields = config?.transactionIdFields || [
    'transaction_id',
    'transactionId', 
    'txn_id'
  ];
}

private extractTransactionId(payload: any): string | null {
  for (const field of this.transactionIdFields) {
    if (payload[field]) return payload[field];
  }
  return null;
}
```

**Test**: `bug-reproduction-tests.ts` line 73

---

## 🟡 P1 - FIX BEFORE PRODUCTION

### Bug #1: Redundant Database Index
**File**: `database-migration.sql:30`  
**Risk**: Wasted storage and write performance  
**Likelihood**: 100% (always present)

**Current Code**:
```sql
transaction_id VARCHAR(255) NOT NULL UNIQUE,  -- Creates implicit index
...
CREATE INDEX idx_settlements_transaction_id ON settlements(transaction_id);  -- REDUNDANT
```

**Fix**: Remove line 30
```sql
-- DELETE THIS LINE:
-- CREATE INDEX idx_settlements_transaction_id ON settlements(transaction_id);
```

**Verification**: Query `pg_indexes` to confirm only one index exists on `transaction_id`

---

## 🟠 P2 - HIGH PRIORITY (Before Production)

### Issue #5: Missing Backward Compatibility
**File**: N/A (Missing)  
**Risk**: Deployment failure, data inconsistency  

**Required**: Add migration for existing settlements table
```sql
-- Check if table exists with different schema
DO $$ 
BEGIN
  IF EXISTS (SELECT FROM pg_tables WHERE tablename = 'settlements') THEN
    -- Add transaction_id if missing
    IF NOT EXISTS (
      SELECT FROM information_schema.columns 
      WHERE table_name = 'settlements' AND column_name = 'transaction_id'
    ) THEN
      ALTER TABLE settlements ADD COLUMN transaction_id VARCHAR(255);
      
      -- Backfill with existing IDs or external source
      -- UPDATE settlements SET transaction_id = /* populate from source */;
      
      ALTER TABLE settlements ALTER COLUMN transaction_id SET NOT NULL;
      CREATE UNIQUE INDEX CONCURRENTLY idx_settlements_transaction_id_unique 
        ON settlements(transaction_id);
      ALTER TABLE settlements ADD CONSTRAINT settlements_transaction_id_key 
        UNIQUE USING INDEX idx_settlements_transaction_id_unique;
    END IF;
  END IF;
END $$;
```

---

### Issue #4: Performance Testing Gap
**File**: `payment-callback-handler.test.ts:214-252`  
**Risk**: <100ms requirement not validated  

**Required**: Integration test with real PostgreSQL
```typescript
// integration-tests/settlement-performance.test.ts
describe('Settlement Performance', () => {
  it('should find settlement by transaction_id in <100ms with 100k records', async () => {
    // Insert 100,000 settlements
    for (let i = 0; i < 100000; i++) {
      await pool.query(
        'INSERT INTO settlements (...) VALUES (...)',
        [...]
      );
    }
    
    const start = Date.now();
    await settlementService.findByTransactionId('test_txn');
    const elapsed = Date.now() - start;
    
    expect(elapsed).toBeLessThan(100);
  });
});
```

---

## 📋 Additional Improvements (Post-Launch)

- Add input validation for amount, currency, merchant_id
- Make audit logging async
- Add structured logging instead of console.error
- Add monitoring/alerting for duplicate callback rates
- Document webhook authentication assumptions

---

## Quick Reference

| Bug # | Severity | File | Line | Status |
|-------|----------|------|------|--------|
| #1 | Medium | database-migration.sql | 30 | 🔴 Open |
| #2 | High | payment-callback-handler.ts | 128 | 🔴 Open |
| #3 | High | payment-callback-handler.ts | 157 | 🔴 Open |
| #4 | Medium | Test gap | - | 🔴 Open |
| #5 | High | Missing file | - | 🔴 Open |

**Total Estimated Fix Time**: 1-2 days
