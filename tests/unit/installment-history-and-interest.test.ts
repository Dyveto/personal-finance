import { describe, it, expect, vi, beforeEach } from "vitest";
import Decimal from "decimal.js";
import {
  evaluateInstallmentDateCoherence,
  projectTransactionInstallments,
  projectPendingInstallments,
} from "@/lib/finance/projections";
import {
  convertEaToMonthlyRate,
  estimateMonthlyInterest,
} from "@/lib/finance/interest";
import { addMoney } from "@/lib/finance/money";
import { calculateFourPerThousand } from "@/lib/finance/four-per-thousand";
import { createInstallmentPurchase } from "@/features/transactions/actions/transaction-actions";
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

describe("QA & Security: Deuda Diferida Iniciada, Intereses, Pagos con 4x1000 y RLS", () => {
  const validUserId = "11111111-1111-4111-a111-111111111111";
  const validCardId = "33333333-3333-4333-a333-333333333333";
  const validBankId = "22222222-2222-4222-a222-222222222222";
  const validCategoryId = "44444444-4444-4444-a444-444444444444";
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

  describe("1. Deuda diferida ya iniciada (ej. 4/12) y conservación decimal COP", () => {
    it("marca cuotas 1..4 como settled_opening y proyecta únicamente 5..12 como pending", () => {
      const tx = {
        id: validTxId,
        account_id: validCardId,
        description: "Portátil trabajo",
        amount: 1200000,
        transaction_date: "2026-08-10",
        is_installment: true,
        installment_count: 12,
        paid_installments_count: 4,
      };
      const card = {
        id: validCardId,
        name: "Nu Tarjeta",
        closing_day: 15,
        payment_due_day: 5,
      };

      const allInstallments = projectTransactionInstallments(tx, card);
      expect(allInstallments).toHaveLength(12);

      const historical = allInstallments.filter((p) => p.status === "settled_opening");
      const pending = projectPendingInstallments(tx, card);

      expect(historical).toHaveLength(4);
      expect(historical.map((h) => h.installmentNumber)).toEqual([1, 2, 3, 4]);
      expect(historical.every((h) => h.isHistoricalOpening === true)).toBe(true);

      expect(pending).toHaveLength(8);
      expect(pending.map((p) => p.installmentNumber)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
      expect(pending.every((p) => p.isHistoricalOpening === false)).toBe(true);

      const totalProjected = allInstallments.reduce(
        (acc, item) => acc.plus(item.amount),
        new Decimal(0)
      );
      expect(totalProjected.toFixed(2)).toBe("1200000.00");
    });

    it("createInstallmentPurchase suma solo el saldo pendiente (8/12) a la deuda sin crear egresos históricos", async () => {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const insertedTx = {
        id: validTxId,
        user_id: validUserId,
        account_id: validCardId,
        category_id: validCategoryId,
        description: "Curso anual",
        amount: 1200000,
        transaction_type: "expense",
        transaction_date: "2026-10-05",
        is_installment: true,
        installment_count: 12,
        paid_installments_count: 4,
        historical_paid_amount: 400000,
        is_already_started: true,
      };

      const updateBalanceMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });

      const insertTxMock = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValueOnce({ data: insertedTx, error: null }),
        }),
      });

      mockFrom
        // 1. accounts lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validCardId,
                    account_type: "credit_card",
                    current_balance: 100000,
                    credit_limit: 5000000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. categories lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: validCategoryId, category_type: "expense" },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. transactions insert
        .mockReturnValueOnce({ insert: insertTxMock })
        // 4. accounts balance update
        .mockReturnValueOnce({ update: updateBalanceMock });

      const result = await createInstallmentPurchase({
        account_id: validCardId,
        category_id: validCategoryId,
        description: "Curso anual",
        amount: 1200000,
        transaction_date: "2026-10-05",
        installment_count: 12,
        paid_installments_count: 4,
      });

      expect(result.success).toBe(true);
      expect(insertTxMock).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: validUserId,
          installment_count: 12,
          paid_installments_count: 4,
          historical_paid_amount: 400000,
          is_already_started: true,
        })
      );
      // 100,000 previos + 800,000 pendientes = 900,000 (no 1,300,000)
      expect(updateBalanceMock).toHaveBeenCalledWith({
        current_balance: 900000,
      });
    });

    it("rechaza cuotas inválidas (paid_installments_count >= installment_count o negativas)", async () => {
      mockGetUser.mockResolvedValue({
        data: { user: { id: validUserId } },
        error: null,
      });

      const equalResult = await createInstallmentPurchase({
        account_id: validCardId,
        category_id: validCategoryId,
        description: "Compra inválida",
        amount: 300000,
        transaction_date: "2026-10-05",
        installment_count: 3,
        paid_installments_count: 3,
      });
      expect(equalResult.success).toBe(false);

      const greaterResult = await createInstallmentPurchase({
        account_id: validCardId,
        category_id: validCategoryId,
        description: "Compra inválida",
        amount: 300000,
        transaction_date: "2026-10-05",
        installment_count: 3,
        paid_installments_count: 5,
      });
      expect(greaterResult.success).toBe(false);

      const negativeResult = await createInstallmentPurchase({
        account_id: validCardId,
        category_id: validCategoryId,
        description: "Compra inválida",
        amount: 300000,
        transaction_date: "2026-10-05",
        installment_count: 3,
        paid_installments_count: -1,
      });
      expect(negativeResult.success).toBe(false);
    });
  });

  describe("2. Estimación decimal de intereses vs. conciliación de corte", () => {
    it("convierte tasa E.A. a M.V. con Decimal.js sin errores de punto flotante", () => {
      const mv = convertEaToMonthlyRate(28);
      // (1.28)^(1/12) - 1 = 0.0207847... => 2.0785%
      expect(mv).toBe("2.0785");
      expect(convertEaToMonthlyRate(0)).toBe("0.0000");
      expect(convertEaToMonthlyRate(-5)).toBe("0.0000");
    });

    it("calcula interés estimado en fixed_rate y variable_ea sin tasas hardcodeadas", () => {
      const fixed = estimateMonthlyInterest({
        principalBalance: 1000000,
        interestMode: "fixed_rate",
        declaredRate: 2.15,
      });
      expect(fixed.effectiveMonthlyRatePercent).toBe("2.1500");
      expect(fixed.estimatedInterest).toBe("21500.00");
      expect(fixed.totalFinancialCharges).toBe("21500.00");

      const ea = estimateMonthlyInterest({
        principalBalance: 1000000,
        interestMode: "variable_ea",
        declaredRate: 28,
      });
      expect(ea.effectiveMonthlyRatePercent).toBe("2.0785");
      expect(ea.estimatedInterest).toBe("20785.00");
      expect(ea.totalFinancialCharges).toBe("20785.00");
    });

    it("prioriza intereses reales facturados en conciliación de corte y suma seguros", () => {
      const reconciled = estimateMonthlyInterest({
        principalBalance: 1000000,
        interestMode: "fixed_rate",
        declaredRate: 2.15, // estimaría 21.500,00
        billedInterestAmount: 19850, // valor real del extracto
        billedInsuranceAmount: 4500, // seguro facturado
      });

      expect(reconciled.estimatedInterest).toBe("21500.00");
      expect(reconciled.billedInterest).toBe("19850.00");
      expect(reconciled.billedInsurance).toBe("4500.00");
      // Conciliación: usa el interés real facturado + seguro
      expect(reconciled.totalFinancialCharges).toBe("24350.00");
    });

    it("retorna 0.00 en modo none salvo seguro facturado", () => {
      const noneMode = estimateMonthlyInterest({
        principalBalance: 1000000,
        interestMode: "none",
        declaredRate: 2.5,
      });
      expect(noneMode.estimatedInterest).toBe("0.00");
      expect(noneMode.totalFinancialCharges).toBe("0.00");
    });
  });

  describe("3. Generación y reversión de transacción de pago con 4x1000", () => {
    it("rechaza pago si el saldo alcanza para el abono pero NO para abono + 4x1000", async () => {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validCardId,
                    user_id: validUserId,
                    name: "Visa Oro",
                    account_type: "credit_card",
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
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validBankId,
                    user_id: validUserId,
                    name: "Nu Ahorros",
                    account_type: "bank",
                    current_balance: 200500, // Alcanza para 200.000, NO para 200.000 + 800 (4x1000)
                    has_four_per_thousand: true,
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
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-10",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "custom_payment",
        amount: 200000,
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Saldo insuficiente");
        expect(result.error).toContain("4x1000");
      }
    });

    it("genera transacción específica de pago, debita monto + 4x1000 y luego revierte limpiamente", async () => {
      // Paso A: Aplicar pago con 4x1000
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const gmf = calculateFourPerThousand("250000.00", true, "expense");
      expect(gmf).toBe("1000.00");
      expect(addMoney("250000.00", gmf)).toBe("251000.00");

      const insertTxMock = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValueOnce({
            data: { id: validTxId, amount: 251000, four_per_thousand_amount: 1000 },
            error: null,
          }),
        }),
      });
      const updateBankPayMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });
      const updateCardPayMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });

      mockFrom
        // 1. card lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validCardId,
                    user_id: validUserId,
                    name: "Visa Oro",
                    account_type: "credit_card",
                    current_balance: 500000,
                    closing_day: 15,
                    payment_due_day: 5,
                    management_fee: 0,
                    management_fee_type: "exempt",
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. source bank lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validBankId,
                    user_id: validUserId,
                    name: "Nu Ahorros",
                    account_type: "bank",
                    current_balance: 1000000,
                    has_four_per_thousand: true,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. card transactions
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        })
        // 4. upsert statement
        .mockReturnValueOnce({
          upsert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validStmtId,
                  account_id: validCardId,
                  user_id: validUserId,
                  statement_month: "2026-10",
                  is_paid: true,
                  paid_amount: 250000,
                  payment_type: "custom_payment",
                  payment_account_id: validBankId,
                  payment_four_per_thousand_amount: 1000,
                },
                error: null,
              }),
            }),
          }),
        })
        // 5. reduce card debt
        .mockReturnValueOnce({ update: updateCardPayMock })
        // 6. debit origin bank account
        .mockReturnValueOnce({ update: updateBankPayMock })
        // 7. categories lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValueOnce({
                  data: [{ id: validCategoryId, name: "Pago Tarjetas" }],
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 8. insert payment transaction
        .mockReturnValueOnce({ insert: insertTxMock })
        // 9. link payment_transaction_id on statement
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        });

      const payResult = await markExtractAsPaid({
        statementMonth: "2026-10",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "custom_payment",
        amount: 250000,
      });

      expect(payResult.success).toBe(true);
      expect(insertTxMock).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: validUserId,
          account_id: validBankId,
          amount: 251000,
          four_per_thousand_amount: 1000,
          is_four_per_thousand_applied: true,
          transaction_type: "expense",
          description: "Abono a tarjeta - Visa Oro (2026-10)",
        })
      );
      expect(updateBankPayMock).toHaveBeenCalledWith({ current_balance: 749000 });
      expect(updateCardPayMock).toHaveBeenCalledWith({ current_balance: 250000 });

      // Paso B: Revertir pago y verificar restauración de cuenta + 4x1000 + tarjeta + borrado de tx
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const deleteTxMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });
      const updateBankRevertMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });
      const updateCardRevertMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });

      mockFrom
        // 1. statement lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validStmtId,
                    user_id: validUserId,
                    account_id: validCardId,
                    statement_month: "2026-10",
                    is_paid: true,
                    paid_amount: 250000,
                    total_amount: 250000,
                    payment_account_id: validBankId,
                    payment_transaction_id: validTxId,
                    payment_four_per_thousand_amount: 1000,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. card lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validCardId,
                    user_id: validUserId,
                    current_balance: 250000,
                    closing_day: 15,
                    payment_due_day: 5,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. linked transaction lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validTxId,
                    amount: 251000,
                    four_per_thousand_amount: 1000,
                    account_id: validBankId,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. delete linked transaction
        .mockReturnValueOnce({ delete: deleteTxMock })
        // 5. source account lookup
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validBankId,
                    user_id: validUserId,
                    current_balance: 749000,
                    has_four_per_thousand: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 6. reimburse bank account (749.000 + 251.000 = 1.000.000)
        .mockReturnValueOnce({ update: updateBankRevertMock })
        // 7. restore card debt (250.000 + 250.000 = 500.000)
        .mockReturnValueOnce({ update: updateCardRevertMock })
        // 8. mark statement unpaid
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValueOnce({
                    data: { id: validStmtId, is_paid: false },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        })
        // 9. fetch transactions to restore paid flags
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
            }),
          }),
        });

      const revertResult = await revertStatementPayment({ statementId: validStmtId });
      expect(revertResult.success).toBe(true);
      expect(deleteTxMock).toHaveBeenCalled();
      expect(updateBankRevertMock).toHaveBeenCalledWith({ current_balance: 1000000 });
      expect(updateCardRevertMock).toHaveBeenCalledWith({ current_balance: 500000 });
    });
  });

  describe("4. Seguridad: Ownership / RLS en cuenta origen y tarjeta (Anti-IDOR)", () => {
    it("bloquea createInstallmentPurchase si la tarjeta pertenece a otro usuario", async () => {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const eqUserSpy = vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValueOnce({
          data: null,
          error: { message: "No rows found" },
        }),
      });
      const eqIdSpy = vi.fn().mockReturnValue({ eq: eqUserSpy });

      mockFrom.mockReturnValueOnce({
        select: vi.fn().mockReturnValue({ eq: eqIdSpy }),
      });

      const result = await createInstallmentPurchase({
        account_id: validCardId,
        category_id: validCategoryId,
        description: "Intento IDOR",
        amount: 400000,
        transaction_date: "2026-10-05",
        installment_count: 4,
        paid_installments_count: 1,
      });

      expect(result.success).toBe(false);
      expect(eqUserSpy).toHaveBeenCalledWith("user_id", validUserId);
    });

    it("bloquea markExtractAsPaid si la cuenta origen pertenece a otro usuario", async () => {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const eqOriginUserSpy = vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValueOnce({
          data: null,
          error: { message: "RLS denied" },
        }),
      });

      mockFrom
        // Tarjeta sí pertenece al usuario
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validCardId,
                    user_id: validUserId,
                    account_type: "credit_card",
                    current_balance: 500000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // Cuenta origen pertenece a otro usuario
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ eq: eqOriginUserSpy }),
          }),
        });

      const result = await markExtractAsPaid({
        statementMonth: "2026-10",
        creditCardAccountId: validCardId,
        paymentAccountId: validBankId,
        paymentType: "custom_payment",
        amount: 100000,
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Payment account not found or access denied");
      }
      expect(eqOriginUserSpy).toHaveBeenCalledWith("user_id", validUserId);
    });
  });

  describe("5. Coherencia de fechas y anclaje de cuotas avanzadas", () => {
    it("compra normal a cuotas (0 pagadas) es coherente y proyecta meses secuenciales", () => {
      const res = evaluateInstallmentDateCoherence({
        transactionDate: "2026-12-23",
        closingDay: 15,
        paymentDueDay: 4,
        totalInstallments: 6,
        paidInstallmentsCount: 0,
        referenceDate: "2026-12-23",
      });

      expect(res.isCoherent).toBe(true);
      expect(res.warning).toBeNull();
      expect(res.firstPendingStatementMonth).toBe("2027-01");
      expect(res.lastPendingStatementMonth).toBe("2027-06");
      expect(res.pendingStatementMonths).toHaveLength(6);
    });

    it("compra ya iniciada con tolerancia razonable cerca del día de corte no lanza falsa alarma", () => {
      const res = evaluateInstallmentDateCoherence({
        transactionDate: "2026-11-14",
        closingDay: 15,
        paymentDueDay: 4,
        totalInstallments: 6,
        paidInstallmentsCount: 2,
        referenceDate: "2026-12-23",
      });

      expect(res.isCoherent).toBe(true);
      expect(res.warning).toBeNull();
      expect(res.isFuturePurchaseWithPaid).toBe(false);
    });

    it("compra con cuotas avanzadas y fecha incoherente emite advertencia y evita desfase 2027-06..2027-10", () => {
      const res = evaluateInstallmentDateCoherence({
        transactionDate: "2026-12-23",
        closingDay: 15,
        paymentDueDay: 4,
        totalInstallments: 10,
        paidInstallmentsCount: 5,
        referenceDate: "2026-12-23",
      });

      expect(res.isCoherent).toBe(false);
      expect(res.warning).toContain("5 cuota(s) ya pagada(s)");
      expect(res.firstPendingStatementMonth).toBe("2027-01");
      expect(res.lastPendingStatementMonth).toBe("2027-05");

      const pending = projectPendingInstallments(
        {
          id: "tx-adv",
          description: "Compra avanzada",
          amount: 1000000,
          transaction_date: "2026-12-23",
          is_installment: true,
          installment_count: 10,
          paid_installments_count: 5,
        },
        { id: validCardId, name: "Nu credito", closing_day: 15, payment_due_day: 4 },
        { referenceDate: "2026-12-23" }
      );

      expect(pending).toHaveLength(5);
      expect(pending[0].installmentNumber).toBe(6);
      expect(pending[0].statementMonth).toBe("2027-01");
      expect(pending[4].installmentNumber).toBe(10);
      expect(pending[4].statementMonth).toBe("2027-05");
    });
  });
});
