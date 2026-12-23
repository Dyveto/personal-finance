import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  revertLoanRepayment,
  deleteLoan,
} from "@/features/loans/actions/loan-actions";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

describe("Dashboard Ítem 4: Reversión atómica de abonos y préstamos", () => {
  const validUserId = "11111111-1111-4111-a111-111111111111";
  const accountId = "22222222-2222-4222-a222-222222222222";
  const loanId = "33333333-3333-4333-a333-333333333333";
  const repaymentId = "44444444-4444-4444-a444-444444444444";
  const capTxId = "55555555-5555-4555-a555-555555555555";
  const intTxId = "66666666-6666-4666-a666-666666666666";
  const disbTxId = "77777777-7777-4777-a777-777777777777";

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

  it("revertLoanRepayment elimina transacciones de capital e interés, descuenta cuenta destino y restaura estado active", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

    const delTxMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
    });
    const updateAccMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
    });
    const updateLoanMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
    });

    mockFrom
      // 1. repayment
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: repaymentId,
                  user_id: validUserId,
                  loan_id: loanId,
                  account_id: accountId,
                  principal_paid: 1000000,
                  interest_paid: 50000,
                  total_paid: 1050000,
                  transaction_id: capTxId,
                  interest_transaction_id: intTxId,
                },
                error: null,
              }),
            }),
          }),
        }),
      })
      // 2. loan
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: loanId,
                  user_id: validUserId,
                  principal_amount: 1000000,
                  status: "paid",
                },
                error: null,
              }),
            }),
          }),
        }),
      })
      // 3. dest account (saldo 1.550.000)
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: { id: accountId, current_balance: 1550000 },
                error: null,
              }),
            }),
          }),
        }),
      })
      // 4. delete repayment
      .mockReturnValueOnce({
        delete: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
        }),
      })
      // 5. delete capital tx
      .mockReturnValueOnce({ delete: delTxMock })
      // 6. delete interest tx
      .mockReturnValueOnce({ delete: delTxMock })
      // 7. update dest account (1.550.000 - 1.050.000 = 500.000)
      .mockReturnValueOnce({ update: updateAccMock })
      // 8. remaining repayments (empty)
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
          }),
        }),
      })
      // 9. update loan status
      .mockReturnValueOnce({ update: updateLoanMock });

    const res = await revertLoanRepayment(repaymentId);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.updatedStatus).toBe("active");
    }
    expect(delTxMock).toHaveBeenCalledTimes(2);
    expect(updateAccMock).toHaveBeenCalledWith({ current_balance: 500000 });
    expect(updateLoanMock).toHaveBeenCalledWith({ status: "active" });
  });

  it("deleteLoan restaura desembolso + 4x1000 en cuenta origen cuando no hay abonos", async () => {
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: validUserId } }, error: null });

    const updateOriginMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
    });

    mockFrom
      // 1. loan
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: {
                  id: loanId,
                  user_id: validUserId,
                  account_id: accountId,
                  principal_amount: 2000000,
                  disbursement_transaction_id: disbTxId,
                },
                error: null,
              }),
            }),
          }),
        }),
      })
      // 2. check repayments (none)
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValueOnce({ data: [], error: null }),
          }),
        }),
      })
      // 3. fetch disbursement tx (2.008.000 incluye 8.000 de 4x1000)
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: { id: disbTxId, amount: 2008000 },
                error: null,
              }),
            }),
          }),
        }),
      })
      // 4. delete disbursement tx
      .mockReturnValueOnce({
        delete: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
        }),
      })
      // 5. origin account (saldo 992.000)
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValueOnce({
                data: { id: accountId, current_balance: 992000 },
                error: null,
              }),
            }),
          }),
        }),
      })
      // 6. restore origin account (992.000 + 2.008.000 = 3.000.000)
      .mockReturnValueOnce({ update: updateOriginMock })
      // 7. delete loan
      .mockReturnValueOnce({
        delete: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValueOnce({ error: null }) }),
        }),
      });

    const res = await deleteLoan(loanId);
    expect(res.success).toBe(true);
    expect(updateOriginMock).toHaveBeenCalledWith({ current_balance: 3000000 });
  });
});
