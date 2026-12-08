/**
 * Settlement Service with Idempotency Support
 * 
 * Manages payment settlement records with database-level uniqueness
 * constraint on transaction_id to prevent duplicates.
 */

import { Pool } from 'pg';
import { HarnessError } from './errors';

export interface Settlement {
  id: string;
  transactionId: string;
  amount: number;
  currency: string;
  merchantId: string;
  paymentMethod: string;
  processorData: any;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateSettlementRequest {
  transactionId: string;
  amount: number;
  currency: string;
  merchantId: string;
  paymentMethod: string;
  processorData: any;
}

export class SettlementService {
  constructor(private readonly pool: Pool) {}

  /**
   * Find settlement by transaction ID (idempotency check).
   * Uses indexed lookup for <100ms performance.
   */
  async findByTransactionId(transactionId: string): Promise<Settlement | null> {
    const result = await this.pool.query(
      `SELECT 
        id, 
        transaction_id as "transactionId", 
        amount, 
        currency, 
        merchant_id as "merchantId",
        payment_method as "paymentMethod",
        processor_data as "processorData",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM settlements 
      WHERE transaction_id = $1`,
      [transactionId]
    );

    return result.rows[0] || null;
  }

  /**
   * Create new settlement record.
   * Database constraint prevents duplicates even in race conditions.
   * 
   * @throws HarnessError with code UNIQUE_VIOLATION on duplicate transaction_id
   */
  async createSettlement(request: CreateSettlementRequest): Promise<Settlement> {
    try {
      const result = await this.pool.query(
        `INSERT INTO settlements (
          transaction_id,
          amount,
          currency,
          merchant_id,
          payment_method,
          processor_data,
          created_at,
          updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
        RETURNING 
          id,
          transaction_id as "transactionId",
          amount,
          currency,
          merchant_id as "merchantId",
          payment_method as "paymentMethod",
          processor_data as "processorData",
          created_at as "createdAt",
          updated_at as "updatedAt"`,
        [
          request.transactionId,
          request.amount,
          request.currency,
          request.merchantId,
          request.paymentMethod,
          request.processorData
        ]
      );

      return result.rows[0];
    } catch (error: any) {
      // PostgreSQL unique violation error code
      if (error.code === '23505') {
        throw new HarnessError(
          'UNIQUE_VIOLATION',
          `Settlement already exists for transaction_id: ${request.transactionId}`
        );
      }
      throw error;
    }
  }

  /**
   * Get settlement by ID for reconciliation.
   */
  async getById(id: string): Promise<Settlement | null> {
    const result = await this.pool.query(
      `SELECT 
        id, 
        transaction_id as "transactionId", 
        amount, 
        currency, 
        merchant_id as "merchantId",
        payment_method as "paymentMethod",
        processor_data as "processorData",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM settlements 
      WHERE id = $1`,
      [id]
    );

    return result.rows[0] || null;
  }
}
