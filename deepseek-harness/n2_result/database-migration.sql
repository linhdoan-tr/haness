-- Migration: Add idempotency protection to settlements table
-- Purpose: Prevent duplicate settlement records from payment callback retries

-- Create settlements table with transaction_id uniqueness constraint
CREATE TABLE IF NOT EXISTS settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  
  -- Idempotency key from payment processor
  transaction_id VARCHAR(255) NOT NULL UNIQUE,
  
  -- Settlement details
  amount DECIMAL(19, 4) NOT NULL,
  currency VARCHAR(3) NOT NULL,
  merchant_id VARCHAR(255) NOT NULL,
  payment_method VARCHAR(50) NOT NULL,
  
  -- Full processor callback payload for audit/reconciliation
  processor_data JSONB NOT NULL,
  
  -- Timestamps
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  
  -- Constraints
  CONSTRAINT positive_amount CHECK (amount > 0),
  CONSTRAINT valid_currency CHECK (LENGTH(currency) = 3)
);

-- Index for fast idempotency checks (<100ms requirement)
CREATE INDEX idx_settlements_transaction_id ON settlements(transaction_id);

-- Index for merchant queries
CREATE INDEX idx_settlements_merchant_id ON settlements(merchant_id);

-- Index for time-based queries
CREATE INDEX idx_settlements_created_at ON settlements(created_at DESC);

-- Audit log table for all callback attempts
CREATE TABLE IF NOT EXISTS settlement_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event VARCHAR(50) NOT NULL,
  transaction_id VARCHAR(255),
  settlement_id UUID,
  payload JSONB,
  error_message TEXT,
  elapsed_ms INTEGER,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Index for audit queries by transaction
CREATE INDEX idx_audit_transaction_id ON settlement_audit_log(transaction_id);

-- Index for audit queries by event type
CREATE INDEX idx_audit_event ON settlement_audit_log(event);

-- Index for time-based audit queries
CREATE INDEX idx_audit_created_at ON settlement_audit_log(created_at DESC);

COMMENT ON TABLE settlements IS 'Payment settlement records with idempotency protection via unique transaction_id';
COMMENT ON COLUMN settlements.transaction_id IS 'Unique identifier from payment processor - idempotency key';
COMMENT ON TABLE settlement_audit_log IS 'Audit trail of all payment callback attempts including duplicates';
