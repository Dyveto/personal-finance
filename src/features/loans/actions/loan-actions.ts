"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  CreateLoanSchema,
  RecordLoanRepaymentSchema,
  UuidParamSchema,
  type CreateLoanInput,
  type RecordLoanRepaymentInput,
} from "@/lib/validations/finance";
import { addMoney, subtractMoney, roundMoney, compareMoney } from "@/lib/finance/money";
import { calculateFourPerThousand } from "@/lib/finance/four-per-thousand";
import { calculateLoanInterestEstimate } from "@/lib/finance/loans-and-metrics";
import type { LoanRow, LoanRepaymentRow, LoanStatus } from "@/types/database.types";
import type { ActionResult } from "@/types/actions";

export interface LoanWithSummary extends LoanRow {
  totalPrincipalPaid: string;
  totalInterestPaid: string;
  remainingPrincipal: string;
  estimatedInterest: string;
  totalReceivable: string;
  repayments: LoanRepaymentRow[];
}

export async function listLoans(): Promise<ActionResult<LoanWithSummary[]>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const [{ data: loans, error: loansErr }, { data: repayments, error: repErr }] = await Promise.all([
      supabase
        .from("loans")
        .select("*")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("loan_repayments")
        .select("*")
        .eq("user_id", user.id)
        .order("payment_date", { ascending: false }),
    ]);

    if (loansErr) {
      return { success: false, error: `Error consultando préstamos: ${loansErr.message}` };
    }
    if (repErr) {
      return { success: false, error: `Error consultando abonos de préstamos: ${repErr.message}` };
    }

    const repaymentsByLoan = new Map<string, LoanRepaymentRow[]>();
    for (const rep of repayments || []) {
      const list = repaymentsByLoan.get(rep.loan_id) ?? [];
      list.push(rep);
      repaymentsByLoan.set(rep.loan_id, list);
    }

    const enriched: LoanWithSummary[] = (loans || []).map((loan) => {
      const loanReps = repaymentsByLoan.get(loan.id) ?? [];
      let totalPrincipalPaid = "0.00";
      let totalInterestPaid = "0.00";
      for (const rep of loanReps) {
        totalPrincipalPaid = addMoney(totalPrincipalPaid, roundMoney(rep.principal_paid));
        totalInterestPaid = addMoney(totalInterestPaid, roundMoney(rep.interest_paid));
      }
      const rawRem = subtractMoney(roundMoney(loan.principal_amount), totalPrincipalPaid);
      const remainingPrincipal = compareMoney(rawRem, "0.00") > 0 ? rawRem : "0.00";
      const est = calculateLoanInterestEstimate({
        principalAmount: loan.principal_amount,
        interestRate: loan.interest_rate,
        interestMode: loan.interest_mode,
        totalInstallments: loan.total_installments,
      });

      return {
        ...loan,
        totalPrincipalPaid,
        totalInterestPaid,
        remainingPrincipal,
        estimatedInterest: est.estimatedInterest,
        totalReceivable: est.totalReceivable,
        repayments: loanReps,
      };
    });

    return { success: true, data: enriched };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al listar préstamos",
    };
  }
}

export async function createLoan(rawInput: unknown): Promise<ActionResult<LoanRow>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const parsed = CreateLoanSchema.safeParse(rawInput);
    if (!parsed.success) {
      return {
        success: false,
        error: "Validación fallida en datos del préstamo.",
        validationErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const validated: CreateLoanInput = parsed.data;

    // 1. Verificar ownership y saldo disponible de la cuenta origen
    const { data: account, error: accErr } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance, is_active, has_four_per_thousand")
      .eq("id", validated.account_id)
      .eq("user_id", user.id)
      .single();

    if (accErr || !account) {
      return { success: false, error: "Cuenta origen no encontrada o acceso denegado" };
    }
    if (!account.is_active) {
      return { success: false, error: "La cuenta origen está inactiva" };
    }
    if (account.account_type === "credit_card") {
      return { success: false, error: "No se pueden desembolsar préstamos en efectivo desde una tarjeta de crédito" };
    }

    const principalStr = roundMoney(validated.principal_amount);
    const isGmfTaxed = Boolean(account.account_type === "bank" && account.has_four_per_thousand);
    const gmfStr = calculateFourPerThousand(principalStr, isGmfTaxed, "expense");
    const gmfNum = parseFloat(gmfStr);
    const hasGmf = isGmfTaxed && gmfNum > 0;
    const totalDebitStr = hasGmf ? addMoney(principalStr, gmfStr) : principalStr;
    const currentBalStr = roundMoney(account.current_balance);

    if (compareMoney(currentBalStr, totalDebitStr) < 0) {
      return {
        success: false,
        error: `Saldo insuficiente para desembolsar el préstamo. Requerido: $${totalDebitStr} COP (incluye 4x1000: $${gmfStr} COP). Disponible: $${currentBalStr} COP.`,
      };
    }

    // 2. Resolver categoría de egreso para el movimiento de desembolso (marcado is_loan_principal = true)
    const { data: expenseCats } = await supabase
      .from("categories")
      .select("id, name")
      .eq("user_id", user.id)
      .eq("category_type", "expense")
      .limit(10);

    let categoryId =
      expenseCats?.find((c) => /préstam|prestam|otro|other/i.test(c.name))?.id ??
      expenseCats?.[0]?.id;

    if (!categoryId) {
      const { data: createdCat } = await supabase
        .from("categories")
        .insert({
          user_id: user.id,
          name: "Préstamos",
          category_type: "expense",
          is_default: false,
          is_active: true,
        })
        .select("id")
        .single();
      categoryId = createdCat?.id;
    }

    let disbursementTxId: string | null = null;
    if (categoryId) {
      const { data: tx } = await supabase
        .from("transactions")
        .insert({
          user_id: user.id,
          account_id: account.id,
          category_id: categoryId,
          description: `Préstamo a ${validated.borrower_name}`,
          amount: parseFloat(totalDebitStr),
          transaction_type: "expense",
          transaction_date: validated.disbursement_date,
          is_installment: false,
          installment_count: 1,
          four_per_thousand_amount: hasGmf ? gmfNum : null,
          is_four_per_thousand_applied: hasGmf,
          is_loan_principal: true,
          notes: validated.notes ?? null,
        })
        .select("id")
        .single();
      disbursementTxId = tx?.id ?? null;
    }

    // 3. Debitar saldo de la cuenta origen
    const newBalStr = subtractMoney(currentBalStr, totalDebitStr);
    const { error: balErr } = await supabase
      .from("accounts")
      .update({ current_balance: parseFloat(newBalStr) })
      .eq("id", account.id)
      .eq("user_id", user.id);

    if (balErr) {
      return { success: false, error: `Error actualizando saldo de la cuenta: ${balErr.message}` };
    }

    // 4. Registrar préstamo por cobrar
    const { data: loan, error: loanErr } = await supabase
      .from("loans")
      .insert({
        user_id: user.id,
        account_id: account.id,
        borrower_name: validated.borrower_name,
        principal_amount: parseFloat(principalStr),
        interest_rate: validated.interest_rate,
        interest_mode: validated.interest_mode,
        total_installments: validated.total_installments,
        due_date: validated.due_date ?? null,
        status: "active",
        disbursement_transaction_id: disbursementTxId,
        notes: validated.notes ?? null,
      })
      .select()
      .single();

    if (loanErr || !loan) {
      return { success: false, error: `Error registrando préstamo: ${loanErr?.message || "Desconocido"}` };
    }

    try {
      revalidatePath("/accounts");
      revalidatePath("/transactions");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {
      // ignore in unit tests
    }

    return { success: true, data: loan };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al crear préstamo",
    };
  }
}

export async function recordLoanRepayment(
  rawInput: unknown
): Promise<ActionResult<{ repayment: LoanRepaymentRow; updatedStatus: LoanStatus }>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const parsed = RecordLoanRepaymentSchema.safeParse(rawInput);
    if (!parsed.success) {
      return {
        success: false,
        error: "Validación fallida en el abono del préstamo.",
        validationErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const validated: RecordLoanRepaymentInput = parsed.data;

    // 1. Verificar ownership del préstamo y cobros previos
    const { data: loan, error: loanErr } = await supabase
      .from("loans")
      .select("*")
      .eq("id", validated.loan_id)
      .eq("user_id", user.id)
      .single();

    if (loanErr || !loan) {
      return { success: false, error: "Préstamo no encontrado o acceso denegado" };
    }

    if (loan.status === "paid" || loan.status === "cancelled") {
      return { success: false, error: "Este préstamo ya figura liquidado o cancelado." };
    }

    const { data: prevReps } = await supabase
      .from("loan_repayments")
      .select("principal_paid")
      .eq("loan_id", loan.id)
      .eq("user_id", user.id);

    let paidPrincipalBefore = "0.00";
    for (const r of prevReps || []) {
      paidPrincipalBefore = addMoney(paidPrincipalBefore, roundMoney(r.principal_paid));
    }

    const remainingPrincipalStr = subtractMoney(roundMoney(loan.principal_amount), paidPrincipalBefore);
    const principalPaidStr = roundMoney(validated.principal_paid);
    const interestPaidStr = roundMoney(validated.interest_paid);

    if (compareMoney(principalPaidStr, remainingPrincipalStr) > 0) {
      return {
        success: false,
        error: `El abono a capital ($${principalPaidStr} COP) supera el capital pendiente ($${remainingPrincipalStr} COP).`,
      };
    }

    // 2. Verificar ownership de la cuenta destino que recibe el dinero
    const { data: destAcc, error: accErr } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance, is_active")
      .eq("id", validated.account_id)
      .eq("user_id", user.id)
      .single();

    if (accErr || !destAcc) {
      return { success: false, error: "Cuenta destino no encontrada o acceso denegado" };
    }
    if (!destAcc.is_active || destAcc.account_type === "credit_card") {
      return { success: false, error: "La cuenta destino debe ser una cuenta bancaria o efectivo activa" };
    }

    const totalPaidStr = addMoney(principalPaidStr, interestPaidStr);

    // 3. Resolver categoría de ingreso para registrar movimientos trazables
    const { data: incomeCats } = await supabase
      .from("categories")
      .select("id, name")
      .eq("user_id", user.id)
      .eq("category_type", "income")
      .limit(10);

    let incomeCatId =
      incomeCats?.find((c) => /inter|préstam|prestam|otro|other/i.test(c.name))?.id ??
      incomeCats?.[0]?.id;

    if (!incomeCatId) {
      const { data: createdCat } = await supabase
        .from("categories")
        .insert({
          user_id: user.id,
          name: "Otros ingresos",
          category_type: "income",
          is_default: false,
          is_active: true,
        })
        .select("id")
        .single();
      incomeCatId = createdCat?.id;
    }

    let linkedTxId: string | null = null;
    let interestTxId: string | null = null;

    // 4a. Registrar capital recuperado (is_loan_principal = true => NO cuenta como ingreso real)
    if (incomeCatId && compareMoney(principalPaidStr, "0.00") > 0) {
      const { data: capTx } = await supabase
        .from("transactions")
        .insert({
          user_id: user.id,
          account_id: destAcc.id,
          category_id: incomeCatId,
          description: `Devolución capital préstamo - ${loan.borrower_name}`,
          amount: parseFloat(principalPaidStr),
          transaction_type: "income",
          transaction_date: validated.payment_date,
          is_installment: false,
          installment_count: 1,
          is_loan_principal: true,
          notes: validated.notes ?? null,
        })
        .select("id")
        .single();
      linkedTxId = capTx?.id ?? null;
    }

    // 4b. Registrar interés cobrado (is_loan_principal = false => SÍ cuenta como ingreso real)
    if (incomeCatId && compareMoney(interestPaidStr, "0.00") > 0) {
      const { data: intTx } = await supabase
        .from("transactions")
        .insert({
          user_id: user.id,
          account_id: destAcc.id,
          category_id: incomeCatId,
          description: `Intereses préstamo - ${loan.borrower_name}`,
          amount: parseFloat(interestPaidStr),
          transaction_type: "income",
          transaction_date: validated.payment_date,
          is_installment: false,
          installment_count: 1,
          is_loan_principal: false,
          notes: validated.notes ?? null,
        })
        .select("id")
        .single();
      if (!linkedTxId) {
        linkedTxId = intTx?.id ?? null;
      } else {
        interestTxId = intTx?.id ?? null;
      }
    }

    // 5. Acreditar saldo en cuenta destino
    const newDestBalStr = addMoney(roundMoney(destAcc.current_balance), totalPaidStr);
    const { error: balErr } = await supabase
      .from("accounts")
      .update({ current_balance: parseFloat(newDestBalStr) })
      .eq("id", destAcc.id)
      .eq("user_id", user.id);

    if (balErr) {
      return { success: false, error: `Error acreditando cuenta destino: ${balErr.message}` };
    }

    // 6. Registrar abono en loan_repayments y actualizar estado del préstamo
    const { data: repayment, error: repErr } = await supabase
      .from("loan_repayments")
      .insert({
        user_id: user.id,
        loan_id: loan.id,
        account_id: destAcc.id,
        principal_paid: parseFloat(principalPaidStr),
        interest_paid: parseFloat(interestPaidStr),
        total_paid: parseFloat(totalPaidStr),
        payment_date: validated.payment_date,
        transaction_id: linkedTxId,
        ...(interestTxId ? { interest_transaction_id: interestTxId } : {}),
        notes: validated.notes ?? null,
      })
      .select()
      .single();

    if (repErr || !repayment) {
      return { success: false, error: `Error registrando abono: ${repErr?.message || "Desconocido"}` };
    }

    const newRemPrincipal = subtractMoney(remainingPrincipalStr, principalPaidStr);
    const updatedStatus: LoanStatus =
      compareMoney(newRemPrincipal, "0.00") <= 0 ? "paid" : "partially_paid";

    await supabase
      .from("loans")
      .update({ status: updatedStatus })
      .eq("id", loan.id)
      .eq("user_id", user.id);

    try {
      revalidatePath("/accounts");
      revalidatePath("/transactions");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {
      // ignore in unit tests
    }

    return { success: true, data: { repayment, updatedStatus } };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al registrar abono",
    };
  }
}

/**
 * Revierte un abono de préstamo: elimina las transacciones vinculadas, descuenta el monto
 * acreditado en la cuenta destino y recalcula el estado del préstamo.
 */
export async function revertLoanRepayment(
  repaymentId: string
): Promise<ActionResult<{ loanId: string; updatedStatus: LoanStatus }>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const uuidCheck = UuidParamSchema.safeParse(repaymentId);
    if (!uuidCheck.success) {
      return { success: false, error: "ID de abono inválido" };
    }

    const { data: repayment, error: repErr } = await supabase
      .from("loan_repayments")
      .select("*")
      .eq("id", repaymentId)
      .eq("user_id", user.id)
      .single();

    if (repErr || !repayment) {
      return { success: false, error: "Abono no encontrado o acceso denegado" };
    }

    const { data: loan, error: loanErr } = await supabase
      .from("loans")
      .select("*")
      .eq("id", repayment.loan_id)
      .eq("user_id", user.id)
      .single();

    if (loanErr || !loan) {
      return { success: false, error: "Préstamo asociado no encontrado o acceso denegado" };
    }

    const { data: destAcc } = await supabase
      .from("accounts")
      .select("id, current_balance")
      .eq("id", repayment.account_id)
      .eq("user_id", user.id)
      .single();

    // 1. Eliminar registro de abono
    const { error: delRepErr } = await supabase
      .from("loan_repayments")
      .delete()
      .eq("id", repayment.id)
      .eq("user_id", user.id);

    if (delRepErr) {
      return { success: false, error: `Error revirtiendo abono: ${delRepErr.message}` };
    }

    // 2. Eliminar transacciones vinculadas (capital e interés)
    if (repayment.transaction_id) {
      await supabase
        .from("transactions")
        .delete()
        .eq("id", repayment.transaction_id)
        .eq("user_id", user.id);
    }
    if (repayment.interest_transaction_id) {
      await supabase
        .from("transactions")
        .delete()
        .eq("id", repayment.interest_transaction_id)
        .eq("user_id", user.id);
    }

    // 3. Revertir saldo acreditado en la cuenta destino
    if (destAcc) {
      const revertedBal = subtractMoney(
        roundMoney(destAcc.current_balance),
        roundMoney(repayment.total_paid)
      );
      await supabase
        .from("accounts")
        .update({ current_balance: parseFloat(revertedBal) })
        .eq("id", destAcc.id)
        .eq("user_id", user.id);
    }

    // 4. Recalcular estado del préstamo según abonos restantes
    const { data: remainingReps } = await supabase
      .from("loan_repayments")
      .select("principal_paid")
      .eq("loan_id", loan.id)
      .eq("user_id", user.id);

    let paidPrincipal = "0.00";
    for (const r of remainingReps || []) {
      paidPrincipal = addMoney(paidPrincipal, roundMoney(r.principal_paid));
    }

    const updatedStatus: LoanStatus =
      compareMoney(paidPrincipal, "0.00") <= 0
        ? "active"
        : compareMoney(paidPrincipal, roundMoney(loan.principal_amount)) >= 0
          ? "paid"
          : "partially_paid";

    await supabase
      .from("loans")
      .update({ status: updatedStatus })
      .eq("id", loan.id)
      .eq("user_id", user.id);

    try {
      revalidatePath("/accounts");
      revalidatePath("/transactions");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {
      // ignore in unit tests
    }

    return { success: true, data: { loanId: loan.id, updatedStatus } };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al revertir abono",
    };
  }
}

/**
 * Elimina y revierte un préstamo sin abonos activos: restaura el desembolso (+ 4x1000 si aplicó)
 * en la cuenta origen y elimina la transacción de desembolso asociada.
 */
export async function deleteLoan(loanId: string): Promise<ActionResult<{ id: string }>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const uuidCheck = UuidParamSchema.safeParse(loanId);
    if (!uuidCheck.success) {
      return { success: false, error: "ID de préstamo inválido" };
    }

    const { data: loan, error: loanErr } = await supabase
      .from("loans")
      .select("*")
      .eq("id", loanId)
      .eq("user_id", user.id)
      .single();

    if (loanErr || !loan) {
      return { success: false, error: "Préstamo no encontrado o acceso denegado" };
    }

    const { data: existingReps } = await supabase
      .from("loan_repayments")
      .select("id")
      .eq("loan_id", loan.id)
      .eq("user_id", user.id);

    if (existingReps && existingReps.length > 0) {
      return {
        success: false,
        error: "Revierte primero los abonos registrados antes de eliminar este préstamo.",
      };
    }

    let amountToRestoreStr = roundMoney(loan.principal_amount);
    if (loan.disbursement_transaction_id) {
      const { data: disbTx } = await supabase
        .from("transactions")
        .select("id, amount")
        .eq("id", loan.disbursement_transaction_id)
        .eq("user_id", user.id)
        .single();

      if (disbTx && disbTx.amount) {
        amountToRestoreStr = roundMoney(disbTx.amount);
      }

      await supabase
        .from("transactions")
        .delete()
        .eq("id", loan.disbursement_transaction_id)
        .eq("user_id", user.id);
    }

    const { data: originAcc } = await supabase
      .from("accounts")
      .select("id, current_balance")
      .eq("id", loan.account_id)
      .eq("user_id", user.id)
      .single();

    if (originAcc) {
      const restoredBal = addMoney(roundMoney(originAcc.current_balance), amountToRestoreStr);
      await supabase
        .from("accounts")
        .update({ current_balance: parseFloat(restoredBal) })
        .eq("id", originAcc.id)
        .eq("user_id", user.id);
    }

    const { error: delLoanErr } = await supabase
      .from("loans")
      .delete()
      .eq("id", loan.id)
      .eq("user_id", user.id);

    if (delLoanErr) {
      return { success: false, error: `Error eliminando préstamo: ${delLoanErr.message}` };
    }

    try {
      revalidatePath("/accounts");
      revalidatePath("/transactions");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {
      // ignore in unit tests
    }

    return { success: true, data: { id: loan.id } };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al eliminar préstamo",
    };
  }
}
