/**
 * Audit Logger for Payment Callback Processing
 * 
 * Records all callback attempts (including duplicates) for
 * financial reconciliation and debugging.
 */

import { Pool } from 'pg';

export interface AuditLogEntry {
  event: 'callback_received' 
    | 'callback_duplicate' 
    | 'callback_rejected'
    | 'settlement_created'
    | 'callback_race_resolved'
    | 'callback_error';
  transactionId?: string;
  settlementId?: string;
  existingSettlementId?: string;
  payload?: any;
  reason?: string;
  error?: string;
  elapsedMs?: number;
  timestamp: string;
}

export class AuditLogger {
  constructor(private readonly pool: Pool) {}

  /**
   * Log callback processing event to audit table.
   * Never throws - failures are logged to stderr but don't block callback processing.
   */
  async log(entry: AuditLogEntry): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO settlement_audit_log (
          event,
          transaction_id,
          settlement_id,
          payload,
          error_message,
          elapsed_ms,
          created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          entry.event,
          entry.transactionId || null,
          entry.settlementId || entry.existingSettlementId || null,
          entry.payload ? JSON.stringify(entry.payload) : null,
          entry.error || entry.reason || null,
          entry.elapsedMs || null,
          entry.timestamp
        ]
      );
    } catch (error) {
      // Log to stderr but don't throw - audit failures shouldn't block payment processing
      console.error('Audit logging failed:', error, 'Entry:', entry);
    }
  }

  /**
   * Query audit log for a specific transaction.
   */
  async getTransactionHistory(transactionId: string): Promise<AuditLogEntry[]> {
    const result = await this.pool.query(
      `SELECT 
        event,
        transaction_id as "transactionId",
        settlement_id as "settlementId",
        payload,
        error_message as "error",
        elapsed_ms as "elapsedMs",
        created_at as "timestamp"
      FROM settlement_audit_log
      WHERE transaction_id = $1
      ORDER BY created_at ASC`,
      [transactionId]
    );

    return result.rows.map(row => ({
      event: row.event,
      transactionId: row.transactionId,
      settlementId: row.settlementId,
      payload: row.payload,
      error: row.error,
      elapsedMs: row.elapsedMs,
      timestamp: row.timestamp.toISOString()
    }));
  }
}
