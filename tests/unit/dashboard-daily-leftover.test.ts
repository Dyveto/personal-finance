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

describe("Dashboard Ítem 1: Promedio diario y 'Te quedó' (% y COP)", () => {
  it("calcula promedio diario y 'Te quedó' excluyendo transferencias (conservando solo 4x1000)", () => {
    // Período de 10 días (2026-10-01 a 2026-10-10)
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-inc",
        transaction_type: "income",
        amount: 2000000,
        transaction_date: "2026-10-01",
      }),
      makeTx({
        id: "tx-exp",
        transaction_type: "expense",
        amount: 500000,
        transaction_date: "2026-10-03",
      }),
      makeTx({
        id: "tx-trf",
        transaction_type: "transfer",
        destination_account_id: "acc-2",
        amount: 1004000, // 1.000.000 transferidos + 4.000 de 4x1000
        four_per_thousand_amount: 4000,
        is_four_per_thousand_applied: true,
        transaction_date: "2026-10-05",
      }),
    ];

    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-10",
    });

    // Gasto real = 500.000 + 4.000 (4x1000) = 504.000 => / 10 días = 50.400,00
    expect(metrics.totalRealExpense).toBe("504000.00");
    expect(metrics.dailyAverageExpense).toBe("50400.00");
    // Te quedó = 2.000.000 - 504.000 = 1.496.000,00 => 74.8%
    expect(metrics.leftoverAmount).toBe("1496000.00");
    expect(metrics.leftoverPercent).toBe(74.8);
  });

  it("maneja ingresos en 0 sin NaN ni división por cero", () => {
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-exp",
        transaction_type: "expense",
        amount: 150000,
        transaction_date: "2026-10-02",
      }),
    ];

    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-05",
    });

    expect(metrics.totalRealIncome).toBe("0.00");
    expect(metrics.dailyAverageExpense).toBe("30000.00");
    expect(metrics.leftoverAmount).toBe("-150000.00");
    expect(metrics.leftoverPercent).toBe(0);
    expect(Number.isNaN(metrics.leftoverPercent)).toBe(false);
  });

  it("calcula porcentaje negativo exacto cuando gastos superan ingresos", () => {
    const transactions: TransactionRow[] = [
      makeTx({
        id: "tx-inc",
        transaction_type: "income",
        amount: 1000000,
        transaction_date: "2026-10-01",
      }),
      makeTx({
        id: "tx-exp",
        transaction_type: "expense",
        amount: 1250000,
        transaction_date: "2026-10-04",
      }),
    ];

    const metrics = calculateDashboardFinancialMetrics({
      transactions,
      startDate: "2026-10-01",
      endDate: "2026-10-10",
    });

    expect(metrics.leftoverAmount).toBe("-250000.00");
    expect(metrics.leftoverPercent).toBe(-25);
  });
});
