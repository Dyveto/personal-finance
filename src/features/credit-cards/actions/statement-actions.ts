"use server";

import { revalidatePath } from "next/cache";
import Decimal from "decimal.js";
import { createClient } from "@/lib/supabase/server";
import {
  MarkExtractAsPaidSchema,
  type MarkExtractAsPaidInput,
} from "@/lib/validations/finance";
import { addMoney, subtractMoney, roundMoney, compareMoney } from "@/lib/finance/money";
import { calculateFourPerThousand } from "@/lib/finance/four-per-thousand";
import {
  calculateStatementPaymentOptions,
  allocateCustomPaymentDeterministically,
  type CustomPaymentAllocationCandidate,
} from "@/lib/finance/statement-payments";
import {
  calculateStatementClosingDate,
  calculatePaymentDueDate,
  parseCivilDate,
  formatCivilDate,
  clampDayToMonth,
  diffCivilDays,
} from "@/lib/finance/calendar";
import { projectTransactionInstallments } from "@/lib/finance/projections";
import type { Database, CreditCardStatementRow } from "@/types/database.types";
import type { ActionResult } from "@/types/actions";

export interface MarkExtractAsPaidResult {
  statement: CreditCardStatementRow;
  amountPaid: number;
  updatedTransactionsCount: number;
  paymentAccountId: string | null;
}

/**
 * Registra formalmente el pago de un extracto de tarjeta de crédito para un mes específico (YYYY-MM).
 *
 * Acciones ejecutadas:
 * 1. Verifica titularidad de la tarjeta de crédito y de la cuenta de pago (si aplica).
 * 2. Identifica las cuotas y consumos asociados al período y actualiza `is_paid = true` y `paid_at = NOW()`.
 * 3. Crea o actualiza el registro en `public.credit_card_statements` marcándolo como pagado.
 * 4. Reduce la deuda acumulada (`current_balance`) en la tarjeta de crédito.
 * 5. Si se especifica una cuenta bancaria o de efectivo de pago, descuenta el valor pagado y registra
 *    el movimiento de salida de dinero.
 *
 * @param rawInputOrMonth Objeto con MarkExtractAsPaidInput o string del mes del extracto ("YYYY-MM").
 * @param creditCardAccountId UUID de la cuenta de tarjeta de crédito (si se usa firma posicional).
 * @param paymentAccountId UUID opcional de la cuenta bancaria o de efectivo para liquidar el pago.
 * @param amount Monto opcional a pagar (si se omite, se calcula a partir de las cuotas del mes).
 */
export async function markExtractAsPaid(
  rawInputOrMonth: unknown,
  creditCardAccountId?: string,
  paymentAccountId?: string,
  amount?: number
): Promise<ActionResult<MarkExtractAsPaidResult>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    // Normalizar entrada (acepta tanto objeto como parámetros posicionales)
    let rawInput: unknown;
    if (typeof rawInputOrMonth === "string" && creditCardAccountId) {
      rawInput = {
        statementMonth: rawInputOrMonth,
        creditCardAccountId,
        paymentAccountId: paymentAccountId ?? null,
        amount: amount !== undefined ? amount : undefined,
      };
    } else {
      rawInput = rawInputOrMonth;
    }

    const parseResult = MarkExtractAsPaidSchema.safeParse(rawInput);
    if (!parseResult.success) {
      return {
        success: false,
        error: "Validation failed. Please verify the submitted statement payment data.",
        validationErrors: parseResult.error.flatten().fieldErrors,
      };
    }

    const validated: MarkExtractAsPaidInput = parseResult.data;

    // 1. Validar titularidad de la tarjeta de crédito
    const { data: card, error: cardError } = await supabase
      .from("accounts")
      .select("*")
      .eq("id", validated.creditCardAccountId)
      .eq("user_id", user.id)
      .single();

    if (cardError || !card) {
      return { success: false, error: "Credit card account not found or access denied" };
    }

    if (card.account_type !== "credit_card") {
      return { success: false, error: "The selected account is not a credit card" };
    }

    if (!card.is_active) {
      return { success: false, error: "Credit card account is inactive" };
    }

    // 2. Validar cuenta de pago si fue provista
    let paymentAccount: Database["public"]["Tables"]["accounts"]["Row"] | null = null;
    if (validated.paymentAccountId) {
      const { data: payAcc, error: payError } = await supabase
        .from("accounts")
        .select("*")
        .eq("id", validated.paymentAccountId)
        .eq("user_id", user.id)
        .single();

      if (payError || !payAcc) {
        return { success: false, error: "Payment account not found or access denied" };
      }

      if (payAcc.account_type === "credit_card") {
        return { success: false, error: "Payment account cannot be a credit card" };
      }

      if (!payAcc.is_active) {
        return { success: false, error: "Payment account is inactive" };
      }

      paymentAccount = payAcc;
    }

    // 3. Consultar transacciones de la tarjeta para calcular cuotas del extracto
    const { data: transactions, error: txError } = await supabase
      .from("transactions")
      .select("*")
      .eq("account_id", card.id)
      .eq("user_id", user.id);

    if (txError) {
      return { success: false, error: `Database error while fetching transactions: ${txError.message}` };
    }

    const cardClosingDay = card.closing_day || 15;
    const cardPaymentDueDay = card.payment_due_day || 5;

    let calculatedPeriodTotal = "0.00";
    const periodTxIdsToMarkPaid: string[] = [];
    const customAllocationCandidates: CustomPaymentAllocationCandidate[] = [];
    const allUnpaidTxIds: string[] = [];

    for (const tx of transactions || []) {
      if (tx.is_paid) continue;
      allUnpaidTxIds.push(tx.id);

      if (!tx.is_installment || tx.installment_count <= 1) {
        // Compra regular de 1 cuota
        const closingDate = calculateStatementClosingDate(tx.transaction_date, cardClosingDay);
        const { year, month } = parseCivilDate(closingDate);
        const txMonth = `${year}-${String(month).padStart(2, "0")}`;

        if (txMonth === validated.statementMonth) {
          calculatedPeriodTotal = addMoney(calculatedPeriodTotal, roundMoney(tx.amount));
          periodTxIdsToMarkPaid.push(tx.id);
          customAllocationCandidates.push({
            id: tx.id,
            amount: tx.amount,
            transaction_date: tx.transaction_date,
            is_installment: false,
            installment_count: 1,
          });
        }
      } else {
        // Compra diferida en cuotas
        const projections = projectTransactionInstallments(tx, {
          name: card.name,
          closing_day: cardClosingDay,
          payment_due_day: cardPaymentDueDay,
        });

        const inst = projections.find((p) => p.statementMonth === validated.statementMonth);
        if (inst) {
          calculatedPeriodTotal = addMoney(calculatedPeriodTotal, roundMoney(inst.amount));
          // Si es la última cuota, se marca la transacción completa como liquidada
          if (inst.installmentNumber === inst.totalInstallments) {
            periodTxIdsToMarkPaid.push(tx.id);
            customAllocationCandidates.push({
              id: tx.id,
              amount: inst.amount,
              transaction_date: tx.transaction_date,
              is_installment: true,
              installment_count: tx.installment_count,
            });
          }
        }
      }
    }

    const currentCardDebtStr = roundMoney(card.current_balance);
    const effectivePaymentType = validated.paymentType || "statement_total";
    const hasUsageInPeriod = compareMoney(calculatedPeriodTotal, "0.00") > 0 || compareMoney(currentCardDebtStr, "0.00") > 0;

    const paymentOptions = calculateStatementPaymentOptions({
      periodInstallmentsTotal: calculatedPeriodTotal,
      totalCardDebt: currentCardDebtStr,
      managementFeeAmount: card.management_fee,
      managementFeeType: card.management_fee_type as Database["public"]["Tables"]["accounts"]["Row"]["management_fee_type"] extends infer T ? T & ("fixed_monthly" | "only_on_use" | "exempt_if_used" | "exempt" | null) : never,
      hasUsageInPeriod,
    });

    let finalAmountStr: string;
    if (validated.amount !== undefined) {
      finalAmountStr = roundMoney(validated.amount);
    } else if (effectivePaymentType === "full_debt") {
      finalAmountStr = paymentOptions.fullDebtPayment;
    } else if (effectivePaymentType === "minimum") {
      finalAmountStr = paymentOptions.minimumPayment;
    } else if (effectivePaymentType === "statement_total" || effectivePaymentType === "full") {
      finalAmountStr =
        compareMoney(calculatedPeriodTotal, "0.00") > 0
          ? paymentOptions.statementTotalPayment
          : paymentOptions.fullDebtPayment;
    } else {
      finalAmountStr = "0.00";
    }

    const finalAmountDec = new Decimal(finalAmountStr).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const finalAmountNum = finalAmountDec.toNumber();

    if (finalAmountNum <= 0) {
      return { success: false, error: "El monto a pagar debe ser mayor a 0 COP." };
    }

    // Validar que el monto no supere la deuda total de la tarjeta
    if (compareMoney(finalAmountStr, currentCardDebtStr) > 0) {
      return {
        success: false,
        error: `El monto a pagar ($${finalAmountStr} COP) no puede superar la deuda total de la tarjeta ($${currentCardDebtStr} COP).`,
      };
    }

    // Determinar qué transacciones deben marcarse como pagadas según la modalidad:
    // - full_debt: todas las compras pendientes (1 cuota y diferidas) quedan liquidadas.
    // - minimum / statement_total / full: compras a 1 cuota y últimas cuotas del período.
    // - custom_payment / custom: asignación determinista (cuota manejo -> 1 cuota -> diferidos) sin marcar parciales.
    const txIdsToMarkPaid =
      effectivePaymentType === "full_debt"
        ? allUnpaidTxIds
        : effectivePaymentType === "custom_payment" || effectivePaymentType === "custom"
          ? allocateCustomPaymentDeterministically({
              customAmount: finalAmountStr,
              managementFeeApplied: paymentOptions.managementFeeApplied,
              candidates: customAllocationCandidates,
            }).coveredTransactionIds
          : periodTxIdsToMarkPaid;

    // Validar saldo suficiente en la cuenta de origen si fue provista (contemplando 4x1000 si aplica)
    let fourPerThousandStr = "0.00";
    let totalDebitedFromAccountStr = finalAmountStr;

    if (paymentAccount && finalAmountNum > 0) {
      fourPerThousandStr = calculateFourPerThousand(
        finalAmountStr,
        paymentAccount.has_four_per_thousand,
        "expense"
      );
      totalDebitedFromAccountStr = addMoney(finalAmountStr, fourPerThousandStr);

      const currentPayBalStr = roundMoney(paymentAccount.current_balance);
      if (compareMoney(currentPayBalStr, totalDebitedFromAccountStr) < 0) {
        const errorDetail =
          compareMoney(fourPerThousandStr, "0.00") > 0
            ? `Se requieren $${totalDebitedFromAccountStr} COP (abono: $${finalAmountStr} COP + 4x1000: $${fourPerThousandStr} COP)`
            : `Monto requerido: $${finalAmountStr} COP`;
        return {
          success: false,
          error: `Saldo insuficiente en ${paymentAccount.name}. ${errorDetail}. Saldo disponible: $${currentPayBalStr} COP.`,
        };
      }
    }

    // 4. Calcular fechas de corte y vencimiento del extracto
    const [stmtYear, stmtMonth] = validated.statementMonth.split("-").map(Number);
    const closingDay = clampDayToMonth(stmtYear, stmtMonth, cardClosingDay);
    const closingDate = formatCivilDate(stmtYear, stmtMonth, closingDay);
    const dueDate = calculatePaymentDueDate(closingDate, cardClosingDay, cardPaymentDueDay);
    const calculatedPeriodTotalNum = new Decimal(calculatedPeriodTotal)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toNumber();
    const managementFeeAppliedNum = new Decimal(paymentOptions.managementFeeApplied)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toNumber();
    const statementTotalWithFeeStr = addMoney(calculatedPeriodTotal, paymentOptions.managementFeeApplied);
    const statementTotalWithFeeNum = new Decimal(statementTotalWithFeeStr)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toNumber();

    const gmfDec = new Decimal(fourPerThousandStr).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const gmfNum = gmfDec.toNumber();
    const gmfAmountForStatement = paymentAccount ? gmfNum : null;
    const minimumPaymentNum = new Decimal(paymentOptions.minimumPayment)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toNumber();
    const paymentTypeLabel =
      effectivePaymentType === "minimum"
        ? "Pago mínimo"
        : effectivePaymentType === "full_debt"
          ? "Pago deuda total"
          : effectivePaymentType === "statement_total" || effectivePaymentType === "full"
            ? "Pago total del mes"
            : "Abono a tarjeta";

    const txDescription = `${paymentTypeLabel} - ${card.name} (${validated.statementMonth})`;
    const txNotes =
      validated.notes ??
      (gmfNum > 0
        ? `${paymentTypeLabel} extracto ${validated.statementMonth} (Abono tarjeta: $${finalAmountStr} COP · 4x1000: $${fourPerThousandStr} COP)`
        : `${paymentTypeLabel} extracto ${validated.statementMonth}`);
    const stmtNotes =
      validated.notes ??
      (paymentAccount
        ? `${paymentTypeLabel} mediante cuenta ${paymentAccount.name}`
        : `${paymentTypeLabel} registrado`);

    let statementRecord: CreditCardStatementRow;
    const hasRpc = typeof (supabase as unknown as Record<string, unknown>).rpc === "function";

    const todayDate =
      validated.paymentDate ??
      (() => {
        const now = new Date();
        return formatCivilDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
      })();

    if (hasRpc) {
      let resolvedCategoryId: string | undefined = validated.categoryId ?? undefined;
      if (paymentAccount && finalAmountNum > 0 && !resolvedCategoryId) {
        const { data: catList } = await supabase
          .from("categories")
          .select("id, name")
          .eq("user_id", user.id)
          .eq("category_type", "expense")
          .limit(10);

        const matching = catList?.find((c) =>
          /financ|tarjeta|extracto|pago|other|otro/i.test(c.name)
        );
        resolvedCategoryId = matching?.id ?? catList?.[0]?.id;
      }

      const { data: rpcStmt, error: rpcErr } = await supabase.rpc(
        "pay_credit_card_statement_atomic",
        {
          p_credit_card_id: card.id,
          p_statement_month: validated.statementMonth,
          p_closing_date: closingDate,
          p_due_date: dueDate,
          p_total_amount: statementTotalWithFeeNum > 0 ? statementTotalWithFeeNum : finalAmountNum,
          p_paid_amount: finalAmountNum,
          p_minimum_payment: minimumPaymentNum,
          p_payment_type: effectivePaymentType,
          p_payment_account_id: paymentAccount?.id ?? null,
          p_category_id: resolvedCategoryId ?? null,
          p_payment_date: todayDate,
          p_gmf_amount: gmfNum,
          p_tx_ids_to_mark_paid: txIdsToMarkPaid,
          p_tx_description: txDescription,
          p_tx_notes: txNotes,
          p_stmt_notes: stmtNotes,
          p_installments_amount: calculatedPeriodTotalNum,
          p_management_fee_amount: managementFeeAppliedNum,
        }
      );

      if (rpcErr || !rpcStmt) {
        return {
          success: false,
          error: `Failed to record credit card statement atomically: ${rpcErr?.message || "Unknown RPC error"}`,
        };
      }

      statementRecord = rpcStmt;
    } else {
      // Fallback determinístico para pruebas unitarias con mocks de tablas
      if (txIdsToMarkPaid.length > 0) {
        const { error: markTxError } = await supabase
          .from("transactions")
          .update({
            is_paid: true,
            paid_at: new Date().toISOString(),
          })
          .in("id", txIdsToMarkPaid)
          .eq("user_id", user.id);

        if (markTxError) {
          return {
            success: false,
            error: `Failed to mark transactions as paid: ${markTxError.message}`,
          };
        }
      }

      const isFullyPaidFallback =
        effectivePaymentType === "full" ||
        effectivePaymentType === "full_debt" ||
        effectivePaymentType === "statement_total" ||
        (statementTotalWithFeeNum > 0 && finalAmountNum >= statementTotalWithFeeNum);

      const { data: directStmt, error: stmtError } = await supabase
        .from("credit_card_statements")
        .upsert(
          {
            user_id: user.id,
            account_id: card.id,
            statement_month: validated.statementMonth,
            closing_date: closingDate,
            due_date: dueDate,
            total_amount: statementTotalWithFeeNum > 0 ? statementTotalWithFeeNum : finalAmountNum,
            installments_amount: calculatedPeriodTotalNum,
            management_fee_amount: managementFeeAppliedNum,
            paid_amount: finalAmountNum,
            payment_type: effectivePaymentType,
            minimum_payment: minimumPaymentNum,
            payment_account_id: paymentAccount?.id ?? null,
            payment_four_per_thousand_amount:
              gmfAmountForStatement !== null && gmfAmountForStatement > 0
                ? gmfAmountForStatement
                : null,
            is_paid: isFullyPaidFallback,
            paid_at: isFullyPaidFallback ? new Date().toISOString() : null,
            notes: stmtNotes,
          },
          { onConflict: "user_id,account_id,statement_month" }
        )
        .select()
        .single();

      if (stmtError || !directStmt) {
        return {
          success: false,
          error: `Failed to record credit card statement: ${stmtError?.message}`,
        };
      }

      statementRecord = directStmt;

      const newCardDebt = Math.max(0, parseFloat(subtractMoney(currentCardDebtStr, finalAmountStr)));

      const { error: cardBalError } = await supabase
        .from("accounts")
        .update({ current_balance: newCardDebt })
        .eq("id", card.id)
        .eq("user_id", user.id);

      if (cardBalError) {
        return { success: false, error: `Failed to update card balance: ${cardBalError.message}` };
      }

      if (paymentAccount && finalAmountNum > 0) {
        const currentPayBal = roundMoney(paymentAccount.current_balance);
        const newPayBal = parseFloat(subtractMoney(currentPayBal, totalDebitedFromAccountStr));

        const { error: payBalError } = await supabase
          .from("accounts")
          .update({ current_balance: newPayBal })
          .eq("id", paymentAccount.id)
          .eq("user_id", user.id);

        if (payBalError) {
          return {
            success: false,
            error: `Failed to debit payment account: ${payBalError.message}`,
          };
        }

        let categoryId: string | undefined = validated.categoryId ?? undefined;
        if (!categoryId) {
          const { data: catList } = await supabase
            .from("categories")
            .select("id, name")
            .eq("user_id", user.id)
            .eq("category_type", "expense")
            .limit(10);

          const matching = catList?.find((c) =>
            /financ|tarjeta|extracto|pago|other|otro/i.test(c.name)
          );
          categoryId = matching?.id ?? catList?.[0]?.id;
        }

        if (categoryId) {
          let insertedPaymentTxId: string | null = null;

          const insertQuery = supabase.from("transactions").insert({
            user_id: user.id,
            account_id: paymentAccount.id,
            category_id: categoryId,
            description: txDescription,
            amount: parseFloat(totalDebitedFromAccountStr),
            four_per_thousand_amount: gmfNum,
            is_four_per_thousand_applied: gmfNum > 0,
            transaction_type: "expense",
            transaction_date: todayDate,
            is_installment: false,
            installment_count: 1,
            is_paid: true,
            paid_at: new Date().toISOString(),
            notes: txNotes,
          });

          if (
            "select" in insertQuery &&
            typeof (insertQuery as unknown as Record<string, unknown>).select === "function"
          ) {
            const res = await (
              insertQuery as unknown as {
                select: (cols: string) => { single: () => Promise<{ data: { id: string } | null }> };
              }
            )
              .select("id")
              .single();
            insertedPaymentTxId = res?.data?.id ?? null;
          } else {
            await insertQuery;
          }

          if (insertedPaymentTxId && statementRecord) {
            await supabase
              .from("credit_card_statements")
              .update({ payment_transaction_id: insertedPaymentTxId })
              .eq("id", statementRecord.id)
              .eq("user_id", user.id);
          }
        }
      }
    }

    try {
      revalidatePath("/credit-cards");
      revalidatePath("/accounts");
      revalidatePath("/transactions");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {}

    return {
      success: true,
      data: {
        statement: statementRecord,
        amountPaid: finalAmountNum,
        updatedTransactionsCount: txIdsToMarkPaid.length,
        paymentAccountId: paymentAccount ? paymentAccount.id : null,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while marking statement as paid";
    return { success: false, error: message };
  }
}

export interface RevertStatementPaymentResult {
  statement: CreditCardStatementRow;
  revertedAmount: number;
  restoredCardDebt: number;
  reimbursedAccountId: string | null;
}

/**
 * Revierte o elimina de forma segura un pago de extracto registrado por error:
 * 1. Restaura el saldo en la cuenta de origen (reembolsando el débito y borrando la transacción de egreso asociada).
 * 2. Restaura la deuda en la tarjeta de crédito (sumando de nuevo el monto revertido).
 * 3. Restaura las transacciones y cuotas del período a estado pendiente (is_paid = false).
 * 4. Actualiza el extracto a pendiente (is_paid = false, paid_at = null, paid_amount = null, payment_type = null).
 */
export async function revertStatementPayment(
  rawInput: unknown
): Promise<ActionResult<RevertStatementPaymentResult>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const statementId =
      typeof rawInput === "string"
        ? rawInput
        : rawInput && typeof rawInput === "object" && "statementId" in rawInput
        ? String((rawInput as { statementId: unknown }).statementId)
        : "";

    if (!statementId) {
      return { success: false, error: "Se requiere un ID de extracto válido para revertir el pago." };
    }

    // 1. Obtener el extracto registrado
    const { data: statement, error: stmtErr } = await supabase
      .from("credit_card_statements")
      .select("*")
      .eq("id", statementId)
      .eq("user_id", user.id)
      .single();

    if (stmtErr || !statement) {
      return { success: false, error: "Extracto no encontrado o acceso denegado" };
    }

    const paidAmountNum = Number(statement.paid_amount ?? 0);
    if (!statement.is_paid && paidAmountNum <= 0) {
      return { success: false, error: "Este extracto no figura como pagado; no se puede revertir." };
    }

    const amountToRevertStr = roundMoney(statement.paid_amount || statement.total_amount);
    const amountToRevertNum = parseFloat(amountToRevertStr);

    // 2. Obtener la tarjeta de crédito
    const { data: card, error: cardErr } = await supabase
      .from("accounts")
      .select("*")
      .eq("id", statement.account_id)
      .eq("user_id", user.id)
      .single();

    if (cardErr || !card) {
      return { success: false, error: "Tarjeta de crédito asociada no encontrada" };
    }

    const restoredCardDebt = parseFloat(
      addMoney(roundMoney(card.current_balance), amountToRevertStr)
    );
    let reimbursedAccountId: string | null = statement.payment_account_id ?? null;
    let updatedStatement: CreditCardStatementRow;

    // 3. Ejecutar reversión atómica en PostgreSQL cuando RPC esté disponible
    const hasRpc = typeof (supabase as unknown as Record<string, unknown>).rpc === "function";

    if (hasRpc) {
      const { data: rpcStmt, error: rpcErr } = await supabase.rpc("revert_statement_payment_atomic", {
        p_statement_id: statement.id,
      });

      if (rpcErr || !rpcStmt) {
        return {
          success: false,
          error: `Error al revertir el pago de forma atómica: ${rpcErr?.message || "Unknown RPC error"}`,
        };
      }

      updatedStatement = rpcStmt;
    } else {
      // Fallback determinístico para pruebas unitarias con mocks de tablas
      let actualReimbursedAmountStr = amountToRevertStr;

      if (statement.payment_transaction_id) {
        const { data: linkedTx } = await supabase
          .from("transactions")
          .select("id, amount, four_per_thousand_amount, account_id")
          .eq("id", statement.payment_transaction_id)
          .eq("user_id", user.id)
          .single();

        if (linkedTx && linkedTx.amount) {
          actualReimbursedAmountStr = roundMoney(linkedTx.amount);
        }

        await supabase
          .from("transactions")
          .delete()
          .eq("id", statement.payment_transaction_id)
          .eq("user_id", user.id);
      }

      if (statement.payment_account_id && amountToRevertNum > 0) {
        const { data: payAcc } = await supabase
          .from("accounts")
          .select("*")
          .eq("id", statement.payment_account_id)
          .eq("user_id", user.id)
          .single();

        if (payAcc) {
          if (!statement.payment_transaction_id && payAcc.has_four_per_thousand) {
            const gmf = calculateFourPerThousand(amountToRevertStr, true, "expense");
            actualReimbursedAmountStr = addMoney(amountToRevertStr, gmf);
          }

          const newPayBal = parseFloat(
            addMoney(roundMoney(payAcc.current_balance), actualReimbursedAmountStr)
          );
          await supabase
            .from("accounts")
            .update({ current_balance: newPayBal })
            .eq("id", payAcc.id)
            .eq("user_id", user.id);
          reimbursedAccountId = payAcc.id;
        }
      }

      await supabase
        .from("accounts")
        .update({ current_balance: restoredCardDebt })
        .eq("id", card.id)
        .eq("user_id", user.id);

      const { data: directStmt, error: updateStmtErr } = await supabase
        .from("credit_card_statements")
        .update({
          is_paid: false,
          paid_at: null,
          paid_amount: null,
          payment_type: null,
          payment_account_id: null,
          payment_transaction_id: null,
          payment_four_per_thousand_amount: null,
          notes: "Pago revertido por el usuario",
        })
        .eq("id", statement.id)
        .eq("user_id", user.id)
        .select()
        .single();

      if (updateStmtErr || !directStmt) {
        return { success: false, error: `Error al revertir el extracto: ${updateStmtErr?.message}` };
      }

      updatedStatement = directStmt;
    }

    // 4. Restaurar transacciones del período (o todas las pagadas si fue full_debt) a is_paid = false
    const cardClosingDay = card.closing_day || 15;
    const cardPaymentDueDay = card.payment_due_day || 5;

    const { data: cardTxList } = await supabase
      .from("transactions")
      .select("*")
      .eq("account_id", card.id)
      .eq("user_id", user.id);

    const txIdsToUnmark: string[] = [];
    for (const tx of cardTxList || []) {
      if (!tx.is_paid) continue;
      if (statement.payment_type === "full_debt") {
        txIdsToUnmark.push(tx.id);
        continue;
      }

      if (!tx.is_installment || tx.installment_count <= 1) {
        const closingDate = calculateStatementClosingDate(tx.transaction_date, cardClosingDay);
        const { year, month } = parseCivilDate(closingDate);
        const txMonth = `${year}-${String(month).padStart(2, "0")}`;
        if (txMonth === statement.statement_month) {
          txIdsToUnmark.push(tx.id);
        }
      } else {
        const projections = projectTransactionInstallments(tx, {
          name: card.name,
          closing_day: cardClosingDay,
          payment_due_day: cardPaymentDueDay,
        });
        const inst = projections.find((p) => p.statementMonth === statement.statement_month);
        if (inst) {
          txIdsToUnmark.push(tx.id);
        }
      }
    }

    if (txIdsToUnmark.length > 0) {
      await supabase
        .from("transactions")
        .update({
          is_paid: false,
          paid_at: null,
        })
        .in("id", txIdsToUnmark)
        .eq("user_id", user.id);
    }

    try {
      revalidatePath("/credit-cards");
      revalidatePath("/accounts");
      revalidatePath("/transactions");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {}

    return {
      success: true,
      data: {
        statement: updatedStatement,
        revertedAmount: amountToRevertNum,
        restoredCardDebt,
        reimbursedAccountId,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error desconocido al revertir el pago del extracto";
    return { success: false, error: message };
  }
}

/**
 * Obtiene el registro de extracto de una tarjeta para un mes dado.
 */
export async function getStatementByMonth(
  creditCardAccountId: string,
  statementMonth: string
): Promise<ActionResult<CreditCardStatementRow | null>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const { data: statement, error } = await supabase
      .from("credit_card_statements")
      .select("*")
      .eq("account_id", creditCardAccountId)
      .eq("statement_month", statementMonth)
      .eq("user_id", user.id)
      .maybeSingle();

    if (error) {
      return { success: false, error: `Database error: ${error.message}` };
    }

    return { success: true, data: statement };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while fetching statement";
    return { success: false, error: message };
  }
}

/**
 * Lista todos los extractos registrados de todas las tarjetas del usuario autenticado.
 */
export async function listAllStatements(): Promise<ActionResult<CreditCardStatementRow[]>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const { data: statements, error } = await supabase
      .from("credit_card_statements")
      .select("*")
      .eq("user_id", user.id)
      .order("statement_month", { ascending: false });

    if (error) {
      return { success: false, error: `Database error: ${error.message}` };
    }

    return { success: true, data: statements || [] };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while listing all statements";
    return { success: false, error: message };
  }
}

/**
 * Lista todos los extractos registrados de una tarjeta de crédito.
 */
export async function listStatements(
  creditCardAccountId: string
): Promise<ActionResult<CreditCardStatementRow[]>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const { data: statements, error } = await supabase
      .from("credit_card_statements")
      .select("*")
      .eq("account_id", creditCardAccountId)
      .eq("user_id", user.id)
      .order("statement_month", { ascending: false });

    if (error) {
      return { success: false, error: `Database error: ${error.message}` };
    }

    return { success: true, data: statements || [] };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while listing statements";
    return { success: false, error: message };
  }
}

export interface PaymentAlert {
  id: string;
  cardId: string;
  cardName: string;
  amount: number;
  dueDate: string; // YYYY-MM-DD
  daysRemaining: number;
  status: "overdue" | "due_today" | "upcoming";
  statementMonth?: string;
  isPaid: boolean;
}

/**
 * Obtiene las alertas de fechas límite de pago y extractos pendientes para las tarjetas de crédito del usuario.
 */
export async function getPaymentAlerts(): Promise<ActionResult<PaymentAlert[]>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    // 1. Obtener tarjetas de crédito activas
    const { data: cards, error: cardsError } = await supabase
      .from("accounts")
      .select("*")
      .eq("user_id", user.id)
      .eq("account_type", "credit_card")
      .eq("is_active", true);

    if (cardsError) {
      return { success: false, error: `Database error while fetching cards: ${cardsError.message}` };
    }

    // 2. Obtener extractos registrados
    const { data: statements } = await supabase
      .from("credit_card_statements")
      .select("*")
      .eq("user_id", user.id);

    const now = new Date();
    const todayDate = formatCivilDate(now.getFullYear(), now.getMonth() + 1, now.getDate());

    const alerts: PaymentAlert[] = [];

    for (const card of cards || []) {
      const cardDebt = Number(card.current_balance) || 0;
      const closingDay = card.closing_day || 15;
      const paymentDueDay = card.payment_due_day || 5;

      // Calcular ciclo actual y fecha límite de pago
      const currentClosingDate = calculateStatementClosingDate(todayDate, closingDay);
      const currentDueDate = calculatePaymentDueDate(currentClosingDate, closingDay, paymentDueDay);
      const { year, month } = parseCivilDate(currentClosingDate);
      const statementMonth = `${year}-${String(month).padStart(2, "0")}`;

      // Verificar si el extracto ya está pagado
      const isPaid = statements?.some(
        (s) => s.account_id === card.id && s.statement_month === statementMonth && s.is_paid
      );

      // Si la tarjeta tiene deuda acumulada y no ha sido saldada
      if (cardDebt > 0 && !isPaid) {
        const daysRemaining = diffCivilDays(todayDate, currentDueDate);
        let status: "overdue" | "due_today" | "upcoming" = "upcoming";

        if (daysRemaining < 0) {
          status = "overdue";
        } else if (daysRemaining === 0) {
          status = "due_today";
        }

        alerts.push({
          id: `${card.id}_${statementMonth}`,
          cardId: card.id,
          cardName: card.name,
          amount: cardDebt,
          dueDate: currentDueDate,
          daysRemaining,
          status,
          statementMonth,
          isPaid: false,
        });
      }
    }

    // Ordenar: vencidos primero, luego los que vencen hoy, luego por días restantes ascendente
    alerts.sort((a, b) => {
      const priority = { overdue: 1, due_today: 2, upcoming: 3 };
      if (priority[a.status] !== priority[b.status]) {
        return priority[a.status] - priority[b.status];
      }
      return a.daysRemaining - b.daysRemaining;
    });

    return { success: true, data: alerts };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while fetching payment alerts";
    return { success: false, error: message };
  }
}

