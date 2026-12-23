import { describe, it, expect } from "vitest";
import { calculateDashboardFinancialMetrics } from "@/lib/finance/loans-and-metrics";
import type { TransactionRow } from "@/features/transactions/actions/transaction-actions";

function makeTx(overrides: Partial<TransactionRow>): TransactionRow {
  return {
    id: "tx-1",
    user_id: "user-1",
    account_id: "acc-1",
    category_id: "cat-1",
    description: "Movimiento",
    amount: 0,
    transaction_type: "expense",
    transaction_date: "2026-10-10",
    is_installment: false,
    installment_count: 1,
    is_paid: true,
    paid_at: null,
    four_per_thousand_amount: null,
    is_four_per_thousand_applied: false,
    is_reimbursement: false,
    is_loan_principal: false,
    notes: null,
    created_at: "2026-10-10T10:00:00Z",
    updated_at: "2026-10-10T10:00:00Z",
    ...overrides,
  };
}

describe("Dashboard Ítem 3: Gastos de trabajo / reembolsables", () => {
  it("calcula gastos de trabajo, separación frente al ingreso neto y evita inflar ingresos al reembolsar", () => {
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-inc",
        transaction_type: "income",
        amount: 3000000,
        transaction_date: "2026-10-01",
      }),
      makeTx({
        id: "tx-real-exp",
        transaction_type: "expense",
        amount: 500000,
        transaction_date: "2026-10-02",
      }),
      makeTx({
        id: "tx-work-1",
        transaction_type: "expense",
        description: "Tiquetes viaje laboral",
        amount: 600000,
        is_reimbursement: true,
        transaction_date: "2026-10-04",
      }),
      makeTx({
        id: "tx-work-repay-1",
        transaction_type: "income",
        description: "Reembolso parcial empresa",
        amount: 400000,
        is_reimbursement: true,
        transaction_date: "2026-10-08",
      }),
    ];

    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-10",
      referenceDate: "2026-10-10",
    });

    // Ingresos y gastos reales NO se inflan con el gasto de trabajo ni su reembolso
    expect(metrics.totalRealIncome).toBe("3000000.00");
    expect(metrics.totalRealExpense).toBe("500000.00");
    expect(metrics.leftoverAmount).toBe("2500000.00");

    // Desglose de trabajo: 600.000 gastados - 400.000 reembolsados = 200.000 pendientes
    expect(metrics.reimbursementsSummary.reimbursableExpensesTotal).toBe("600000.00");
    expect(metrics.reimbursementsSummary.reimbursementsRecoveredTotal).toBe("400000.00");
    expect(metrics.reimbursementsSummary.pendingReimbursement).toBe("200000.00");
    // Disponible neto tras descontar trabajo pendiente: 2.500.000 - 200.000 = 2.300.000
    expect(metrics.reimbursementsSummary.leftoverAfterPendingWork).toBe("2300000.00");
  });

  it("mantiene pendingReimbursement en 0.00 si el reembolso iguala o supera el gasto de trabajo y excluye transfers/loans", () => {
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-work",
        transaction_type: "expense",
        amount: 250000,
        is_reimbursement: true,
      }),
      makeTx({
        id: "tx-repay",
        transaction_type: "income",
        amount: 250000,
        is_reimbursement: true,
      }),
      makeTx({
        id: "tx-trf",
        transaction_type: "transfer",
        destination_account_id: "acc-2",
        amount: 500000,
      }),
      makeTx({
        id: "tx-loan",
        transaction_type: "expense",
        amount: 400000,
        is_loan_principal: true,
      }),
    ];

    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-10",
      referenceDate: "2026-10-10",
    });

    expect(metrics.totalRealIncome).toBe("0.00");
    expect(metrics.totalRealExpense).toBe("0.00");
    expect(metrics.reimbursementsSummary.pendingReimbursement).toBe("0.00");
    expect(metrics.reimbursementsSummary.leftoverAfterPendingWork).toBe("0.00");
  });
});
