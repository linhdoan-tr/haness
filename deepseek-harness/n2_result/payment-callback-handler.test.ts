/**
 * Tests for Payment Callback Handler Idempotency
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PaymentCallbackHandler } from './payment-callback-handler';
import { SettlementService } from './settlement-service';
import { AuditLogger } from './audit-logger';
import { HarnessError } from './errors';
import { Request, Response } from 'express';

describe('PaymentCallbackHandler - Idempotency', () => {
  let handler: PaymentCallbackHandler;
  let settlementService: SettlementService;
  let auditLogger: AuditLogger;
  let mockRequest: Partial<Request>;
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

  describe('First callback (new transaction)', () => {
    it('should create settlement and return 200', async () => {
      mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      };

      const mockSettlement = {
        id: 'settlement_1',
        transactionId: 'txn_123',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: mockRequest.body,
        createdAt: new Date(),
        updatedAt: new Date()
      };

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
      vi.mocked(settlementService.createSettlement).mockResolvedValue(mockSettlement);

      await handler.handleCallback(mockRequest as Request, mockResponse as Response);

      expect(settlementService.findByTransactionId).toHaveBeenCalledWith('txn_123');
      expect(settlementService.createSettlement).toHaveBeenCalledWith({
        transactionId: 'txn_123',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: mockRequest.body
      });
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(mockResponse.json).toHaveBeenCalledWith({
        success: true,
        settlementId: 'settlement_1',
        duplicate: false
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'settlement_created',
          transactionId: 'txn_123'
        })
      );
    });
  });

  describe('Duplicate callback (retry scenario)', () => {
    it('should return success without creating duplicate settlement', async () => {
      mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      };

      const existingSettlement = {
        id: 'settlement_1',
        transactionId: 'txn_123',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: {},
        createdAt: new Date(),
        updatedAt: new Date()
      };

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(existingSettlement);

      await handler.handleCallback(mockRequest as Request, mockResponse as Response);

      expect(settlementService.findByTransactionId).toHaveBeenCalledWith('txn_123');
      expect(settlementService.createSettlement).not.toHaveBeenCalled();
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(mockResponse.json).toHaveBeenCalledWith({
        success: true,
        settlementId: 'settlement_1',
        duplicate: true
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'callback_duplicate',
          transactionId: 'txn_123',
          existingSettlementId: 'settlement_1'
        })
      );
    });
  });

  describe('Race condition (concurrent callbacks)', () => {
    it('should handle unique violation and return success', async () => {
      mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      };

      const existingSettlement = {
        id: 'settlement_1',
        transactionId: 'txn_123',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: {},
        createdAt: new Date(),
        updatedAt: new Date()
      };

      // First check finds nothing (race window)
      vi.mocked(settlementService.findByTransactionId)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(existingSettlement);

      // Create fails with unique violation
      vi.mocked(settlementService.createSettlement).mockRejectedValue(
        new HarnessError('UNIQUE_VIOLATION', 'Duplicate transaction_id')
      );

      await handler.handleCallback(mockRequest as Request, mockResponse as Response);

      expect(settlementService.findByTransactionId).toHaveBeenCalledTimes(2);
      expect(mockResponse.status).toHaveBeenCalledWith(200);
      expect(mockResponse.json).toHaveBeenCalledWith({
        success: true,
        settlementId: 'settlement_1',
        duplicate: true
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'callback_race_resolved',
          transactionId: 'txn_123'
        })
      );
    });
  });

  describe('Missing transaction ID', () => {
    it('should return 400 for missing transaction_id', async () => {
      mockRequest = {
        body: {
          amount: 100.00,
          currency: 'USD'
        }
      };

      await handler.handleCallback(mockRequest as Request, mockResponse as Response);

      expect(mockResponse.status).toHaveBeenCalledWith(400);
      expect(mockResponse.json).toHaveBeenCalledWith({
        error: 'Missing transaction_id'
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'callback_rejected',
          reason: 'missing_transaction_id'
        })
      );
    });
  });

  describe('Performance requirement', () => {
    it('should complete duplicate check in <100ms', async () => {
      mockRequest = {
        body: {
          transaction_id: 'txn_123',
          amount: 100.00,
          currency: 'USD',
          merchant_id: 'merchant_1',
          payment_method: 'card'
        }
      };

      const existingSettlement = {
        id: 'settlement_1',
        transactionId: 'txn_123',
        amount: 100.00,
        currency: 'USD',
        merchantId: 'merchant_1',
        paymentMethod: 'card',
        processorData: {},
        createdAt: new Date(),
        updatedAt: new Date()
      };

      vi.mocked(settlementService.findByTransactionId).mockResolvedValue(existingSettlement);

      const startTime = Date.now();
      await handler.handleCallback(mockRequest as Request, mockResponse as Response);
      const elapsedMs = Date.now() - startTime;

      expect(elapsedMs).toBeLessThan(100);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'callback_duplicate',
          elapsedMs: expect.any(Number)
        })
      );
    });
  });

  describe('Multiple processor formats', () => {
    it('should extract transaction_id from different field names', async () => {
      const testCases = [
        { transaction_id: 'txn_1' },
        { transactionId: 'txn_2' },
        { txn_id: 'txn_3' },
        { id: 'txn_4' }
      ];

      for (const body of testCases) {
        mockRequest = { body };
        vi.mocked(settlementService.findByTransactionId).mockResolvedValue(null);
        vi.mocked(settlementService.createSettlement).mockResolvedValue({
          id: 'settlement_1',
          transactionId: Object.values(body)[0],
          amount: 100,
          currency: 'USD',
          merchantId: 'merchant_1',
          paymentMethod: 'card',
          processorData: body,
          createdAt: new Date(),
          updatedAt: new Date()
        });

        await handler.handleCallback(mockRequest as Request, mockResponse as Response);

        expect(settlementService.findByTransactionId).toHaveBeenCalledWith(
          Object.values(body)[0]
        );
      }
    });
  });
});
