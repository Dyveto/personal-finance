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

describe("Dashboard Ítem 2: Récords del período", () => {
  it("calcula los 4 récords excluyendo transferencias, reembolsos y capital de préstamos", () => {
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-1",
        description: "Supermercado",
        amount: 120000,
        transaction_date: "2026-10-02",
      }),
      makeTx({
        id: "tx-2",
        description: "Cena",
        amount: 80000,
        transaction_date: "2026-10-02", // Total 2026-10-02 = 200.000
      }),
      makeTx({
        id: "tx-3",
        description: "Arriendo",
        amount: 150000,
        transaction_date: "2026-10-04", // Gasto individual más grande = 150.000, pero día más caro = 2026-10-02 (200.000)
      }),
      // Transferencia mayor que cualquier gasto real -> debe excluirse de récords
      makeTx({
        id: "tx-trf",
        transaction_type: "transfer",
        destination_account_id: "acc-2",
        description: "Transferencia grande",
        amount: 900000,
        transaction_date: "2026-10-03",
      }),
      // Reembolso -> debe excluirse
      makeTx({
        id: "tx-reimb",
        description: "Hotel trabajo",
        amount: 500000,
        is_reimbursement: true,
        transaction_date: "2026-10-03",
      }),
      // Préstamo -> debe excluirse
      makeTx({
        id: "tx-loan",
        description: "Préstamo amigo",
        amount: 700000,
        is_loan_principal: true,
        transaction_date: "2026-10-05",
      }),
    ];

    // Período 2026-10-01..2026-10-10 con referenceDate 2026-10-05 (5 días transcurridos)
    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-10",
      referenceDate: "2026-10-05",
    });

    expect(metrics.records.largestExpense).toEqual({
      amount: "150000.00",
      description: "Arriendo",
      date: "2026-10-04",
    });
    expect(metrics.records.mostExpensiveDay).toEqual({
      date: "2026-10-02",
      totalAmount: "200000.00",
    });
    // 5 días transcurridos (oct 1..5), gastos reales en 2 días (oct 2 y oct 4) => 3 días sin gastar
    expect(metrics.records.zeroSpendDaysCount).toBe(3);
    // (120.000 + 80.000 + 150.000) / 3 movimientos = 116.666,67
    expect(metrics.records.averageExpensePerTx).toBe("116666.67");
  });

  it("maneja período sin gastos reales (estado vacío limpio y sin división por cero)", () => {
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-inc",
        transaction_type: "income",
        amount: 1000000,
        transaction_date: "2026-10-01",
      }),
    ];

    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-05",
      referenceDate: "2026-10-05",
    });

    expect(metrics.records.largestExpense).toBeNull();
    expect(metrics.records.mostExpensiveDay).toBeNull();
    expect(metrics.records.zeroSpendDaysCount).toBe(5);
    expect(metrics.records.averageExpensePerTx).toBe("0.00");
  });

  it("resuelve empates de día más caro de forma determinística (fecha más reciente)", () => {
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-a",
        description: "Compra día 1",
        amount: 100000,
        transaction_date: "2026-10-01",
      }),
      makeTx({
        id: "tx-b",
        description: "Compra día 3",
        amount: 100000,
        transaction_date: "2026-10-03",
      }),
    ];

    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-05",
      referenceDate: "2026-10-05",
    });

    expect(metrics.records.mostExpensiveDay).toEqual({
      date: "2026-10-03",
      totalAmount: "100000.00",
    });
  });
});
