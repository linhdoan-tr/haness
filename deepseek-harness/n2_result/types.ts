/**
 * Type definitions for payment settlement system
 */

export interface Transaction {
  id: string;
  amount: number;
  currency: string;
  merchantId: string;
  paymentMethod: string;
  status: 'pending' | 'completed' | 'failed';
  createdAt: Date;
}

export interface PaymentCallbackPayload {
  transaction_id: string;
  amount: number;
  currency: string;
  merchant_id: string;
  payment_method: string;
  status: string;
  timestamp: string;
  signature: string;
}
