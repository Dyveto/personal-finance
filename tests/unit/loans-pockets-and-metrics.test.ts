import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  calculateLoanInterestEstimate,
  splitLoanRepayment,
  calculateDashboardFinancialMetrics,
} from "@/lib/finance/loans-and-metrics";
import {
  createLoan,
  recordLoanRepayment,
} from "@/features/loans/actions/loan-actions";
import {
  createAccountPocket,
  updateAccountPocket,
} from "@/features/accounts/actions/pocket-actions";
import type { TransactionRow } from "@/features/transactions/actions/transaction-actions";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

describe("QA & Security: Préstamos, Devoluciones No-Ingreso, Bolsillos y RLS", () => {
  const validUserId = "11111111-1111-4111-a111-111111111111";
  const accountId = "22222222-2222-4222-a222-222222222222";
  const loanId = "33333333-3333-4333-a333-333333333333";
  const pocketId = "44444444-4444-4444-a444-444444444444";
  const categoryId = "55555555-5555-4555-a555-555555555555";
  const foreignAccountId = "66666666-6666-4666-a666-666666666666";

  let mockFrom: ReturnType<typeof vi.fn>;
  let mockGetUser: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFrom = vi.fn();
    mockGetUser = vi.fn();
    (createClient as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      auth: { getUser: mockGetUser },
      from: mockFrom,
    });
  });

  describe("1. Préstamo de 2M + devolución de 2M en el mismo mes NO duplica ingresos a 4M", () => {
    it("mantiene totalRealIncome en 2.000.000,00 y excluye capital y reembolsos de ingresos/gastos reales", () => {
      const transactions: TransactionRow[] = [
        {
          id: "tx-salary",
          user_id: validUserId,
          account_id: accountId,
          category_id: categoryId,
          description: "Salario mensual",
          amount: 2000000,
          transaction_type: "income",
          transaction_date: "2026-10-01",
          is_installment: false,
          installment_count: 1,
          is_paid: true,
          paid_at: null,
          four_per_thousand_amount: null,
          is_four_per_thousand_applied: false,
          is_reimbursement: false,
          is_loan_principal: false,
          notes: null,
          created_at: "2026-10-01T10:00:00Z",
          updated_at: "2026-10-01T10:00:00Z",
        },
        {
          id: "tx-loan-out",
          user_id: validUserId,
          account_id: accountId,
          category_id: categoryId,
          description: "Préstamo a Carlos",
          amount: 2000000,
          transaction_type: "expense",
          transaction_date: "2026-10-05",
          is_installment: false,
          installment_count: 1,
          is_paid: true,
          paid_at: null,
          four_per_thousand_amount: null,
          is_four_per_thousand_applied: false,
          is_reimbursement: false,
          is_loan_principal: true,
          notes: null,
          created_at: "2026-10-05T10:00:00Z",
          updated_at: "2026-10-05T10:00:00Z",
        },
        {
          id: "tx-loan-in",
          user_id: validUserId,
          account_id: accountId,
          category_id: categoryId,
          description: "Devolución capital préstamo - Carlos",
          amount: 2000000,
          transaction_type: "income",
          transaction_date: "2026-10-20",
          is_installment: false,
          installment_count: 1,
          is_paid: true,
          paid_at: null,
          four_per_thousand_amount: null,
          is_four_per_thousand_applied: false,
          is_reimbursement: false,
          is_loan_principal: true,
          notes: null,
          created_at: "2026-10-20T10:00:00Z",
          updated_at: "2026-10-20T10:00:00Z",
        },
        {
          id: "tx-work-expense",
          user_id: validUserId,
          account_id: accountId,
          category_id: categoryId,
          description: "Viáticos empresa",
          amount: 350000,
          transaction_type: "expense",
          transaction_date: "2026-10-10",
          is_installment: false,
          installment_count: 1,
          is_paid: true,
          paid_at: null,
          four_per_thousand_amount: null,
          is_four_per_thousand_applied: false,
          is_reimbursement: true,
          is_loan_principal: false,
          notes: null,
          created_at: "2026-10-10T10:00:00Z",
          updated_at: "2026-10-10T10:00:00Z",
        },
        {
          id: "tx-work-repay",
          user_id: validUserId,
          account_id: accountId,
          category_id: categoryId,
          description: "Reembolso viáticos",
          amount: 350000,
          transaction_type: "income",
          transaction_date: "2026-10-15",
          is_installment: false,
          installment_count: 1,
          is_paid: true,
          paid_at: null,
          four_per_thousand_amount: null,
          is_four_per_thousand_applied: false,
          is_reimbursement: true,
          is_loan_principal: false,
          notes: null,
          created_at: "2026-10-15T10:00:00Z",
          updated_at: "2026-10-15T10:00:00Z",
        },
      ];

      const metrics = calculateDashboardFinancialMetrics({
        transactions,
        startDate: "2026-10-01",
        endDate: "2026-10-31",
      });

      expect(metrics.totalRealIncome).toBe("2000000.00"); // NO 4.000.000,00 ni 4.350.000,00
      expect(metrics.totalRealExpense).toBe("0.00");
      expect(metrics.leftoverAmount).toBe("2000000.00");
      expect(metrics.leftoverPercent).toBe(100);
      expect(metrics.reimbursementsSummary.reimbursableExpensesTotal).toBe("350000.00");
      expect(metrics.reimbursementsSummary.reimbursementsRecoveredTotal).toBe("350000.00");
      expect(metrics.reimbursementsSummary.pendingReimbursement).toBe("0.00");
    });
  });

  describe("2. Cobro con % de interés separa capital (no-ingreso) e interés (ingreso real)", () => {
    it("calcula interés estimado y divide abono entre capital e interés con Decimal.js", () => {
      const est = calculateLoanInterestEstimate({
        principalAmount: 1000000,
        interestRate: 5,
        interestMode: "fixed",
        totalInstallments: 1,
      });
      expect(est.estimatedInterest).toBe("50000.00");
      expect(est.totalReceivable).toBe("1050000.00");

      const split = splitLoanRepayment({
        paymentAmount: 1050000,
        remainingPrincipal: 1000000,
      });
      expect(split.principalPaid).toBe("1000000.00");
      expect(split.interestPaid).toBe("50000.00");
    });

    it("recordLoanRepayment crea transacción de capital (is_loan_principal=true) e interés (is_loan_principal=false)", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const insertTxMock = vi
        .fn()
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValueOnce({ data: { id: "tx-cap" }, error: null }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValueOnce({ data: { id: "tx-int" }, error: null }),
          }),
        });

      const updateAccMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });

      mockFrom
        // 1. loan lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: loanId,
                    user_id: validUserId,
                    account_id: accountId,
                    borrower_name: "Carlos",
                    principal_amount: 1000000,
                    interest_rate: 5,
                    interest_mode: "fixed",
                    status: "active",
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. prev repayments
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        })
        // 3. dest account
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: accountId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. income categories
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce({
                  data: [{ id: categoryId, name: "Otros ingresos" }],
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 5. insert capital tx
        .mockReturnValueOnce({ insert: insertTxMock })
        // 6. insert interest tx
        .mockReturnValueOnce({ insert: insertTxMock })
        // 7. credit account balance (500.000 + 1.050.000 = 1.550.000)
        .mockReturnValueOnce({ update: updateAccMock })
        // 8. insert loan_repayment
        .mockReturnValueOnce({
          insert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: "rep-1",
                  loan_id: loanId,
                  principal_paid: 1000000,
                  interest_paid: 50000,
                  total_paid: 1050000,
                },
                error: null,
              }),
            }),
          }),
        })
        // 9. update loan status
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
          }),
        });

      const res = await recordLoanRepayment({
        loan_id: loanId,
        account_id: accountId,
        principal_paid: 1000000,
        interest_paid: 50000,
        payment_date: "2026-10-20",
      });

      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.updatedStatus).toBe("paid");
      }
      expect(insertTxMock).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          amount: 1000000,
          is_loan_principal: true,
          transaction_type: "income",
        })
      );
      expect(insertTxMock).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          amount: 50000,
          is_loan_principal: false,
          transaction_type: "income",
        })
      );
      expect(updateAccMock).toHaveBeenCalledWith({ current_balance: 1550000 });
    });
  });

  describe("3. Bolsillos no alteran saldo total de la cuenta y respetan límite", () => {
    it("rechaza crear bolsillo si supera el saldo libre disponible y nunca modifica accounts.current_balance", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: accountId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValueOnce({
                  data: [{ id: "p1", allocated_amount: 400000 }],
                  error: null,
                }),
              }),
            }),
          }),
        });

      const res = await createAccountPocket({
        account_id: accountId,
        name: "Viaje",
        allocated_amount: 150000, // 400.000 + 150.000 = 550.000 > 500.000
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error).toContain("supera el saldo libre disponible");
      }
    });

    it("createAccountPocket crea bolsillo sin tocar accounts.current_balance", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const insertPocketMock = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValueOnce({
            data: {
              id: pocketId,
              account_id: accountId,
              name: "Impuestos",
              allocated_amount: 200000,
              is_archived: false,
            },
            error: null,
          }),
        }),
      });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: accountId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({ insert: insertPocketMock });

      const res = await createAccountPocket({
        account_id: accountId,
        name: "Impuestos",
        allocated_amount: 200000,
      });

      expect(res.success).toBe(true);
      // Solo 3 llamadas a from(): accounts(select), account_pockets(select), account_pockets(insert) -> 0 updates en accounts
      expect(mockFrom).toHaveBeenCalledTimes(3);
    });
  });

  describe("4. Seguridad / Anti-IDOR / RLS en préstamos y bolsillos", () => {
    it("bloquea createLoan si la cuenta origen pertenece a otro usuario", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const eqUserSpy = vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValueOnce({ data: null, error: { message: "RLS denied" } }),
      });

      mockFrom.mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ eq: eqUserSpy }),
        }),
      });

      const res = await createLoan({
        account_id: foreignAccountId,
        borrower_name: "Intento IDOR",
        principal_amount: 100000,
        disbursement_date: "2026-10-20",
      });

      expect(res.success).toBe(false);
      expect(eqUserSpy).toHaveBeenCalledWith("user_id", validUserId);
    });

    it("bloquea updateAccountPocket si el bolsillo pertenece a otro usuario", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const eqUserSpy = vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValueOnce({ data: null, error: { message: "RLS denied" } }),
      });

      mockFrom.mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ eq: eqUserSpy }),
        }),
      });

      const res = await updateAccountPocket({
        pocket_id: pocketId,
        allocated_amount: 50000,
      });

      expect(res.success).toBe(false);
      expect(eqUserSpy).toHaveBeenCalledWith("user_id", validUserId);
    });
  });
});
