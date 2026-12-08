/**
 * Bug Reproduction Test Cases
 * 
 * These tests reproduce the critical bugs found during QA review.
 * All tests should FAIL with current implementation, then PASS after fixes.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PaymentCallbackHandler } from '../n2_result/payment-callback-handler';
import { SettlementService } from '../n2_result/settlement-service';
import { AuditLogger } from '../n2_result/audit-logger';
import { HarnessError } from '../n2_result/errors';
import { Request, Response } from 'express';

describe('BUG REPRODUCTIONS - Critical Issues', () => {
  let handler: PaymentCallbackHandler;
  let settlementService: SettlementService;
  let auditLogger: AuditLogger;
  let mockResponse: Partial<Response>;

  beforeEach(() => {
    settlementService = {
      findByTransactionId: vi.fn(),
      createSettlement: vi.fn(),
      getById: vi.fn()
    } as any;

    auditLogger = {
      log: vi.fn(),
      getTransactionHistory: vi.fn()
    } as any;

    handler = new PaymentCallbackHandler(settlementService, auditLogger);

    mockResponse = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn()
    };
  });

  describe('🔴 BUG #2: Undefined settlementId in race condition', () => {
    it('should FAIL: returns undefined settlementId when re-query returns null', async () => {
      const mockRequest = {
        body: {
          transaction_id: 'txn_race_bug',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      // Simulate race condition where second query returns null
      // (e.g., replication lag, transaction isolation issues)
      vi.mocked(settlementService.findByTransactionId)
        .mockResolvedValueOnce(null)      // First check: not found
        .mockResolvedValueOnce(null);      // Second check: STILL not found (BUG CASE)

      vi.mocked(settlementService.createSettlement).mockRejectedValue(
        new HarnessError('UNIQUE_VIOLATION', 'Duplicate transaction_id')
      );

      await handler.handleCallback(mockRequest, mockResponse as Response);

      // BUG: Current implementation returns { settlementId: undefined }
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          settlementId: undefined  // ← THIS IS THE BUG
        })
      );

      // EXPECTED: Should return 500 error instead
      // expect(mockResponse.status).toHaveBeenCalledWith(500);
    });

    it('should PASS after fix: returns 500 error when re-query returns null', async () => {
      const mockRequest = {
        body: {
          transaction_id: 'txn_race_bug',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      vi.mocked(settlementService.findByTransactionId)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);

      vi.mocked(settlementService.createSettlement).mockRejectedValue(
        new HarnessError('UNIQUE_VIOLATION', 'Duplicate transaction_id')
      );

      await handler.handleCallback(mockRequest, mockResponse as Response);

      // After fix: should return 500 error
      expect(mockResponse.status).toHaveBeenCalledWith(500);
      expect(mockResponse.json).toHaveBeenCalledWith({
        error: 'Internal server error'
      });
    });
  });

  describe('🔴 BUG #3: Overly generic transaction ID fallback', () => {
    it('should FAIL: incorrectly uses webhook event ID as transaction ID', async () => {
      // Webhook with event ID but non-standard transaction field
      const mockRequest = {
        body: {
          id: 'evt_webhook_123',           // Event/webhook ID, NOT transaction ID
          transaction: 'txn_actual_456',   // Actual transaction ID (not in fallback list)
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
      vi.mocked(settlementService.createSettlement).mockResolvedValue({
        id: 'settlement_1',
        transactionId: 'evt_webhook_123',  // BUG: Used event ID instead of transaction ID
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: mockRequest.body,
        createdAt: new Date(),
        updatedAt: new Date()
      });

      await handler.handleCallback(mockRequest, mockResponse as Response);

      // BUG: Handler extracts 'evt_webhook_123' instead of 'txn_actual_456'
      expect(settlementService.findByTransactionId).toHaveBeenCalledWith('evt_webhook_123');
      
      // EXPECTED: Should either:
      // 1. Return 400 error (no recognized transaction_id field)
      // 2. Have processor-specific config to map 'transaction' field
    });

    it('should PASS after fix: rejects webhook with unrecognized transaction ID field', async () => {
      const mockRequest = {
        body: {
          id: 'evt_webhook_123',
          transaction: 'txn_actual_456',  // Not in supported field list
          amount: 100.00,
          currency: 'USD'
        }
      } as Request;

      await handler.handleCallback(mockRequest, mockResponse as Response);

      // After fix: should return 400 for missing recognized transaction_id field
      expect(mockResponse.status).toHaveBeenCalledWith(400);
      expect(mockResponse.json).toHaveBeenCalledWith({
        error: 'Missing transaction_id'
      });
    });

    it('should demonstrate collision risk with generic ID field', async () => {
      // Two different transactions with same event ID
      const webhook1 = {
        body: {
          id: 'evt_123',
          txn_id: 'txn_A',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      const webhook2 = {
        body: {
          id: 'evt_123',  // SAME EVENT ID
          // Missing standard txn_id fields, so falls back to 'id'
          amount: 200.00,
          currency: 'USD', 
          merchant_id: 'merchant_2',
          payment_method: 'card'
        }
      } as Request;

      // Process first webhook
      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
      vi.mocked(settlementService.createSettlement).mockResolvedValue({
        id: 'settlement_1',
        transactionId: 'txn_A',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: webhook1.body,
        createdAt: new Date(),
        updatedAt: new Date()
      });

      await handler.handleCallback(webhook1, mockResponse as Response);

      // Process second webhook - will find first settlement due to ID collision
      const existingSettlement = {
        id: 'settlement_1',
        transactionId: 'txn_A',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: {},
        createdAt: new Date(),
        updatedAt: new Date()
      };

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(existingSettlement);

      await handler.handleCallback(webhook2, mockResponse as Response);

      // BUG: Second transaction (200.00 for merchant_2) is rejected as duplicate
      // even though it's a completely different transaction
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          duplicate: true,
          settlementId: 'settlement_1'  // Wrong settlement!
        })
      );
    });
  });
});

describe('MISSING TEST SCENARIOS - Additional Coverage', () => {
  let handler: PaymentCallbackHandler;
  let settlementService: SettlementService;
  let auditLogger: AuditLogger;
  let mockResponse: Partial<Response>;

  beforeEach(() => {
    settlementService = {
      findByTransactionId: vi.fn(),
      createSettlement: vi.fn(),
      getById: vi.fn()
    } as any;

    auditLogger = {
      log: vi.fn(),
      getTransactionHistory: vi.fn()
    } as any;

    handler = new PaymentCallbackHandler(settlementService, auditLogger);

    mockResponse = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn()
    };
  });

  describe('Database connection failures', () => {
    it('should handle database error during idempotency check', async () => {
      const mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      vi.mocked(settlementService.findByTransactionId).mockRejectedValue(
        new Error('ECONNREFUSED: Connection refused')
      );

      await handler.handleCallback(mockRequest, mockResponse as Response);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
    });
  });

  describe('Audit logging failures', () => {
    it('should not block callback processing when audit log fails', async () => {
      const mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      // Audit logger throws error
      vi.mocked(auditLogger.log).mockRejectedValue(new Error('Audit DB down'));

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
      vi.mocked(settlementService.createSettlement).mockResolvedValue({
        id: 'settlement_1',
        transactionId: 'txn_123',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: mockRequest.body,
        createdAt: new Date(),
        updatedAt: new Date()
      });

      await handler.handleCallback(mockRequest, mockResponse as Response);

      // Should still return 200 despite audit failure
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          settlementId: 'settlement_1'
        })
      );
    });
  });

  describe('Input validation edge cases', () => {
    it('should handle negative amount', async () => {
      const mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: -100.00,  // Negative amount
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
      vi.mocked(settlementService.createSettlement).mockRejectedValue(
        new Error('CHECK constraint failed: positive_amount')
      );

      await handler.handleCallback(mockRequest, mockResponse as Response);

      // Should return 500 (database constraint violation)
      // Better: validate early and return 400
      expect(mockResponse.status).toHaveBeenCalledWith(500);
    });

    it('should handle invalid currency code', async () => {
      const mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: 100.00,
          currency: 'US',  // Only 2 chars, should be 3
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
      vi.mocked(settlementService.createSettlement).mockRejectedValue(
        new Error('CHECK constraint failed: valid_currency')
      );

      await handler.handleCallback(mockRequest, mockResponse as Response);

      expect(mockResponse.status).toHaveBeenCalledWith(500);
    });
  });

  describe('Transaction ID with special characters', () => {
    it('should handle transaction ID with SQL special characters', async () => {
      const mockRequest = {
        body: {
          transaction_id: "txn_123'; DROP TABLE settlements; --",
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      } as Request;

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
      vi.mocked(settlementService.createSettlement).mockResolvedValue({
        id: 'settlement_1',
        transactionId: "txn_123'; DROP TABLE settlements; --",
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: mockRequest.body,
        createdAt: new Date(),
        updatedAt: new Date()
      });

      await handler.handleCallback(mockRequest, mockResponse as Response);

      // Should handle safely due to parameterized queries
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(settlementService.findByTransactionId).toHaveBeenCalledWith(
        "txn_123'; DROP TABLE settlements; --"
      );
    });
  });
});
