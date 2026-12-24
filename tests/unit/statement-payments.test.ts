import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { copDecimalStringToCanonical } from "@/lib/finance/cop-input";
import {
  calculateStatementBalanceStatus,
  calculateEffectiveCardDebt,
} from "@/lib/finance/statement-payments";
import { MarkExtractAsPaidSchema } from "@/lib/validations/finance";
import {
  calculateStatementPaymentOptions,
  validateCustomPaymentAmount,
  allocateCustomPaymentDeterministically,
} from "@/lib/finance/statement-payments";
import {
  markExtractAsPaid,
  revertStatementPayment,
} from "@/features/credit-cards/actions/statement-actions";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

describe("Credit Card Statement Flexible Payments & Reversal", () => {
  const validCardId = "33333333-3333-4333-a333-333333333333";
  const validBankId = "22222222-2222-4222-a222-222222222222";
  const validStmtId = "55555555-5555-4555-a555-555555555555";
  const validTxId = "77777777-7777-4777-a777-777777777777";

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

  describe("Domain: calculateStatementPaymentOptions", () => {
    it("should calculate minimum payment including fixed monthly management fee (e.g. Nu $12,000 COP)", () => {
      const result = calculateStatementPaymentOptions({
        periodInstallmentsTotal: 150000,
        totalCardDebt: 800000,
        managementFeeAmount: 12000,
        managementFeeType: "fixed_monthly",
        hasUsageInPeriod: true,
      });

      expect(result.minimumPayment).toBe("162000.00");
      expect(result.fullPayment).toBe("800000.00");
      expect(result.maxAllowedPayment).toBe("800000.00");
      expect(result.managementFeeApplied).toBe("12000.00");
      expect(result.managementFeeIncluded).toBe(true);
    });

    it("should calculate minimum payment with only_on_use fee when used vs when not used", () => {
      const withUsage = calculateStatementPaymentOptions({
        periodInstallmentsTotal: 200000,
        totalCardDebt: 500000,
        managementFeeAmount: 15000,
        managementFeeType: "only_on_use",
        hasUsageInPeriod: true,
      });
      expect(withUsage.minimumPayment).toBe("215000.00");
      expect(withUsage.managementFeeIncluded).toBe(true);

      const withoutUsage = calculateStatementPaymentOptions({
        periodInstallmentsTotal: 0,
        totalCardDebt: 0,
        managementFeeAmount: 15000,
        managementFeeType: "only_on_use",
        hasUsageInPeriod: false,
      });
      expect(withoutUsage.minimumPayment).toBe("0.00");
      expect(withoutUsage.managementFeeIncluded).toBe(false);
    });

    it("should not include fee if exempt", () => {
      const result = calculateStatementPaymentOptions({
        periodInstallmentsTotal: 300000,
        totalCardDebt: 600000,
        managementFeeAmount: 15000,
        managementFeeType: "exempt",
        hasUsageInPeriod: true,
      });
      expect(result.minimumPayment).toBe("300000.00");
      expect(result.managementFeeApplied).toBe("0.00");
      expect(result.managementFeeIncluded).toBe(false);
    });

    it("should cap minimum payment at total card debt if raw minimum exceeds debt", () => {
      const result = calculateStatementPaymentOptions({
        periodInstallmentsTotal: 100000,
        totalCardDebt: 80000, // Debt is less than installments + fee
        managementFeeAmount: 10000,
        managementFeeType: "fixed_monthly",
      });

      expect(result.minimumPayment).toBe("80000.00");
      expect(result.fullPayment).toBe("80000.00");
      expect(result.maxAllowedPayment).toBe("80000.00");
    });

    it("should return 0.00 for minimum when card has no debt", () => {
      const result = calculateStatementPaymentOptions({
        periodInstallmentsTotal: 0,
        totalCardDebt: 0,
        managementFeeAmount: 12000,
        managementFeeType: "fixed_monthly",
      });

      expect(result.minimumPayment).toBe("0.00");
      expect(result.fullPayment).toBe("0.00");
      expect(result.hasDebt).toBe(false);
    });
  });

  describe("Domain: validateCustomPaymentAmount", () => {
    it("should accept valid custom amount within [0.01, totalCardDebt]", () => {
      const check = validateCustomPaymentAmount(250000, 500000);
      expect(check.isValid).toBe(true);
      expect(check.normalizedAmount).toBe("250000.00");
    });

    it("should reject custom amount <= 0", () => {
      const checkZero = validateCustomPaymentAmount(0, 500000);
      expect(checkZero.isValid).toBe(false);
      expect(checkZero.error).toContain("mayor a 0 COP");

      const checkNeg = validateCustomPaymentAmount(-5000, 500000);
      expect(checkNeg.isValid).toBe(false);
    });

    it("should reject custom amount greater than total card debt", () => {
      const checkExcess = validateCustomPaymentAmount(600000, 500000);
      expect(checkExcess.isValid).toBe(false);
      expect(checkExcess.error).toContain("no puede superar la deuda total");
    });
  });

  describe("Server Action: markExtractAsPaid validation & debt capping", () => {
    it("should reject payment if amount exceeds credit card debt", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      const mockCard = {
        id: validCardId,
        user_id: "user-1",
        account_type: "credit_card",
        current_balance: 100000,
        is_active: true,
      };

      const mockBank = {
        id: validBankId,
        user_id: "user-1",
        account_type: "bank",
        current_balance: 500000,
        is_active: true,
      };

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBank, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        amount: 150000, // Exceeds 100,000 card debt
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("no puede superar la deuda total");
      }
    });

    it("should reject payment if origin account has insufficient funds", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      const mockCard = {
        id: validCardId,
        user_id: "user-1",
        account_type: "credit_card",
        current_balance: 500000,
        is_active: true,
      };

      const mockBank = {
        id: validBankId,
        user_id: "user-1",
        name: "Cuenta Ahorros",
        account_type: "bank",
        current_balance: 50000, // Only 50,000 available
        is_active: true,
      };

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBank, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        amount: 100000, // Needs 100,000 but only 50,000 in bank
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Saldo insuficiente");
      }
    });

    it("should calculate 4x1000 and debit base + GMF when paying card from taxed account (e.g. Nu)", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      const mockCard = {
        id: validCardId,
        user_id: "user-1",
        name: "Nu Tarjeta de Crédito",
        account_type: "credit_card",
        current_balance: 500000,
        is_active: true,
        closing_day: 15,
        payment_due_day: 5,
      };

      const mockBankNu = {
        id: validBankId,
        user_id: "user-1",
        name: "Cuenta de Ahorros Nu",
        account_type: "bank",
        current_balance: 300000, // Sufficient balance
        has_four_per_thousand: true, // Gravada con 4x1000!
        is_active: true,
      };

      let debitedAccountAmount = 0;
      let insertedTxAmount = 0;
      let insertedTxGmf = 0;

      mockFrom
        .mockReturnValueOnce({
          // 1. select card
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 2. select bank account
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBankNu, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 3. select card transactions
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 4. upsert statement
          upsert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validStmtId,
                  statement_month: "2026-04",
                  account_id: validCardId,
                  total_amount: 100000,
                  paid_amount: 100000,
                  is_paid: true,
                },
                error: null,
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 5. update card balance
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 6. update bank balance
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            debitedAccountAmount = 300000 - payload.current_balance;
            return {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValueOnce({ error: null }),
              }),
            };
          }),
        })
        .mockReturnValueOnce({
          // 7. select category
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce({
                  data: [{ id: "cat-1", name: "Pagos Financieros" }],
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 8. insert payment transaction with 4x1000
          insert: vi.fn().mockImplementation((payload: { amount: number; four_per_thousand_amount: number }) => {
            insertedTxAmount = payload.amount;
            insertedTxGmf = payload.four_per_thousand_amount;
            return {
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: validTxId, amount: payload.amount },
                  error: null,
                }),
              }),
            };
          }),
        })
        .mockReturnValueOnce({
          // 9. link payment_transaction_id in statement
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        amount: 100000, // Abono a tarjeta: 100.000 COP
      });

      expect(result.success).toBe(true);
      // Abono a la tarjeta es 100.000 COP
      if (result.success) {
        expect(result.data.amountPaid).toBe(100000);
      }
      // El 4x1000 de 100.000 es 400 COP
      expect(insertedTxGmf).toBe(400);
      // La transacción de egreso registra total: 100.400 COP
      expect(insertedTxAmount).toBe(100400);
      // El total debitado de la cuenta Nu es exactamente 100.400 COP
      expect(debitedAccountAmount).toBe(100400);
    });

    it("should reject payment if bank has enough for base payment but lacks funds for 4x1000", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      const mockCard = {
        id: validCardId,
        user_id: "user-1",
        account_type: "credit_card",
        current_balance: 500000,
        is_active: true,
      };

      const mockBankNu = {
        id: validBankId,
        user_id: "user-1",
        name: "Cuenta Nu",
        account_type: "bank",
        current_balance: 100200, // Has 100,200 (enough for 100,000 base, but NOT enough for 100,400 with 4x1000!)
        has_four_per_thousand: true,
        is_active: true,
      };

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBankNu, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        amount: 100000,
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Saldo insuficiente");
        expect(result.error).toContain("4x1000");
      }
    });
  });

  describe("Server Action: revertStatementPayment", () => {
    it("should reject revertStatementPayment if statement is not found", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      mockFrom.mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({ data: null, error: new Error("Not found") }),
            }),
          }),
        }),
      });

      const result = await revertStatementPayment({ statementId: validStmtId });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("no encontrado");
      }
    });

    it("should reject revertStatementPayment if statement is already unpaid", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      mockFrom.mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validStmtId,
                  is_paid: false,
                },
                error: null,
              }),
            }),
          }),
        }),
      });

      const result = await revertStatementPayment({ statementId: validStmtId });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("no figura como pagado");
      }
    });

    it("should successfully revert payment, reimburse origin account and restore card debt", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      const mockStatement = {
        id: validStmtId,
        user_id: "user-1",
        account_id: validCardId,
        statement_month: "2026-04",
        total_amount: 150000,
        paid_amount: 150000,
        is_paid: true,
        payment_account_id: validBankId,
        payment_transaction_id: validTxId,
      };

      const mockCard = {
        id: validCardId,
        user_id: "user-1",
        name: "Visa Platinum",
        current_balance: 200000, // Will be restored to 350,000
        closing_day: 15,
        payment_due_day: 5,
      };

      const mockBank = {
        id: validBankId,
        user_id: "user-1",
        name: "Cuenta Bancaria",
        current_balance: 500000, // Will be reimbursed to 650,000
      };

      const mockDeleteTx = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });

      const mockUpdateBank = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });

      const mockUpdateCard = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });

      const mockUpdateStmt = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: { ...mockStatement, is_paid: false, paid_at: null, paid_amount: null },
                error: null,
              }),
            }),
          }),
        }),
      });

      mockFrom
        .mockReturnValueOnce({
          // 1. statement select
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockStatement, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 2. card select
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 3a. select payment transaction to inspect amount with 4x1000
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validTxId,
                    amount: 150000,
                    four_per_thousand_amount: 0,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 3b. delete payment transaction
          delete: mockDeleteTx,
        })
        .mockReturnValueOnce({
          // 4. select payment account to reimburse
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBank, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 5. update payment account balance
          update: mockUpdateBank,
        })
        .mockReturnValueOnce({
          // 6. update card balance
          update: mockUpdateCard,
        })
        .mockReturnValueOnce({
          // 7. update statement to unpaid
          update: mockUpdateStmt,
        })
        .mockReturnValueOnce({
          // 8. select card transactions to unmark
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        });

      const result = await revertStatementPayment({ statementId: validStmtId });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.revertedAmount).toBe(150000);
        expect(result.data.restoredCardDebt).toBe(350000);
        expect(result.data.reimbursedAccountId).toBe(validBankId);
        expect(result.data.statement.is_paid).toBe(false);
      }
    });

    it("should reimburse full amount including 4x1000 when reverting a payment from a taxed account", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-1" } }, error: null });

      const mockStatement = {
        id: validStmtId,
        user_id: "user-1",
        account_id: validCardId,
        statement_month: "2026-04",
        total_amount: 100000,
        paid_amount: 100000, // Card was paid 100,000
        is_paid: true,
        payment_account_id: validBankId,
        payment_transaction_id: validTxId,
      };

      const mockCard = {
        id: validCardId,
        user_id: "user-1",
        name: "Tarjeta Nu",
        current_balance: 0,
        closing_day: 15,
        payment_due_day: 5,
      };

      const mockBankNu = {
        id: validBankId,
        user_id: "user-1",
        name: "Cuenta Nu",
        current_balance: 500000,
        has_four_per_thousand: true,
      };

      let newBankBalance = 0;
      let newCardBalance = 0;

      mockFrom
        .mockReturnValueOnce({
          // 1. statement select
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockStatement, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 2. card select
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 3a. select payment transaction (debited 100,400 with 4x1000!)
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validTxId,
                    amount: 100400, // 100,000 base + 400 GMF
                    four_per_thousand_amount: 400,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 3b. delete payment transaction
          delete: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 4. select payment account
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBankNu, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 5. update payment account balance
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newBankBalance = payload.current_balance;
            return {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValueOnce({ error: null }),
              }),
            };
          }),
        })
        .mockReturnValueOnce({
          // 6. update card balance
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newCardBalance = payload.current_balance;
            return {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValueOnce({ error: null }),
              }),
            };
          }),
        })
        .mockReturnValueOnce({
          // 7. update statement to unpaid
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValueOnce({
                    data: { ...mockStatement, is_paid: false },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // 8. select card transactions to unmark
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        });

      const result = await revertStatementPayment({ statementId: validStmtId });

      expect(result.success).toBe(true);
      // Reembolsa a la cuenta bancaria exactamente 100.400 COP (500.000 + 100.400 = 600.400)
      expect(newBankBalance).toBe(600400);
      // Restaura a la tarjeta de crédito únicamente los 100.000 COP abonados (0 + 100.000 = 100.000)
      expect(newCardBalance).toBe(100000);
    });

    it("should include 1-installment purchases in statement_total, mark them paid, and support full_debt payment", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-123" } }, error: null });

      const oneInstallmentTxId = "88888888-8888-4888-a888-888888888888";
      const multiInstallmentTxId = "99999999-9999-4999-a999-999999999999";

      const mockCard = {
        id: validCardId,
        user_id: "user-123",
        name: "Nu",
        account_type: "credit_card",
        current_balance: 350000,
        closing_day: 15,
        payment_due_day: 5,
        management_fee: 0,
        management_fee_type: "exempt",
        is_active: true,
      };

      const mockBank = {
        id: validBankId,
        user_id: "user-123",
        name: "Bancolombia",
        account_type: "bank",
        current_balance: 1000000,
        has_four_per_thousand: false,
        is_active: true,
      };

      // Compras: 1 a una cuota ($50.000 en 2026-04) + 1 diferida a 3 cuotas ($300.000 total -> $100.000 en 2026-04)
      const cardTransactions = [
        {
          id: oneInstallmentTxId,
          account_id: validCardId,
          description: "Café 1 cuota",
          amount: 50000,
          transaction_type: "expense",
          transaction_date: "2026-04-02",
          is_installment: false,
          installment_count: 1,
          is_paid: false,
        },
        {
          id: multiInstallmentTxId,
          account_id: validCardId,
          description: "Compra 3 cuotas",
          amount: 300000,
          transaction_type: "expense",
          transaction_date: "2026-04-05",
          is_installment: true,
          installment_count: 3,
          is_paid: false,
        },
      ];

      let markedPaidIds: string[] = [];
      let newCardBalance: number | undefined;
      let newBankBalance: number | undefined;

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBank, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: cardTransactions, error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // Mark 1-installment tx as paid
          update: vi.fn().mockReturnValue({
            in: vi.fn().mockImplementation((_col: string, ids: string[]) => {
              markedPaidIds = ids;
              return {
                eq: vi.fn().mockResolvedValueOnce({ error: null }),
              };
            }),
          }),
        })
        .mockReturnValueOnce({
          // Upsert statement
          upsert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validStmtId,
                  account_id: validCardId,
                  statement_month: "2026-04",
                  paid_amount: 150000,
                  payment_type: "statement_total",
                  is_paid: true,
                },
                error: null,
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // Update card balance (350,000 - 150,000 = 200,000)
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newCardBalance = payload.current_balance;
            return {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValueOnce({ error: null }),
              }),
            };
          }),
        })
        .mockReturnValueOnce({
          // Update bank balance (1,000,000 - 150,000 = 850,000)
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newBankBalance = payload.current_balance;
            return {
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockResolvedValueOnce({ error: null }),
              }),
            };
          }),
        })
        .mockReturnValueOnce({
          // Select categories
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce({
                  data: [{ id: "cat-1", name: "Otros gastos" }],
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          // Insert payment tx
          insert: vi.fn().mockResolvedValueOnce({ error: null }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "statement_total",
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.amountPaid).toBe(150000); // 50,000 (1 cuota) + 100,000 (cuota 1/3)
        expect(markedPaidIds).toEqual([oneInstallmentTxId]); // Solo la compra a 1 cuota se marca is_paid=true
        expect(newCardBalance).toBe(200000);
        expect(newBankBalance).toBe(850000);
      }
    });

    it("should reject zero, negative, and overpayment amounts, and handle card without period installments", async () => {
      expect(validateCustomPaymentAmount(0, 500000).isValid).toBe(false);
      expect(validateCustomPaymentAmount(-1000, 500000).isValid).toBe(false);
      expect(validateCustomPaymentAmount(500000.01, 500000).isValid).toBe(false);

      // Tarjeta sin cuotas en el mes pero con deuda acumulada
      const noInstallmentsOptions = calculateStatementPaymentOptions({
        periodInstallmentsTotal: 0,
        totalCardDebt: 120000.55,
        managementFeeAmount: 0,
        managementFeeType: "exempt",
      });

      expect(noInstallmentsOptions.minimumPayment).toBe("120000.55");
      expect(noInstallmentsOptions.statementTotalPayment).toBe("120000.55");
      expect(noInstallmentsOptions.fullDebtPayment).toBe("120000.55");
    });

    it("should liquidate all pending transactions (1-installment + multi-installment) and reduce card debt to 0 on full_debt with 4x1000", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-123" } }, error: null });

      const oneInstallmentTxId = "88888888-8888-4888-a888-888888888888";
      const multiInstallmentTxId = "99999999-9999-4999-a999-999999999999";

      const mockCard = {
        id: validCardId,
        user_id: "user-123",
        name: "Nu",
        account_type: "credit_card",
        current_balance: 250000,
        closing_day: 15,
        payment_due_day: 5,
        management_fee: 0,
        management_fee_type: "exempt",
        is_active: true,
      };

      const mockTaxedBank = {
        id: validBankId,
        user_id: "user-123",
        name: "Nu Ahorros",
        account_type: "bank",
        current_balance: 500000,
        has_four_per_thousand: true,
        is_active: true,
      };

      const cardTransactions = [
        {
          id: oneInstallmentTxId,
          account_id: validCardId,
          description: "Cena 1 cuota",
          amount: 50000,
          transaction_type: "expense",
          transaction_date: "2026-04-02",
          is_installment: false,
          installment_count: 1,
          is_paid: false,
        },
        {
          id: multiInstallmentTxId,
          account_id: validCardId,
          description: "Celular 3 cuotas",
          amount: 300000,
          transaction_type: "expense",
          transaction_date: "2026-03-05",
          is_installment: true,
          installment_count: 3,
          is_paid: false,
        },
      ];

      let markedPaidIds: string[] = [];
      let newCardBalance: number | undefined;
      let newBankBalance: number | undefined;

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockTaxedBank, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: cardTransactions, error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            in: vi.fn().mockImplementation((_col: string, ids: string[]) => {
              markedPaidIds = ids;
              return { eq: vi.fn().mockResolvedValueOnce({ error: null }) };
            }),
          }),
        })
        .mockReturnValueOnce({
          upsert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validStmtId,
                  account_id: validCardId,
                  statement_month: "2026-04",
                  paid_amount: 250000,
                  payment_type: "full_debt",
                  is_paid: true,
                },
                error: null,
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newCardBalance = payload.current_balance;
            return { eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }) };
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newBankBalance = payload.current_balance;
            return { eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }) };
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce({
                  data: [{ id: "cat-1", name: "Otros gastos" }],
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          insert: vi.fn().mockResolvedValueOnce({ error: null }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "full_debt",
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.amountPaid).toBe(250000);
        expect(markedPaidIds).toEqual([oneInstallmentTxId, multiInstallmentTxId]);
        expect(newCardBalance).toBe(0);
        // 500,000 - (250,000 + 1,000 GMF) = 249,000
        expect(newBankBalance).toBe(249000);
      }
    });

    it("should process partial custom_payment without marking period installments as paid", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-123" } }, error: null });

      const oneInstallmentTxId = "88888888-8888-4888-a888-888888888888";

      const mockCard = {
        id: validCardId,
        user_id: "user-123",
        name: "Nu",
        account_type: "credit_card",
        current_balance: 200000,
        closing_day: 15,
        payment_due_day: 5,
        management_fee: 0,
        management_fee_type: "exempt",
        is_active: true,
      };

      const mockBank = {
        id: validBankId,
        user_id: "user-123",
        name: "Bancolombia",
        account_type: "bank",
        current_balance: 500000,
        has_four_per_thousand: false,
        is_active: true,
      };

      const cardTransactions = [
        {
          id: oneInstallmentTxId,
          account_id: validCardId,
          description: "Compra 1 cuota",
          amount: 200000,
          transaction_type: "expense",
          transaction_date: "2026-04-02",
          is_installment: false,
          installment_count: 1,
          is_paid: false,
        },
      ];

      let newCardBalance: number | undefined;
      let newBankBalance: number | undefined;

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockBank, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: cardTransactions, error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          upsert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validStmtId,
                  account_id: validCardId,
                  statement_month: "2026-04",
                  paid_amount: 80000,
                  payment_type: "custom_payment",
                  is_paid: true,
                },
                error: null,
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newCardBalance = payload.current_balance;
            return { eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }) };
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockImplementation((payload: { current_balance: number }) => {
            newBankBalance = payload.current_balance;
            return { eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }) };
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce({
                  data: [{ id: "cat-1", name: "Otros gastos" }],
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          insert: vi.fn().mockResolvedValueOnce({ error: null }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "custom_payment",
        amount: 80000,
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.amountPaid).toBe(80000);
        expect(result.data.updatedTransactionsCount).toBe(0); // Parcial: no marca la compra como pagada
        expect(newCardBalance).toBe(120000);
        expect(newBankBalance).toBe(420000);
      }
    });

    it("should enforce RLS/ownership: reject payment when credit card belongs to another user", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-123" } }, error: null });

      mockFrom.mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({ data: null, error: { message: "Row not found" } }),
            }),
          }),
        }),
      });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "statement_total",
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Credit card account not found or access denied");
      }
    });

    it("should enforce RLS/ownership: reject payment when origin payment account belongs to another user", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-123" } }, error: null });

      const mockCard = {
        id: validCardId,
        user_id: "user-123",
        name: "Nu",
        account_type: "credit_card",
        current_balance: 100000,
        closing_day: 15,
        payment_due_day: 5,
        is_active: true,
      };

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: null, error: { message: "Row not found" } }),
              }),
            }),
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "statement_total",
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Payment account not found or access denied");
      }
    });

    it("should allocate custom_payment deterministically (management fee -> 1-installment -> multi-installment) without marking partial items", () => {
      const allocation = allocateCustomPaymentDeterministically({
        customAmount: 80000,
        managementFeeApplied: 12000,
        candidates: [
          {
            id: "tx-multi",
            amount: 50000,
            transaction_date: "2026-04-01",
            is_installment: true,
            installment_count: 3,
          },
          {
            id: "tx-one-newer",
            amount: 40000,
            transaction_date: "2026-04-10",
            is_installment: false,
            installment_count: 1,
          },
          {
            id: "tx-one-older",
            amount: 35000,
            transaction_date: "2026-04-03",
            is_installment: false,
            installment_count: 1,
          },
        ],
      });

      // 80,000 - 12,000 (cuota manejo) = 68,000 -> cubre tx-one-older (35,000), sobran 33,000 -> no alcanza para tx-one-newer (40,000) ni tx-multi (50,000)
      expect(allocation.coveredTransactionIds).toEqual(["tx-one-older"]);
      expect(allocation.remainingBudget).toBe("33000.00");
    });

    it("should generate payment-type specific transaction description (Pago mínimo - <Tarjeta>) and persist GMF metadata", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: "user-123" } }, error: null });

      const mockCard = {
        id: validCardId,
        user_id: "user-123",
        name: "Nu",
        account_type: "credit_card",
        current_balance: 300000,
        closing_day: 15,
        payment_due_day: 5,
        management_fee: 12000,
        management_fee_type: "fixed_monthly",
        is_active: true,
      };

      const mockTaxedBank = {
        id: validBankId,
        user_id: "user-123",
        name: "Nu Ahorros",
        account_type: "bank",
        current_balance: 500000,
        has_four_per_thousand: true,
        is_active: true,
      };

      const oneInstallmentTxId = "88888888-8888-4888-a888-888888888888";
      let insertedTxPayload: Record<string, unknown> | undefined;

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockCard, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({ data: mockTaxedBank, error: null }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({
                data: [
                  {
                    id: oneInstallmentTxId,
                    account_id: validCardId,
                    description: "Supermercado",
                    amount: 88000,
                    transaction_type: "expense",
                    transaction_date: "2026-04-02",
                    is_installment: false,
                    installment_count: 1,
                    is_paid: false,
                  },
                ],
                error: null,
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            in: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          upsert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validStmtId,
                  account_id: validCardId,
                  statement_month: "2026-04",
                  paid_amount: 100000,
                  payment_type: "minimum",
                  is_paid: true,
                },
                error: null,
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce({
                  data: [{ id: "cat-1", name: "Otros gastos" }],
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          insert: vi.fn().mockImplementation((payload: Record<string, unknown>) => {
            insertedTxPayload = payload;
            return Promise.resolve({ error: null });
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-04",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "minimum",
      });

      expect(result.success).toBe(true);
      // 88,000 (1 cuota) + 12,000 (cuota manejo) = 100,000 base + 400 GMF = 100,400
      expect(insertedTxPayload?.description).toBe("Pago mínimo - Nu (2026-04)");
      expect(insertedTxPayload?.amount).toBe(100400);
      expect(insertedTxPayload?.four_per_thousand_amount).toBe(400);
      expect(insertedTxPayload?.is_four_per_thousand_applied).toBe(true);
    });
  });

  describe("Decimal comma support in custom statement payment amount", () => {
    it("parses and validates comma-decimal Monto a pagar (12345,67 and 12.345,67) without truncating cents", () => {
      const canonical = copDecimalStringToCanonical("12345,67");
      expect(canonical).toBe("12345.67");

      const validation = validateCustomPaymentAmount(canonical, "50000.00");
      expect(validation.isValid).toBe(true);

      const parsedPlain = MarkExtractAsPaidSchema.safeParse({
        statementMonth: "2026-04",
        creditCardAccountId: "22222222-2222-4222-a222-222222222222",
        paymentType: "custom_payment",
        amount: "12345,67",
      });
      expect(parsedPlain.success).toBe(true);
      if (parsedPlain.success) expect(parsedPlain.data.amount).toBe(12345.67);

      const parsedFormatted = MarkExtractAsPaidSchema.safeParse({
        statementMonth: "2026-04",
        creditCardAccountId: "22222222-2222-4222-a222-222222222222",
        paymentType: "custom_payment",
        amount: "12.345,67",
      });
      expect(parsedFormatted.success).toBe(true);
      if (parsedFormatted.success) expect(parsedFormatted.data.amount).toBe(12345.67);

      const parsedTooMany = MarkExtractAsPaidSchema.safeParse({
        statementMonth: "2026-04",
        creditCardAccountId: "22222222-2222-4222-a222-222222222222",
        paymentType: "custom_payment",
        amount: "12345,678",
      });
      expect(parsedTooMany.success).toBe(false);
    });

    it("enables allowDecimals and canonical conversion in PayStatementDialog", () => {
      const dialogPath = path.resolve(
        __dirname,
        "../../src/features/credit-cards/components/PayStatementDialog.tsx"
      );
      const content = fs.readFileSync(dialogPath, "utf-8");

      expect(content).toContain("allowDecimals");
      expect(content).toContain("copDecimalStringToCanonical");
      expect(content).not.toContain("max={Math.floor(Number(options.maxAllowedPayment");
    });

    it("keeps partial payment pending with exact remaining balance (365.245 - 326.339 = 38.906) and clears on full payment", () => {
      const partial = calculateStatementBalanceStatus({
        totalAmount: "365245.00",
        paidAmount: "326339.00",
        isPaid: false,
      });
      expect(partial.isFullyPaid).toBe(false);
      expect(partial.isPartiallyPaid).toBe(true);
      expect(partial.isPending).toBe(true);
      expect(partial.remainingAmount).toBe("38906.00");

      const full = calculateStatementBalanceStatus({
        totalAmount: "365245.00",
        paidAmount: "365245.00",
        isPaid: true,
      });
      expect(full.isFullyPaid).toBe(true);
      expect(full.isPartiallyPaid).toBe(false);
      expect(full.isPending).toBe(false);
      expect(full.remainingAmount).toBe("0.00");
    });

    it("guards all-caught-up message behind active card debt and shows ABONO PARCIAL in InstallmentProjectionsCard", () => {
      const cardPath = path.resolve(
        __dirname,
        "../../src/features/dashboard/components/InstallmentProjectionsCard.tsx"
      );
      const content = fs.readFileSync(cardPath, "utf-8");

      expect(content).toContain("totalActiveCardDebt > 0");
      expect(content).toContain("Abono parcial");
      expect(content).toContain("calculateStatementBalanceStatus");
      expect(content).toContain("`${s.account_id}_${s.statement_month}`");
      expect(content).not.toContain("set.add(s.statement_month)");
      expect(content).toContain("¡Estás al día! No tienes extractos pendientes de pago");
    });

    it("includes management fee only after statement closing_date without duplicating posted fee", () => {
      const openStatement = {
        closing_date: "2026-12-15",
        total_amount: "477897.00",
        installments_amount: "465897.00",
        management_fee_amount: "12000.00",
        paid_amount: "0.00",
        is_paid: false,
      };

      // Pre-corte (hoy < 2026-12-15): no suma cuota proyectada no facturada
      const preCutoff = calculateEffectiveCardDebt({
        cardCurrentBalance: "465897.00",
        statements: [openStatement],
        todayDate: "2026-12-14",
      });
      expect(preCutoff.effectiveDebt).toBe("465897.00");
      expect(preCutoff.includedUnpostedFee).toBe("0.00");

      // Post-corte cuando current_balance aún no refleja la cuota de 12.000
      const postCutoffUnposted = calculateEffectiveCardDebt({
        cardCurrentBalance: "465897.00",
        statements: [openStatement],
        todayDate: "2026-12-23",
      });
      expect(postCutoffUnposted.effectiveDebt).toBe("477897.00");
      expect(postCutoffUnposted.includedUnpostedFee).toBe("12000.00");

      // Post-corte cuando current_balance YA incluye la cuota (cero doble conteo)
      const postCutoffAlreadyPosted = calculateEffectiveCardDebt({
        cardCurrentBalance: "477897.00",
        statements: [openStatement],
        todayDate: "2026-12-23",
      });
      expect(postCutoffAlreadyPosted.effectiveDebt).toBe("477897.00");
      expect(postCutoffAlreadyPosted.includedUnpostedFee).toBe("0.00");
    });
  });
});
