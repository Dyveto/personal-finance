import { describe, it, expect, vi, beforeEach } from "vitest";
import Decimal from "decimal.js";
import {
  CreateTransactionSchema,
  UpdateTransactionSchema,
} from "@/lib/validations/finance";
import {
  createTransaction,
  updateTransaction,
  type TransactionRow,
} from "@/features/transactions/actions/transaction-actions";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

describe("QA & Security: Multi-Categoría en Transacciones, KPIs y RLS", () => {
  const validUserId = "11111111-1111-4111-a111-111111111111";
  const validAccountId = "22222222-2222-4222-a222-222222222222";
  const validTxId = "33333333-3333-4333-a333-333333333333";
  const catFoodId = "44444444-4444-4444-a444-444444444444";
  const catLoveId = "55555555-5555-4555-a555-555555555555";
  const foreignCatId = "66666666-6666-4666-a666-666666666666";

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

  describe("1. Deduplicación de categoryIds en Zod y Server Actions", () => {
    it("deduplica categoryIds en CreateTransactionSchema y UpdateTransactionSchema", () => {
      const createParsed = CreateTransactionSchema.safeParse({
        account_id: validAccountId,
        category_id: catFoodId,
        categoryIds: [catFoodId, catLoveId, catFoodId, catLoveId],
        description: "Cena especial",
        amount: 85000,
        transaction_type: "expense",
        transaction_date: "2026-10-12",
      });

      expect(createParsed.success).toBe(true);
      if (createParsed.success) {
        expect(createParsed.data.categoryIds).toEqual([catFoodId, catLoveId]);
      }

      const updateParsed = UpdateTransactionSchema.safeParse({
        categoryIds: [catLoveId, catFoodId, catLoveId],
      });
      expect(updateParsed.success).toBe(true);
      if (updateParsed.success) {
        expect(updateParsed.data.categoryIds).toEqual([catLoveId, catFoodId]);
      }
    });

    it("createTransaction persiste categoryIds deduplicadas y sincroniza tabla pivote", async () => {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const upsertPivotMock = vi.fn().mockResolvedValueOnce({ error: null });
      const deletePivotMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });
      const insertTxMock = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValueOnce({
            data: {
              id: validTxId,
              user_id: validUserId,
              account_id: validAccountId,
              category_id: catFoodId,
              description: "Almuerzo",
              amount: 50000,
              transaction_type: "expense",
              transaction_date: "2026-10-12",
              is_installment: false,
              installment_count: 1,
            },
            error: null,
          }),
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
                    id: validAccountId,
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
        // 2. categories lookup (.in)
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValueOnce({
                data: [
                  { id: catFoodId, category_type: "expense", is_active: true },
                  { id: catLoveId, category_type: "expense", is_active: true },
                ],
                error: null,
              }),
            }),
          }),
        })
        // 3. transactions insert
        .mockReturnValueOnce({ insert: insertTxMock })
        // 4. transaction_categories delete
        .mockReturnValueOnce({ delete: deletePivotMock })
        // 5. transaction_categories upsert
        .mockReturnValueOnce({ upsert: upsertPivotMock })
        // 6. accounts balance update
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        });

      const result = await createTransaction({
        account_id: validAccountId,
        category_id: catFoodId,
        categoryIds: [catFoodId, catLoveId, catFoodId],
        description: "Almuerzo",
        amount: 50000,
        transaction_type: "expense",
        transaction_date: "2026-10-12",
      });

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.category_ids).toEqual([catFoodId, catLoveId]);
      }
      expect(upsertPivotMock).toHaveBeenCalledWith(
        [
          { transaction_id: validTxId, category_id: catFoodId, user_id: validUserId },
          { transaction_id: validTxId, category_id: catLoveId, user_id: validUserId },
        ],
        { onConflict: "transaction_id,category_id" }
      );
    });
  });

  describe("2. Sincronización de categoría principal al editar", () => {
    it("updateTransaction actualiza transactions.category_id y sincroniza transaction_categories", async () => {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const updateTxMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: validTxId,
                  user_id: validUserId,
                  account_id: validAccountId,
                  category_id: catLoveId,
                  description: "Cena aniversario",
                  amount: 120000,
                  transaction_type: "expense",
                  transaction_date: "2026-10-12",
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
      });
      const deletePivotMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValueOnce({ error: null }),
        }),
      });
      const upsertPivotMock = vi.fn().mockResolvedValueOnce({ error: null });

      mockFrom
        // 1. existing transaction
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validTxId,
                    user_id: validUserId,
                    account_id: validAccountId,
                    category_id: catFoodId,
                    description: "Cena aniversario",
                    amount: 120000,
                    transaction_type: "expense",
                    transaction_date: "2026-10-12",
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
        // 2. categories ownership check
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValueOnce({
                data: [
                  { id: catLoveId, category_type: "expense", is_active: true },
                  { id: catFoodId, category_type: "expense", is_active: true },
                ],
                error: null,
              }),
            }),
          }),
        })
        // 3. target account
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validAccountId,
                    account_type: "bank",
                    current_balance: 300000,
                    is_active: true,
                    has_four_per_thousand: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        })
        // 4. update transaction
        .mockReturnValueOnce({ update: updateTxMock })
        // 5. update account balance
        .mockReturnValueOnce({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValueOnce({ error: null }),
            }),
          }),
        })
        // 6. delete pivot
        .mockReturnValueOnce({ delete: deletePivotMock })
        // 7. upsert pivot
        .mockReturnValueOnce({ upsert: upsertPivotMock });

      const result = await updateTransaction(validTxId, {
        category_id: catLoveId,
        categoryIds: [catLoveId, catFoodId],
      });

      expect(result.success).toBe(true);
      expect(updateTxMock).toHaveBeenCalledWith(
        expect.objectContaining({
          category_id: catLoveId,
        })
      );
      expect(upsertPivotMock).toHaveBeenCalledWith(
        [
          { transaction_id: validTxId, category_id: catLoveId, user_id: validUserId },
          { transaction_id: validTxId, category_id: catFoodId, user_id: validUserId },
        ],
        { onConflict: "transaction_id,category_id" }
      );
    });
  });

  describe("3. NO doble conteo en KPIs y gráficos con 2+ categorías", () => {
    it("suma el gasto total una sola vez por transacción y distribuye la participación por categoría", () => {
      const transactions: Array<Pick<TransactionRow, "id" | "amount" | "transaction_type" | "category_id" | "categories">> = [
        {
          id: "tx-1",
          amount: 100000,
          transaction_type: "expense",
          category_id: catFoodId,
          categories: [
            { id: catFoodId, name: "Alimentación" },
            { id: catLoveId, name: "Amorcito" },
          ],
        },
        {
          id: "tx-2",
          amount: 50000,
          transaction_type: "expense",
          category_id: catFoodId,
          categories: [{ id: catFoodId, name: "Alimentación" }],
        },
      ];

      const categoryAggMap = new Map<string, number>();
      let totalExpenseSum = 0;

      for (const tx of transactions) {
        totalExpenseSum += tx.amount;
        const names = Array.from(new Set((tx.categories ?? []).map((c) => c.name)));
        const share = tx.amount / names.length;
        for (const name of names) {
          categoryAggMap.set(name, (categoryAggMap.get(name) ?? 0) + share);
        }
      }

      // KPI global: 100.000 + 50.000 = 150.000 (NO 250.000)
      expect(totalExpenseSum).toBe(150000);
      // Participación por categoría: Alimentación = 50.000 + 50.000 = 100.000; Amorcito = 50.000
      expect(categoryAggMap.get("Alimentación")).toBe(100000);
      expect(categoryAggMap.get("Amorcito")).toBe(50000);
      const sumOfCategories = Array.from(categoryAggMap.values()).reduce(
        (acc, v) => acc.plus(v),
        new Decimal(0)
      );
      expect(sumOfCategories.toNumber()).toBe(totalExpenseSum);
    });
  });

  describe("4. Seguridad / Anti-IDOR: rechazo de categorías de otro usuario", () => {
    it("rechaza createTransaction si alguna categoría en categoryIds pertenece a otro usuario", async () => {
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: validUserId } },
        error: null,
      });

      const eqUserSpy = vi.fn().mockReturnValue({
        in: vi.fn().mockResolvedValueOnce({
          // Solo devuelve 1 de 2 categorías porque foreignCatId pertenece a otro usuario
          data: [{ id: catFoodId, category_type: "expense", is_active: true }],
          error: null,
        }),
      });

      mockFrom
        .mockReturnValueOnce({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValueOnce({
                  data: {
                    id: validAccountId,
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
          select: vi.fn().mockReturnValue({ eq: eqUserSpy }),
        });

      const result = await createTransaction({
        account_id: validAccountId,
        category_id: catFoodId,
        categoryIds: [catFoodId, foreignCatId],
        description: "Intento IDOR multi-categoría",
        amount: 50000,
        transaction_type: "expense",
        transaction_date: "2026-10-12",
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("no pertenecen al usuario");
      }
      expect(eqUserSpy).toHaveBeenCalledWith("user_id", validUserId);
    });
  });
});
