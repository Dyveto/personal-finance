import { describe, it, expect, vi, beforeEach } from "vitest";
import { CreateTransactionSchema } from "@/lib/validations/finance";
import {
  createTransaction,
  updateTransaction,
  deleteTransaction,
  type TransactionRow,
} from "@/features/transactions/actions/transaction-actions";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

describe("QA & Security: Transferencias entre cuentas, 4x1000, Reversión, RLS y KPIs", () => {
  const validUserId = "11111111-1111-4111-a111-111111111111";
  const bancolombiaId = "22222222-2222-4222-a222-222222222222";
  const nequiId = "33333333-3333-4333-a333-333333333333";
  const nuId = "44444444-4444-4444-a444-444444444444";
  const cashId = "55555555-5555-4555-a555-555555555555";
  const foreignAccountId = "66666666-6666-4666-a666-666666666666";
  const categoryId = "77777777-7777-4777-a777-777777777777";
  const txId = "88888888-8888-4888-a888-888888888888";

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

  describe("1. Transferencia Bancolombia -> Nequi (sin 4x1000) y Nu -> Nequi (con 4x1000)", () => {
    it("Bancolombia -> Nequi (exenta): debita 200.000 en origen y acredita 200.000 en destino", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const insertTxMock = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValueOnce({
            data: {
              id: txId,
              user_id: validUserId,
              account_id: bancolombiaId,
              destination_account_id: nequiId,
              category_id: categoryId,
              amount: 200000,
              transaction_type: "transfer",
              four_per_thousand_amount: null,
              is_four_per_thousand_applied: false,
            },
            error: null,
          }),
        }),
      });

      mockFrom
        // 1. origin account (Bancolombia exenta)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: bancolombiaId,
                    account_type: "bank",
                    current_balance: 1000000,
                    is_active: true,
                    has_four_per_thousand: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. destination account (Nequi)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: nequiId,
                    account_type: "bank",
                    current_balance: 50000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. category lookup (resolveCategoryId)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: categoryId, category_type: "expense", is_active: true },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. insert transfer
        .mockReturnValueOnce({ insert: insertTxMock })
        // 5. debit origin
        .mockReturnValueOnce({ update: updateOriginMock })
        // 6. credit destination
        .mockReturnValueOnce({ update: updateDestMock });

      const result = await createTransaction({
        account_id: bancolombiaId,
        destination_account_id: nequiId,
        category_id: categoryId,
        description: "Envío a Nequi",
        amount: 200000,
        transaction_type: "transfer",
        transaction_date: "2026-10-15",
      });

      expect(result.success).toBe(true);
      expect(updateOriginMock).toHaveBeenCalledWith({ current_balance: 800000 });
      expect(updateDestMock).toHaveBeenCalledWith({ current_balance: 250000 });
    });

    it("Nu ahorros -> Nequi (gravada 4x1000): debita 200.800 solo en Nu y acredita 200.000 en Nequi", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const insertTxMock = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValueOnce({
            data: {
              id: txId,
              user_id: validUserId,
              account_id: nuId,
              destination_account_id: nequiId,
              category_id: categoryId,
              amount: 200800,
              transaction_type: "transfer",
              four_per_thousand_amount: 800,
              is_four_per_thousand_applied: true,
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
                    id: nuId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                    has_four_per_thousand: true,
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
                    id: nequiId,
                    account_type: "bank",
                    current_balance: 100000,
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
                  data: { id: categoryId, category_type: "expense", is_active: true },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({ insert: insertTxMock })
        .mockReturnValueOnce({ update: updateOriginMock })
        .mockReturnValueOnce({ update: updateDestMock });

      const result = await createTransaction({
        account_id: nuId,
        destination_account_id: nequiId,
        category_id: categoryId,
        description: "Traslado Nu a Nequi",
        amount: 200000,
        transaction_type: "transfer",
        transaction_date: "2026-10-15",
      });

      expect(result.success).toBe(true);
      expect(insertTxMock).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 200800,
          four_per_thousand_amount: 800,
          is_four_per_thousand_applied: true,
          destination_account_id: nequiId,
        })
      );
      expect(updateOriginMock).toHaveBeenCalledWith({ current_balance: 299200 });
      expect(updateDestMock).toHaveBeenCalledWith({ current_balance: 300000 });
    });
  });

  describe("2. Bloqueos: misma cuenta, saldo insuficiente e IDOR en destino", () => {
    it("rechaza transferencia a la misma cuenta en CreateTransactionSchema", () => {
      const parsed = CreateTransactionSchema.safeParse({
        account_id: bancolombiaId,
        destination_account_id: bancolombiaId,
        description: "Auto-transferencia",
        amount: 100000,
        transaction_type: "transfer",
        transaction_date: "2026-10-15",
      });
      expect(parsed.success).toBe(false);
    });

    it("rechaza transferencia cuando el saldo alcanza para el monto pero NO para monto + 4x1000", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: nuId,
                    account_type: "bank",
                    current_balance: 200500, // No alcanza para 200.000 + 800 (4x1000)
                    is_active: true,
                    has_four_per_thousand: true,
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
                    id: nequiId,
                    account_type: "bank",
                    current_balance: 0,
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
                  data: { id: categoryId, category_type: "expense", is_active: true },
                  error: null,
                }),
              }),
            }),
          }),
        });

      const result = await createTransaction({
        account_id: nuId,
        destination_account_id: nequiId,
        category_id: categoryId,
        description: "Sin saldo para GMF",
        amount: 200000,
        transaction_type: "transfer",
        transaction_date: "2026-10-15",
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("Saldo insuficiente");
      }
    });

    it("bloquea IDOR si destination_account_id pertenece a otro usuario", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const eqDestUserSpy = vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValueOnce({
          data: null,
          error: { message: "RLS denied" },
        }),
      });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: bancolombiaId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                    has_four_per_thousand: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ eq: eqDestUserSpy }),
          }),
        });

      const result = await createTransaction({
        account_id: bancolombiaId,
        destination_account_id: foreignAccountId,
        category_id: categoryId,
        description: "Intento IDOR destino",
        amount: 100000,
        transaction_type: "transfer",
        transaction_date: "2026-10-15",
      });

      expect(result.success).toBe(false);
      expect(eqDestUserSpy).toHaveBeenCalledWith("user_id", validUserId);
    });
  });

  describe("3. Edición con cambio de cuentas y reversión al eliminar", () => {
    it("updateTransaction revierte origen (+GMF) y destino anteriores al cambiar ambas cuentas", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateOldOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateNewOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateOldDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateNewDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });

      mockFrom
        // 1. existingTx (Nu -> Nequi, 200.800 total con 800 GMF)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: txId,
                    user_id: validUserId,
                    account_id: nuId,
                    destination_account_id: nequiId,
                    category_id: categoryId,
                    description: "Traslado",
                    amount: 200800,
                    transaction_type: "transfer",
                    transaction_date: "2026-10-15",
                    is_installment: false,
                    installment_count: 1,
                    is_paid: false,
                    four_per_thousand_amount: 800,
                    is_four_per_thousand_applied: true,
                    notes: null,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 1b. category lookup (when transaction_type is passed)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: categoryId, category_type: "expense", is_active: true },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. target origin (Bancolombia exenta)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: bancolombiaId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                    has_four_per_thousand: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. target dest (Efectivo)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: cashId,
                    account_type: "cash",
                    current_balance: 100000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. update tx
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValueOnce({
                    data: {
                      id: txId,
                      user_id: validUserId,
                      account_id: bancolombiaId,
                      destination_account_id: cashId,
                      category_id: categoryId,
                      description: "Traslado",
                      amount: 150000,
                      transaction_type: "transfer",
                      transaction_date: "2026-10-15",
                      is_installment: false,
                      installment_count: 1,
                      is_paid: false,
                      four_per_thousand_amount: null,
                      is_four_per_thousand_applied: false,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        })
        // 5. old origin lookup (Nu, saldo 299.200)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: nuId, account_type: "bank", current_balance: 299200 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 6. revert old origin (299.200 + 200.800 = 500.000)
        .mockReturnValueOnce({ update: updateOldOriginMock })
        // 7. apply new origin (500.000 - 150.000 = 350.000)
        .mockReturnValueOnce({ update: updateNewOriginMock })
        // 8. old dest lookup (Nequi, saldo 300.000)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: nequiId, account_type: "bank", current_balance: 300000 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 9. revert old dest (300.000 - 200.000 = 100.000)
        .mockReturnValueOnce({ update: updateOldDestMock })
        // 10. credit new dest (100.000 + 150.000 = 250.000)
        .mockReturnValueOnce({ update: updateNewDestMock });

      const result = await updateTransaction(txId, {
        account_id: bancolombiaId,
        destination_account_id: cashId,
        amount: 150000,
        transaction_type: "transfer",
      });

      expect(result.success).toBe(true);
      expect(updateOldOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 500000 })
      );
      expect(updateNewOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 350000 })
      );
      expect(updateOldDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 100000 })
      );
      expect(updateNewDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 250000 })
      );
    });

    it("updateTransaction revierte y aplica correctamente al cambiar solo la cuenta origen (Bancolombia -> Nu con 4x1000)", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateOldOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateNewOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });

      mockFrom
        // 1. existingTx (Bancolombia -> Nequi por 100.000 sin GMF)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: txId,
                    user_id: validUserId,
                    account_id: bancolombiaId,
                    destination_account_id: nequiId,
                    category_id: categoryId,
                    description: "Envío",
                    amount: 100000,
                    transaction_type: "transfer",
                    transaction_date: "2026-10-15",
                    is_installment: false,
                    installment_count: 1,
                    is_paid: false,
                    four_per_thousand_amount: null,
                    is_four_per_thousand_applied: false,
                    notes: null,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. target origin (Nu con 4x1000, saldo 500.000)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: nuId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                    has_four_per_thousand: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. target dest (mismo Nequi, saldo 300.000)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: nequiId,
                    account_type: "bank",
                    current_balance: 300000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. update tx (100.400 con 400 GMF)
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValueOnce({
                    data: {
                      id: txId,
                      user_id: validUserId,
                      account_id: nuId,
                      destination_account_id: nequiId,
                      category_id: categoryId,
                      description: "Envío",
                      amount: 100400,
                      transaction_type: "transfer",
                      transaction_date: "2026-10-15",
                      is_installment: false,
                      installment_count: 1,
                      is_paid: false,
                      four_per_thousand_amount: 400,
                      is_four_per_thousand_applied: true,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        })
        // 5. old origin lookup (Bancolombia, saldo 400.000)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: bancolombiaId, account_type: "bank", current_balance: 400000 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 6. revert Bancolombia (400.000 + 100.000 = 500.000)
        .mockReturnValueOnce({ update: updateOldOriginMock })
        // 7. debit Nu (500.000 - 100.400 = 399.600)
        .mockReturnValueOnce({ update: updateNewOriginMock })
        // 8. adjust same dest (300.000 - 100.000 + 100.000 = 300.000)
        .mockReturnValueOnce({ update: updateDestMock });

      const res = await updateTransaction(txId, { account_id: nuId });
      expect(res.success).toBe(true);
      expect(updateOldOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 500000 })
      );
      expect(updateNewOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 399600 })
      );
      expect(updateDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 300000 })
      );
    });

    it("updateTransaction revierte destino anterior y acredita nuevo destino al cambiar solo destination_account_id", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateSameOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateOldDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateNewDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });

      mockFrom
        // 1. existingTx (Nu -> Nequi por 100.400 con 400 GMF)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: txId,
                    user_id: validUserId,
                    account_id: nuId,
                    destination_account_id: nequiId,
                    category_id: categoryId,
                    description: "Envío",
                    amount: 100400,
                    transaction_type: "transfer",
                    transaction_date: "2026-10-15",
                    is_installment: false,
                    installment_count: 1,
                    is_paid: false,
                    four_per_thousand_amount: 400,
                    is_four_per_thousand_applied: true,
                    notes: null,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. target origin (mismo Nu, saldo 399.600)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: nuId,
                    account_type: "bank",
                    current_balance: 399600,
                    is_active: true,
                    has_four_per_thousand: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. target dest (Efectivo, saldo 50.000)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: cashId,
                    account_type: "cash",
                    current_balance: 50000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. update tx
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValueOnce({
                    data: {
                      id: txId,
                      user_id: validUserId,
                      account_id: nuId,
                      destination_account_id: cashId,
                      category_id: categoryId,
                      description: "Envío",
                      amount: 100400,
                      transaction_type: "transfer",
                      transaction_date: "2026-10-15",
                      is_installment: false,
                      installment_count: 1,
                      is_paid: false,
                      four_per_thousand_amount: 400,
                      is_four_per_thousand_applied: true,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        })
        // 5. same origin update (399.600 + 100.400 - 100.400 = 399.600)
        .mockReturnValueOnce({ update: updateSameOriginMock })
        // 6. old dest lookup (Nequi, saldo 300.000)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: nequiId, account_type: "bank", current_balance: 300000 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 7. revert Nequi (300.000 - 100.000 = 200.000)
        .mockReturnValueOnce({ update: updateOldDestMock })
        // 8. credit Efectivo (50.000 + 100.000 = 150.000)
        .mockReturnValueOnce({ update: updateNewDestMock });

      const res = await updateTransaction(txId, { destination_account_id: cashId });
      expect(res.success).toBe(true);
      expect(updateSameOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 399600 })
      );
      expect(updateOldDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 200000 })
      );
      expect(updateNewDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 150000 })
      );
    });

    it("updateTransaction cambia solo destination_account_id (Bancolombia -> Nequi a Bancolombia -> Efectivo sin 4x1000)", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateSameOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateOldDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateNewDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: txId,
                    user_id: validUserId,
                    account_id: bancolombiaId,
                    destination_account_id: nequiId,
                    category_id: categoryId,
                    description: "Envío",
                    amount: 150000,
                    transaction_type: "transfer",
                    transaction_date: "2026-10-15",
                    is_installment: false,
                    installment_count: 1,
                    is_paid: false,
                    four_per_thousand_amount: null,
                    is_four_per_thousand_applied: false,
                    notes: null,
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
                    id: bancolombiaId,
                    account_type: "bank",
                    current_balance: 350000,
                    is_active: true,
                    has_four_per_thousand: false,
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
                    id: cashId,
                    account_type: "cash",
                    current_balance: 20000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValueOnce({
                    data: {
                      id: txId,
                      user_id: validUserId,
                      account_id: bancolombiaId,
                      destination_account_id: cashId,
                      category_id: categoryId,
                      description: "Envío",
                      amount: 150000,
                      transaction_type: "transfer",
                      transaction_date: "2026-10-15",
                      is_installment: false,
                      installment_count: 1,
                      is_paid: false,
                      four_per_thousand_amount: null,
                      is_four_per_thousand_applied: false,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({ update: updateSameOriginMock })
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: nequiId, account_type: "bank", current_balance: 250000 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({ update: updateOldDestMock })
        .mockReturnValueOnce({ update: updateNewDestMock });

      const res = await updateTransaction(txId, { destination_account_id: cashId });
      expect(res.success).toBe(true);
      expect(updateSameOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 350000 })
      );
      expect(updateOldDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 100000 })
      );
      expect(updateNewDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 170000 })
      );
    });

    it("updateTransaction cambia solo account_id de Nu (con 4x1000) a Bancolombia (exenta)", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateOldOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateNewOriginMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateDestMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: txId,
                    user_id: validUserId,
                    account_id: nuId,
                    destination_account_id: nequiId,
                    category_id: categoryId,
                    description: "Envío",
                    amount: 100400,
                    transaction_type: "transfer",
                    transaction_date: "2026-10-15",
                    is_installment: false,
                    installment_count: 1,
                    is_paid: false,
                    four_per_thousand_amount: 400,
                    is_four_per_thousand_applied: true,
                    notes: null,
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
                    id: bancolombiaId,
                    account_type: "bank",
                    current_balance: 500000,
                    is_active: true,
                    has_four_per_thousand: false,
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
                    id: nequiId,
                    account_type: "bank",
                    current_balance: 300000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValueOnce({
                    data: {
                      id: txId,
                      user_id: validUserId,
                      account_id: bancolombiaId,
                      destination_account_id: nequiId,
                      category_id: categoryId,
                      description: "Envío",
                      amount: 100000,
                      transaction_type: "transfer",
                      transaction_date: "2026-10-15",
                      is_installment: false,
                      installment_count: 1,
                      is_paid: false,
                      four_per_thousand_amount: null,
                      is_four_per_thousand_applied: false,
                    },
                    error: null,
                  }),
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
                  data: { id: nuId, account_type: "bank", current_balance: 399600 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({ update: updateOldOriginMock })
        .mockReturnValueOnce({ update: updateNewOriginMock })
        .mockReturnValueOnce({ update: updateDestMock });

      const res = await updateTransaction(txId, { account_id: bancolombiaId });
      expect(res.success).toBe(true);
      expect(updateOldOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 500000 })
      );
      expect(updateNewOriginMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 400000 })
      );
      expect(updateDestMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 300000 })
      );
    });

    it("updateTransaction rechaza edición por saldo insuficiente en la nueva cuenta origen (sin mutar BD)", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const txUpdateSpy = vi.fn();

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: txId,
                    user_id: validUserId,
                    account_id: bancolombiaId,
                    destination_account_id: nequiId,
                    category_id: categoryId,
                    description: "Envío",
                    amount: 200000,
                    transaction_type: "transfer",
                    transaction_date: "2026-10-15",
                    is_installment: false,
                    installment_count: 1,
                    is_paid: false,
                    four_per_thousand_amount: null,
                    is_four_per_thousand_applied: false,
                    notes: null,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // Nueva cuenta origen Nu con 200.500 (insuficiente para 200.000 + 800 de 4x1000)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: nuId,
                    account_type: "bank",
                    current_balance: 200500,
                    is_active: true,
                    has_four_per_thousand: true,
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
                    id: cashId,
                    account_type: "cash",
                    current_balance: 10000,
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        .mockReturnValueOnce({ update: txUpdateSpy });

      const res = await updateTransaction(txId, {
        account_id: nuId,
        destination_account_id: cashId,
        amount: 200000,
      });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error).toContain("Saldo insuficiente");
      }
      expect(txUpdateSpy).not.toHaveBeenCalled();
    });

    it("deleteTransaction revierte origen (+4x1000) y destino de una transferencia", async () => {
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

      const updateOriginRevertMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });
      const updateDestRevertMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
      });

      mockFrom
        // 1. fetch transaction
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: txId,
                    user_id: validUserId,
                    account_id: nuId,
                    destination_account_id: nequiId,
                    amount: 200800,
                    transaction_type: "transfer",
                    four_per_thousand_amount: 800,
                    is_four_per_thousand_applied: true,
                    is_paid: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 2. origin account
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: nuId, account_type: "bank", current_balance: 299200 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 3. destination account
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: { id: nequiId, account_type: "bank", current_balance: 300000 },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. delete tx
        .mockReturnValueOnce({
          delete: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
          }),
        })
        // 5. restore origin (299.200 + 200.800 = 500.000)
        .mockReturnValueOnce({ update: updateOriginRevertMock })
        // 6. revert dest (300.000 - 200.000 = 100.000)
        .mockReturnValueOnce({ update: updateDestRevertMock });

      const result = await deleteTransaction(txId);
      expect(result.success).toBe(true);
      expect(updateOriginRevertMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 500000 })
      );
      expect(updateDestRevertMock).toHaveBeenCalledWith(
        expect.objectContaining({ current_balance: 100000 })
      );
    });
  });

  describe("4. No inflación de ingresos/gastos en KPIs", () => {
    it("excluye el principal de transferencias de Ingresos y Gastos y suma solo el 4x1000 real", () => {
      const sample: Array<
        Pick<
          TransactionRow,
          "amount" | "transaction_type" | "four_per_thousand_amount" | "is_four_per_thousand_applied"
        >
      > = [
        {
          amount: 1000000,
          transaction_type: "income",
          four_per_thousand_amount: null,
          is_four_per_thousand_applied: false,
        },
        {
          amount: 120000,
          transaction_type: "expense",
          four_per_thousand_amount: null,
          is_four_per_thousand_applied: false,
        },
        {
          amount: 200800, // 200.000 transferidos + 800 GMF
          transaction_type: "transfer",
          four_per_thousand_amount: 800,
          is_four_per_thousand_applied: true,
        },
      ];

      let totalIncome = 0;
      let totalExpense = 0;

      for (const tx of sample) {
        if (tx.transaction_type === "income") {
          totalIncome += tx.amount;
        } else if (tx.transaction_type === "transfer") {
          const gmf =
            tx.is_four_per_thousand_applied && tx.four_per_thousand_amount
              ? Number(tx.four_per_thousand_amount)
              : 0;
          totalExpense += gmf;
        } else {
          totalExpense += tx.amount;
        }
      }

      expect(totalIncome).toBe(1000000);
      expect(totalExpense).toBe(120800); // 120.000 + 800 GMF (NO 320.800)
    });
  });

  describe("Equivalencia exacta: editar transferencia vs. borrar y crear desde cero", () => {
    interface SimAccount {
      id: string;
      account_type: "bank" | "cash";
      current_balance: number;
      is_active: boolean;
      has_four_per_thousand: boolean;
    }

    interface SimTx {
      id: string;
      user_id: string;
      account_id: string;
      destination_account_id: string | null;
      category_id: string | null;
      description: string;
      amount: number;
      transaction_type: "transfer";
      transaction_date: string;
      is_installment: boolean;
      installment_count: number;
      is_paid: boolean;
      four_per_thousand_amount: number | null;
      is_four_per_thousand_applied: boolean;
      notes: string | null;
    }

    function createLedgerMock(
      initialAccounts: Record<string, SimAccount>,
      initialTx: SimTx
    ) {
      const accounts: Record<string, SimAccount> = {};
      for (const [k, v] of Object.entries(initialAccounts)) {
        accounts[k] = { ...v };
      }
      let tx: SimTx | null = { ...initialTx };

      const makeQuery = (table: string) => {
        let filterId: string | null = null;
        let op: "select" | "update" | "insert" | "delete" = "select";
        let payload: Record<string, unknown> = {};

        const q = {
          select: () => q,
          eq: (col: string, val: string) => {
            if (col === "id") filterId = val;
            if (op === "update" && table === "accounts" && col === "user_id" && filterId && accounts[filterId]) {
              accounts[filterId] = { ...accounts[filterId], ...payload };
              return Promise.resolve({ error: null });
            }
            if (op === "delete" && table === "transactions" && col === "user_id") {
              tx = null;
              return Promise.resolve({ error: null });
            }
            return q;
          },
          update: (p: Record<string, unknown>) => {
            op = "update";
            payload = p;
            return q;
          },
          insert: (p: Record<string, unknown>) => {
            op = "insert";
            payload = p;
            if (table === "transactions") {
              tx = { ...(p as unknown as SimTx) };
            }
            return q;
          },
          delete: () => {
            op = "delete";
            return q;
          },
          single: () => {
            if (table === "transactions") {
              if (op === "update" && tx) {
                tx = { ...tx, ...payload };
              }
              return Promise.resolve({ data: tx ? { ...tx } : null, error: null });
            }
            if (table === "accounts" && filterId && accounts[filterId]) {
              return Promise.resolve({ data: { ...accounts[filterId] }, error: null });
            }
            if (table === "categories") {
              return Promise.resolve({
                data: { id: categoryId, name: "Transferencia", category_type: "expense" },
                error: null,
              });
            }
            return Promise.resolve({ data: null, error: { message: "Not found" } });
          },
        };
        return q;
      };

      return { accounts, getTx: () => tx, makeQuery };
    }

    const runScenario = async (
      patch: { account_id?: string; destination_account_id?: string; amount?: number },
      baseInitial: Record<string, SimAccount>,
      startTx: SimTx
    ) => {
      // Ruta A: updateTransaction
      const ledgerEdit = createLedgerMock(baseInitial, startTx);
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });
      mockFrom.mockImplementation((t: string) => ledgerEdit.makeQuery(t));
      const editRes = await updateTransaction(startTx.id, patch);
      expect(editRes.success).toBe(true);

      // Ruta B: deleteTransaction + createTransaction desde cero
      const ledgerFresh = createLedgerMock(baseInitial, startTx);
      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });
      mockFrom.mockImplementation((t: string) => ledgerFresh.makeQuery(t));
      const delRes = await deleteTransaction(startTx.id);
      expect(delRes.success).toBe(true);

      mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });
      mockFrom.mockImplementation((t: string) => ledgerFresh.makeQuery(t));
      const createRes = await createTransaction({
        account_id: patch.account_id ?? startTx.account_id,
        destination_account_id: patch.destination_account_id ?? startTx.destination_account_id!,
        category_id: startTx.category_id,
        description: startTx.description,
        amount: patch.amount ?? startTx.amount,
        transaction_type: "transfer",
        transaction_date: startTx.transaction_date,
        is_installment: false,
        installment_count: 1,
        notes: null,
      });
      expect(createRes.success).toBe(true);

      for (const accId of Object.keys(baseInitial)) {
        expect(ledgerEdit.accounts[accId].current_balance).toBe(
          ledgerFresh.accounts[accId].current_balance
        );
      }
    };

    const baseAccounts = (): Record<string, SimAccount> => ({
      [bancolombiaId]: {
        id: bancolombiaId,
        account_type: "bank",
        current_balance: 300000, // 500.000 inicial - 200.000 transferidos
        is_active: true,
        has_four_per_thousand: false,
      },
      [nuId]: {
        id: nuId,
        account_type: "bank",
        current_balance: 500000, // con 4x1000
        is_active: true,
        has_four_per_thousand: true,
      },
      [nequiId]: {
        id: nequiId,
        account_type: "bank",
        current_balance: 300000, // 100.000 inicial + 200.000 recibidos
        is_active: true,
        has_four_per_thousand: false,
      },
      [cashId]: {
        id: cashId,
        account_type: "cash",
        current_balance: 50000,
        is_active: true,
        has_four_per_thousand: false,
      },
    });

    const initialTransfer: SimTx = {
      id: txId,
      user_id: validUserId,
      account_id: bancolombiaId,
      destination_account_id: nequiId,
      category_id: categoryId,
      description: "Transferencia test",
      amount: 200000,
      transaction_type: "transfer",
      transaction_date: "2026-10-15",
      is_installment: false,
      installment_count: 1,
      is_paid: false,
      four_per_thousand_amount: null,
      is_four_per_thousand_applied: false,
      notes: null,
    };

    it("editar destino (Bancolombia -> Nequi a Bancolombia -> Efectivo) coincide exactamente con borrar y crear", async () => {
      await runScenario({ destination_account_id: cashId }, baseAccounts(), initialTransfer);
    });

    it("editar origen (Bancolombia -> Nequi a Nu 4x1000 -> Nequi) coincide exactamente con borrar y crear", async () => {
      await runScenario({ account_id: nuId }, baseAccounts(), initialTransfer);
    });

    it("editar ambas cuentas + monto con decimales (Bancolombia -> Nequi a Nu 4x1000 -> Efectivo) coincide exactamente con borrar y crear", async () => {
      await runScenario(
        { account_id: nuId, destination_account_id: cashId, amount: 150000.5 },
        baseAccounts(),
        initialTransfer
      );
    });
  });
});
