// Shapes of the Super Admin finance API (/super-admin/finance). Money is integer cents.

export interface Shop {
  id: string;
  name: string;
  county: string | null;
}

export interface Transaction {
  transactionId: string;
  orderId: string;
  orderNumber: string;
  customer: { id: string; name: string };
  shops: Shop[];
  rider: { id: string; name: string } | null;
  placedAt: string;
  subtotalCents: number;
  discountCents: number;
  deliveryFeeCents: number;
  serviceFeeCents: number;
  totalCents: number;
  vendorCommission: { rateBps: number; rates: number[]; amountCents: number; originalCents: number };
  riderCommission: { africartShareBps: number; amountCents: number };
  vendorPayableCents: number;
  riderPayableCents: number;
  africartRevenueCents: number;
  revenueStatus: 'CONFIRMED' | 'PENDING' | 'NONE';
  payment: { method: string; reference: string | null; status: string };
  orderStatus: string;
  paymentStatus: string;
  refundStatus: string;
  refundedCents: number;
  pricingVersion: number | null;
  adjustments: number;
  lastModifiedAt: string;
  lastModifiedBy: string | null;
}

export interface LedgerLine {
  id: string;
  journalId: string;
  line: number;
  account: string;
  owner: string | null;
  direction: 'DEBIT' | 'CREDIT';
  amountCents: number;
  type: string;
  reference: string;
  description: string | null;
  adjustmentReference: string | null;
  reversesId: string | null;
  createdAt: string;
}

export interface TransactionDetail extends Transaction {
  settled: boolean;
  settledAt: string | null;
  deliveryId: string | null;
  pricing: {
    version: number | null;
    rules: PricingConfig | null;
    legacySettings: Record<string, unknown> | null;
    routeKm: number | null;
    riderShareBps: number;
  };
  parts: {
    id: string;
    status: string;
    shop: Shop;
    vendorId: string;
    items: number;
    subtotalCents: number;
    bracketBps: number | null;
    original: { commissionBps: number; commissionCents: number; vendorPayableCents: number };
    current: { commissionCents: number; vendorPayableCents: number };
  }[];
  riderEarning: { originalCents: number; currentCents: number };
  payments: {
    id: string;
    method: string;
    amountCents: number;
    status: string;
    reference: string | null;
    failureReason: string | null;
    confirmedAt: string | null;
  }[];
  refunds: {
    id: string;
    amountCents: number;
    reason: string;
    status: string;
    kind: string;
    createdAt: string;
    completedAt: string | null;
    failureReason: string | null;
  }[];
  ledger: LedgerLine[];
  commissions: { kind: string; baseCents: number; rateBps: number | null; amountCents: number; pricingVersion: number | null; createdAt: string }[];
  adjustmentHistory: {
    id: string;
    reference: string;
    kind: string;
    category: string;
    status: string;
    amountCents: number;
    requestedBy: string;
    requestedAt: string;
  }[];
}

export type AdjustmentKind =
  'VENDOR_COMMISSION' | 'RIDER_EARNING' | 'DUPLICATE_JOURNAL' | 'PENDING_SETTLEMENT' | 'CUSTOMER_REFUND' | 'PAYMENT_RECONCILIATION' | 'WALLET_ADJUSTMENT';

export interface Balance {
  account: string;
  beforeCents: number;
  afterCents: number;
}

export interface AdjustmentDetails {
  orderNumber?: string;
  original?: Record<string, unknown>;
  current?: Record<string, unknown>;
  proposed?: Record<string, unknown>;
  differenceCents: number;
  balances: Balance[];
  note?: string;
  fundedFrom?: string;
  [key: string]: unknown;
}

export interface Adjustment {
  id: string;
  reference: string;
  kind: AdjustmentKind;
  category: string;
  status: 'PENDING_APPROVAL' | 'REJECTED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  orderId: string | null;
  orderNumber: string | null;
  amountCents: number;
  details: AdjustmentDetails;
  reason: string;
  evidenceReference: string | null;
  hasEvidenceFile: boolean;
  approvalRequired: boolean;
  approvalReason: string | null;
  requestedBy: { id: string; fullName: string };
  requestedAt: string;
  decidedBy: { id: string; fullName: string } | null;
  decidedAt: string | null;
  decisionNote: string | null;
  refund: { id: string; status: string } | null;
  result: Record<string, unknown> | null;
  completedAt: string | null;
  replayed?: boolean;
}

export interface AdjustmentPreview {
  kind: AdjustmentKind;
  amountCents: number;
  details: AdjustmentDetails;
  approvalRequired: boolean;
  approvalReasons: string[];
}

export interface PricingConfig {
  vendorCommission: { brackets: { upToCents: number | null; bps: number }[]; categoryOverrides: boolean };
  riderShareBps: number;
  delivery: {
    baseCents: number;
    includedKm: number;
    perKmCents: number;
    extraStopEnabled: boolean;
    perExtraStopCents: number;
    limitsEnabled: boolean;
    minCents: number;
    maxCents: number;
    roundToCents: number;
    rounding: 'NEAREST' | 'UP';
  };
  serviceFee: { enabled: boolean; bps: number; flatCents: number };
}

export interface PricingVersion {
  version: number;
  status: 'IN_FORCE' | 'SCHEDULED' | 'SUPERSEDED' | 'CANCELLED';
  config: PricingConfig;
  effectiveFrom: string;
  reason: string;
  reference: string | null;
  restoredFrom: number | null;
  createdBy: { id: string; fullName: string } | null;
  createdAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  ordersPriced?: number;
}

export interface PricingPreview {
  days: number;
  comparedWith: number;
  totals: {
    orders: number;
    actual: Record<string, number>;
    proposed: Record<string, number>;
    customersPayMore: number;
    customersPayLess: number;
  };
  difference: Record<string, number>;
  examples: {
    commission: { subtotalCents: number; current: number; proposed: number; proposedBps: number }[];
    delivery: { km: number; current: number; proposed: number; currentRider: number; proposedRider: number }[];
  };
}

export interface FinanceSummary {
  period: { from: string; to: string };
  rules: string[];
  confirmed: {
    completedOrders: number;
    completedOrderValueCents: number;
    vendorCommissionCents: number;
    riderCommissionCents: number;
    serviceFeeCents: number;
    deliveryFeesCents: number;
    riderEarningsCents: number;
    revenueAdjustmentsCents: number;
    refundsPaidByAfricartCents: number;
    netAfricartRevenueCents: number;
    cardFeesCents?: number;
    netAfterCardFeesCents?: number;
  };
  pending: { orders: number; estimatedRevenueCents: number };
  refunds: { completedCents: number; completed: number; pendingCents: number; pending: number; failedCents: number; failed: number };
  outstanding: { vendorSettlementsCents: number; riderSettlementsCents: number; walletsBelowZero: number };
  adjustments: { completed: number; grossCents: number; waitingForApproval: number };
  failures: { payments: number; paymentsCents: number; payouts: number; payoutsCents: number };
  discrepancies: { kind: string; orderId: string | null; orderNumber: string | null; amountCents: number; note: string }[];
}

export interface AuditRecord {
  id: number;
  at: string;
  actor: { id: string | null; name: string; role: string };
  action: string;
  target: { type: string; id: string | null; label: string | null };
  previous: unknown;
  next: unknown;
  reason: string | null;
  ip: string | null;
  requestId: string | null;
}

export const KIND_LABEL: Record<AdjustmentKind, string> = {
  VENDOR_COMMISSION: 'Vendor commission',
  RIDER_EARNING: 'Rider earning',
  DUPLICATE_JOURNAL: 'Duplicate ledger entry',
  PENDING_SETTLEMENT: 'Missed settlement',
  CUSTOMER_REFUND: 'Customer refund',
  PAYMENT_RECONCILIATION: 'Check with M-Pesa',
  WALLET_ADJUSTMENT: 'Wallet adjustment',
};

export const CATEGORIES: Record<AdjustmentKind, string[]> = {
  VENDOR_COMMISSION: ['INCORRECT_VENDOR_COMMISSION', 'INCORRECT_VENDOR_PAYABLE'],
  RIDER_EARNING: ['INCORRECT_RIDER_COMMISSION', 'INCORRECT_RIDER_PAYABLE'],
  DUPLICATE_JOURNAL: ['DUPLICATE_LEDGER_ENTRY'],
  PENDING_SETTLEMENT: ['MISSED_SETTLEMENT', 'SETTLEMENT_DISCREPANCY'],
  CUSTOMER_REFUND: ['INCORRECT_DELIVERY_CHARGE', 'CUSTOMER_OVERCHARGED', 'INCORRECT_REFUND_RECORD', 'PROVIDER_DISCREPANCY'],
  PAYMENT_RECONCILIATION: ['INCORRECT_TRANSACTION_STATUS', 'MISSING_PAYMENT_REFERENCE', 'PROVIDER_DISCREPANCY'],
  WALLET_ADJUSTMENT: ['SETTLEMENT_DISCREPANCY', 'OVERPAYMENT_RECOVERY', 'GOODWILL_CREDIT', 'OTHER'],
};

export const STATUS_LABEL: Record<Adjustment['status'], string> = {
  PENDING_APPROVAL: 'Pending approval',
  REJECTED: 'Rejected',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};
