/**
 * Payment Callback Handler with Idempotency Protection
 * 
 * Prevents duplicate settlement transactions when payment processor
 * callbacks are retried due to timeouts or network issues.
 */

import { Request, Response } from 'express';
import { Transaction } from './types';
import { SettlementService } from './settlement-service';
import { AuditLogger } from './audit-logger';
import { HarnessError } from './errors';

export class PaymentCallbackHandler {
  constructor(
    private readonly settlementService: SettlementService,
    private readonly auditLogger: AuditLogger
  ) {}

  /**
   * Handle payment processor callback with idempotency protection.
   * 
   * @param req - Express request containing payment callback payload
   * @param res - Express response
   * 
   * Returns 200 OK for both new and duplicate callbacks.
   * Uses transaction_id from payment processor as idempotency key.
   */
  async handleCallback(req: Request, res: Response): Promise<void> {
    const startTime = Date.now();
    
    try {
      // Extract transaction ID from callback payload
      const transactionId = this.extractTransactionId(req.body);
      
      if (!transactionId) {
        this.auditLogger.log({
          event: 'callback_rejected',
          reason: 'missing_transaction_id',
          payload: req.body,
          timestamp: new Date().toISOString()
        });
        
        res.status(400).json({ error: 'Missing transaction_id' });
        return;
      }

      // Log callback attempt
      this.auditLogger.log({
        event: 'callback_received',
        transactionId,
        payload: req.body,
        timestamp: new Date().toISOString()
      });

      // Check if settlement already exists (idempotency check)
      const existingSettlement = await this.settlementService.findByTransactionId(
        transactionId
      );

      if (existingSettlement) {
        // Duplicate callback - return success without creating new record
        const elapsedMs = Date.now() - startTime;
        
        this.auditLogger.log({
          event: 'callback_duplicate',
          transactionId,
          existingSettlementId: existingSettlement.id,
          elapsedMs,
          timestamp: new Date().toISOString()
        });

        res.status(200).json({
          success: true,
          settlementId: existingSettlement.id,
          duplicate: true
        });
        return;
      }

      // New callback - create settlement
      const settlement = await this.settlementService.createSettlement({
        transactionId,
        amount: req.body.amount,
        currency: req.body.currency,
        merchantId: req.body.merchant_id,
        paymentMethod: req.body.payment_method,
        processorData: req.body
      });

      const elapsedMs = Date.now() - startTime;

      this.auditLogger.log({
        event: 'settlement_created',
        transactionId,
        settlementId: settlement.id,
        elapsedMs,
        timestamp: new Date().toISOString()
      });

      res.status(200).json({
        success: true,
        settlementId: settlement.id,
        duplicate: false
      });

    } catch (error) {
      const elapsedMs = Date.now() - startTime;
      
      // Handle race condition where concurrent requests both tried to create
      if (error instanceof HarnessError && error.code === 'UNIQUE_VIOLATION') {
        // Another request created the settlement - treat as duplicate
        const transactionId = this.extractTransactionId(req.body);
        const existingSettlement = await this.settlementService.findByTransactionId(
          transactionId!
        );

        this.auditLogger.log({
          event: 'callback_race_resolved',
          transactionId,
          settlementId: existingSettlement?.id,
          elapsedMs,
          timestamp: new Date().toISOString()
        });

        res.status(200).json({
          success: true,
          settlementId: existingSettlement?.id,
          duplicate: true
        });
        return;
      }

      // Log unexpected error
      this.auditLogger.log({
        event: 'callback_error',
        error: error instanceof Error ? error.message : 'Unknown error',
        payload: req.body,
        elapsedMs,
        timestamp: new Date().toISOString()
      });

      // Return 500 to trigger processor retry
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  /**
   * Extract transaction ID from payment processor callback payload.
   * Supports multiple processor formats.
   */
  private extractTransactionId(payload: any): string | null {
    // Try common transaction ID field names
    return payload.transaction_id 
      || payload.transactionId 
      || payload.txn_id 
      || payload.id 
      || null;
  }
}
