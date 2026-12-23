import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createAccountPocket,
  updateAccountPocket,
  deleteAccountPocket,
} from "@/features/accounts/actions/pocket-actions";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

describe("Dashboard Ítem 5: Bolsillos / apartados sin inflar patrimonio", () => {
  const validUserId = "11111111-1111-4111-a111-111111111111";
  const accountId = "22222222-2222-4222-a222-222222222222";
  const cardId = "33333333-3333-4333-a333-333333333333";
  const pocketId = "44444444-4444-4444-a444-444444444444";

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

  it("bloquea crear bolsillo en tarjeta de crédito", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

    mockFrom.mockReturnValueOnce({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValueOnce({
              data: {
                id: cardId,
                account_type: "credit_card",
                current_balance: 500000,
                is_active: true,
              },
              error: null,
            }),
          }),
        }),
      }),
    });

    const res = await createAccountPocket({
      account_id: cardId,
      name: "Bolsillo TC",
      allocated_amount: 50000,
    });

    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error).toContain("tarjetas de crédito");
    }
  });

  it("updateAccountPocket libera saldo asignado a 0 sin modificar accounts.current_balance", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

    mockFrom
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: pocketId,
                  user_id: validUserId,
                  account_id: accountId,
                  name: "Viaje",
                  allocated_amount: 200000,
                  is_archived: false,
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
                    id: pocketId,
                    account_id: accountId,
                    name: "Viaje",
                    allocated_amount: 0,
                    is_archived: false,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      });

    const res = await updateAccountPocket({
      pocket_id: pocketId,
      allocated_amount: 0,
    });

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.allocated_amount).toBe(0);
    }
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it("deleteAccountPocket aplica ownership estricto por user_id", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

    const eqUserSpy = vi.fn().mockResolvedValueOnce({ error: null });
    mockFrom.mockReturnValueOnce({
      delete: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ eq: eqUserSpy }),
      }),
    });

    const res = await deleteAccountPocket(pocketId);
    expect(res.success).toBe(true);
    expect(eqUserSpy).toHaveBeenCalledWith("user_id", validUserId);
  });
});
