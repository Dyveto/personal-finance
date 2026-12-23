"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  CreateTransactionSchema,
  CreateInstallmentPurchaseSchema,
  UpdateTransactionSchema,
  UuidParamSchema,
  type CreateTransactionInput,
  type CreateInstallmentPurchaseInput,
  type UpdateTransactionInput,
} from "@/lib/validations/finance";
import { addMoney, subtractMoney, splitInstallments, roundMoney } from "@/lib/finance/money";
import { calculateFourPerThousand } from "@/lib/finance/four-per-thousand";
import type { Database } from "@/types/database.types";
import type { ActionResult } from "@/types/actions";

export type TransactionRow = Database["public"]["Tables"]["transactions"]["Row"];

export interface ListTransactionsFilter {
  accountId?: string;
  categoryId?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

/**
 * Obtiene la lista de transacciones del usuario autenticado con filtros opcionales.
 */
export async function listTransactions(
  filters: ListTransactionsFilter = {}
): Promise<ActionResult<TransactionRow[]>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    let query = supabase
      .from("transactions")
      .select("*")
      .eq("user_id", user.id)
      .order("transaction_date", { ascending: false });

    if (filters.accountId) {
      query = query.eq("account_id", filters.accountId);
    }

    if (filters.categoryId) {
      query = query.eq("category_id", filters.categoryId);
    }

    if (filters.startDate) {
      query = query.gte("transaction_date", filters.startDate);
    }

    if (filters.endDate) {
      query = query.lte("transaction_date", filters.endDate);
    }

    if (filters.limit) {
      query = query.limit(filters.limit);
    }

    const { data: transactions, error } = await query;

    if (error) {
      return { success: false, error: `Database error: ${error.message}` };
    }

    return { success: true, data: transactions || [] };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while fetching transactions";
    return { success: false, error: message };
  }
}

/**
 * Resuelve el ID de una categoría para transacciones:
 * 1. Si se proporciona newCategoryName, busca si ya existe una categoría con ese nombre para el usuario
 *    (case-insensitive). Si no existe, la crea al vuelo.
 * 2. Si se proporciona categoryId, verifica pertenencia y compatibilidad de tipo.
 */
async function resolveCategoryId(
  supabase: ReturnType<typeof createClient>,
  userId: string,
  categoryId?: string | null,
  newCategoryName?: string | null,
  transactionType: "income" | "expense" = "expense"
): Promise<{ success: true; categoryId: string } | { success: false; error: string }> {
  // 1. Si se indicó un nombre de nueva categoría
  if (newCategoryName && newCategoryName.trim()) {
    const trimmedName = newCategoryName.trim();

    // Buscar si ya existe una categoría con este nombre y tipo para este usuario
    const { data: existing, error: searchError } = await supabase
      .from("categories")
      .select("id, category_type, is_active")
      .eq("user_id", userId)
      .ilike("name", trimmedName)
      .eq("category_type", transactionType)
      .maybeSingle();

    if (searchError) {
      return { success: false, error: `Error verificando categoría existente: ${searchError.message}` };
    }

    if (existing) {
      if (!existing.is_active) {
        await supabase
          .from("categories")
          .update({ is_active: true })
          .eq("id", existing.id)
          .eq("user_id", userId);
      }
      return { success: true, categoryId: existing.id };
    }

    // Crear la categoría al vuelo
    const { data: created, error: insertError } = await supabase
      .from("categories")
      .insert({
        user_id: userId,
        name: trimmedName,
        category_type: transactionType,
        is_default: false,
        is_active: true,
      })
      .select("id")
      .single();

    if (insertError || !created) {
      return {
        success: false,
        error: `Error creando categoría personalizada: ${insertError?.message || "Error desconocido"}`,
      };
    }

    return { success: true, categoryId: created.id };
  }

  // 2. Si se proporcionó un ID de categoría existente
  if (categoryId) {
    const { data: category, error: categoryError } = await supabase
      .from("categories")
      .select("id, category_type, is_active")
      .eq("id", categoryId)
      .eq("user_id", userId)
      .single();

    if (categoryError || !category) {
      return { success: false, error: "The selected category does not exist or access is denied" };
    }

    if (category.category_type !== transactionType) {
      return {
        success: false,
        error: `Category type '${category.category_type}' does not match transaction type '${transactionType}'`,
      };
    }

    return { success: true, categoryId: category.id };
  }

  return { success: false, error: "Debes seleccionar una categoría o ingresar el nombre de una nueva" };
}

/**
 * Registra una transacción estándar (Ingreso o Gasto) verificando propiedad de cuenta y categoría,
 * y actualizando el balance correspondiente con precisión decimal exacta.
 *
 * @param rawInput Datos de la transacción sin validar.
 */
export async function createTransaction(
  rawInput: unknown
): Promise<ActionResult<TransactionRow>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const parseResult = CreateTransactionSchema.safeParse(rawInput);
    if (!parseResult.success) {
      return {
        success: false,
        error: "Validation failed. Please verify the submitted transaction data.",
        validationErrors: parseResult.error.flatten().fieldErrors,
      };
    }

    const validated: CreateTransactionInput = parseResult.data;

    // 1. Validar que la cuenta pertenezca al usuario autenticado
    const { data: account, error: accountError } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance, is_active, has_four_per_thousand")
      .eq("id", validated.account_id)
      .eq("user_id", user.id)
      .single();

    if (accountError || !account) {
      return { success: false, error: "The selected account does not exist or access is denied" };
    }

    if (!account.is_active) {
      return { success: false, error: "Cannot register transactions on an inactive account" };
    }

    // Regla de negocio: No se pueden registrar ingresos en tarjetas de crédito
    if (account.account_type === "credit_card" && validated.transaction_type === "income") {
      return {
        success: false,
        error: "Income transactions cannot be registered against a credit card account",
      };
    }

    // 2. Validar y resolver la categoría (existente o creada al vuelo de forma transparente)
    const categoryResolution = await resolveCategoryId(
      supabase,
      user.id,
      validated.category_id,
      validated.new_category_name,
      validated.transaction_type
    );

    if (!categoryResolution.success) {
      return { success: false, error: categoryResolution.error };
    }

    const resolvedCategoryId = categoryResolution.categoryId;

    // 3. Evaluar cálculo de 4x1000 si la cuenta es de tipo banco y está gravada
    const isGmfTaxed = Boolean(
      account.account_type === "bank" &&
      account.has_four_per_thousand &&
      validated.transaction_type === "expense"
    );
    const gmfFeeStr = calculateFourPerThousand(validated.amount, isGmfTaxed, validated.transaction_type);
    const gmfFeeNum = parseFloat(gmfFeeStr);
    const hasGmfApplied = isGmfTaxed && gmfFeeNum > 0;

    // Calcular el monto total debitado de la cuenta (base + 4x1000)
    const currentBalanceStr = roundMoney(account.current_balance);
    const baseAmountStr = roundMoney(validated.amount);
    const totalDebitStr = hasGmfApplied ? addMoney(baseAmountStr, gmfFeeStr) : baseAmountStr;
    let newBalanceStr: string;

    if (account.account_type === "credit_card") {
      // En tarjetas de crédito, un gasto incrementa la deuda pendiente
      newBalanceStr = addMoney(currentBalanceStr, totalDebitStr);
    } else {
      // En cuentas bancarias o efectivo:
      // Ingreso incrementa el dinero disponible, gasto lo reduce
      newBalanceStr =
        validated.transaction_type === "income"
          ? addMoney(currentBalanceStr, totalDebitStr)
          : subtractMoney(currentBalanceStr, totalDebitStr);
    }

    const newBalanceNum = parseFloat(newBalanceStr);

    // 4. Insertar la transacción
    const insertPayload: Database["public"]["Tables"]["transactions"]["Insert"] = {
      user_id: user.id,
      account_id: validated.account_id,
      category_id: resolvedCategoryId,
      description: validated.description,
      amount: parseFloat(totalDebitStr),
      transaction_type: validated.transaction_type,
      transaction_date: validated.transaction_date,
      is_installment: validated.installment_count > 1,
      installment_count: validated.installment_count,
      four_per_thousand_amount: hasGmfApplied ? gmfFeeNum : null,
      is_four_per_thousand_applied: hasGmfApplied,
      notes: validated.notes ?? null,
    };

    const { data: insertedTransaction, error: insertError } = await supabase
      .from("transactions")
      .insert(insertPayload)
      .select()
      .single();

    if (insertError) {
      return { success: false, error: `Failed to insert transaction: ${insertError.message}` };
    }

    // 5. Actualizar el balance actual de la cuenta
    const { error: updateBalanceError } = await supabase
      .from("accounts")
      .update({ current_balance: newBalanceNum })
      .eq("id", account.id)
      .eq("user_id", user.id);

    if (updateBalanceError) {
      // Error crítico al actualizar balance
      return {
        success: false,
        error: `Transaction created, but failed to update account balance: ${updateBalanceError.message}`,
      };
    }

    try {
      revalidatePath("/transactions");
      revalidatePath("/accounts");
      revalidatePath("/credit-cards");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch (revalidateErr) {
      console.warn("Non-critical: revalidatePath failed after createTransaction:", revalidateErr);
    }

    return { success: true, data: insertedTransaction };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while creating transaction";
    return { success: false, error: message };
  }
}

/**
 * Registra una compra diferida a cuotas en una tarjeta de crédito,
 * calculando la distribución exacta de las cuotas con asignación de centavos.
 *
 * @param rawInput Datos de la compra diferida.
 */
export async function createInstallmentPurchase(
  rawInput: unknown
): Promise<ActionResult<{ transaction: TransactionRow; installments: string[] }>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const parseResult = CreateInstallmentPurchaseSchema.safeParse(rawInput);
    if (!parseResult.success) {
      return {
        success: false,
        error: "Validation failed. Please verify installment purchase data.",
        validationErrors: parseResult.error.flatten().fieldErrors,
      };
    }

    const validated: CreateInstallmentPurchaseInput = parseResult.data;

    // 1. Validar que la cuenta pertenezca al usuario y sea de tipo 'credit_card'
    const { data: account, error: accountError } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance, credit_limit, is_active")
      .eq("id", validated.account_id)
      .eq("user_id", user.id)
      .single();

    if (accountError || !account) {
      return { success: false, error: "Credit card account not found or access denied" };
    }

    if (account.account_type !== "credit_card") {
      return {
        success: false,
        error: "Installment purchases can only be registered on credit card accounts",
      };
    }

    if (!account.is_active) {
      return { success: false, error: "Credit card account is inactive" };
    }

    // 2. Validar y resolver categoría para compra diferida (tipo gasto)
    const categoryResolution = await resolveCategoryId(
      supabase,
      user.id,
      validated.category_id,
      validated.new_category_name,
      "expense"
    );

    if (!categoryResolution.success) {
      return { success: false, error: categoryResolution.error };
    }

    const resolvedCategoryId = categoryResolution.categoryId;

    // 3. Calcular la división de cuotas con precisión decimal
    const amountStr = roundMoney(validated.amount);
    const installments = splitInstallments(amountStr, validated.installment_count);

    // 4. Actualizar balance de la tarjeta (suma total de la compra incrementa la deuda)
    const currentBalanceStr = roundMoney(account.current_balance);
    const newBalanceStr = addMoney(currentBalanceStr, amountStr);
    const newBalanceNum = parseFloat(newBalanceStr);

    // 5. Insertar la transacción (almacenada como 1 registro con is_installment y installment_count)
    const insertPayload: Database["public"]["Tables"]["transactions"]["Insert"] = {
      user_id: user.id,
      account_id: validated.account_id,
      category_id: resolvedCategoryId,
      description: validated.description,
      amount: parseFloat(amountStr),
      transaction_type: "expense",
      transaction_date: validated.transaction_date,
      is_installment: validated.installment_count > 1,
      installment_count: validated.installment_count,
      notes: validated.notes ?? null,
    };

    const { data: insertedTransaction, error: insertError } = await supabase
      .from("transactions")
      .insert(insertPayload)
      .select()
      .single();

    if (insertError) {
      return { success: false, error: `Failed to insert installment transaction: ${insertError.message}` };
    }

    // 6. Actualizar el balance de la tarjeta de crédito
    const { error: updateBalanceError } = await supabase
      .from("accounts")
      .update({ current_balance: newBalanceNum })
      .eq("id", account.id)
      .eq("user_id", user.id);

    if (updateBalanceError) {
      return {
        success: false,
        error: `Transaction created, but failed to update card balance: ${updateBalanceError.message}`,
      };
    }

    try {
      revalidatePath("/transactions");
      revalidatePath("/accounts");
      revalidatePath("/credit-cards");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch (revalidateErr) {
      console.warn("Non-critical: revalidatePath failed after createInstallmentPurchase:", revalidateErr);
    }

    return {
      success: true,
      data: {
        transaction: insertedTransaction,
        installments,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while creating installment purchase";
    return { success: false, error: message };
  }
}

/**
 * Actualiza una transacción existente recalculando con precisión decimal
 * el balance de las cuentas afectadas (tanto cuenta origen como destino si fue reasignada).
 *
 * @param transactionId UUID de la transacción a actualizar.
 * @param rawInput Campos parciales a actualizar validados por UpdateTransactionSchema.
 */
export async function updateTransaction(
  transactionId: string,
  rawInput: unknown
): Promise<ActionResult<TransactionRow>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const uuidCheck = UuidParamSchema.safeParse(transactionId);
    if (!uuidCheck.success) {
      return { success: false, error: "ID de transacción inválido (formato UUID requerido)" };
    }

    const parseResult = UpdateTransactionSchema.safeParse(rawInput);
    if (!parseResult.success) {
      return {
        success: false,
        error: "Validation failed. Please verify transaction data.",
        validationErrors: parseResult.error.flatten().fieldErrors,
      };
    }

    const validated: UpdateTransactionInput = parseResult.data;

    // 1. Obtener la transacción existente asegurando pertenencia al usuario
    const { data: existingTx, error: fetchTxError } = await supabase
      .from("transactions")
      .select("*")
      .eq("id", transactionId)
      .eq("user_id", user.id)
      .single();

    if (fetchTxError || !existingTx) {
      return { success: false, error: "Transaction not found or access denied" };
    }

    const targetType = validated.transaction_type ?? existingTx.transaction_type;
    const targetAccountId = validated.account_id ?? existingTx.account_id;

    // 2. Si se actualiza la categoría o se introduce una nueva categoría al vuelo
    let resolvedCategoryId = existingTx.category_id;
    if (validated.new_category_name || validated.category_id || validated.transaction_type) {
      const categoryResolution = await resolveCategoryId(
        supabase,
        user.id,
        validated.category_id ?? (validated.new_category_name ? null : existingTx.category_id),
        validated.new_category_name,
        targetType
      );

      if (!categoryResolution.success) {
        return { success: false, error: categoryResolution.error };
      }

      resolvedCategoryId = categoryResolution.categoryId;
    }

    // 3. Validar la cuenta destino (y obtener has_four_per_thousand y saldo actual)
    const { data: targetAccount, error: accError } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance, is_active, has_four_per_thousand")
      .eq("id", targetAccountId)
      .eq("user_id", user.id)
      .single();

    if (accError || !targetAccount) {
      return { success: false, error: "Target account not found or access denied" };
    }

    if (targetAccountId !== existingTx.account_id && !targetAccount.is_active) {
      return { success: false, error: "Target account is inactive" };
    }

    if (targetAccount.account_type === "credit_card" && targetType === "income") {
      return { success: false, error: "Income transactions cannot be assigned to a credit card" };
    }

    // 4. Recalcular monto base, 4x1000 según la cuenta destino y monto total con aritmética decimal
    const oldGmfNum = existingTx.four_per_thousand_amount
      ? Number(existingTx.four_per_thousand_amount)
      : 0;
    const baseAmountStr =
      validated.amount !== undefined
        ? roundMoney(validated.amount)
        : existingTx.is_four_per_thousand_applied && oldGmfNum > 0
          ? subtractMoney(roundMoney(existingTx.amount), roundMoney(oldGmfNum))
          : roundMoney(existingTx.amount);

    const isGmfTaxed = Boolean(
      targetAccount.account_type === "bank" &&
        targetAccount.has_four_per_thousand &&
        targetType === "expense"
    );
    const gmfFeeStr = calculateFourPerThousand(baseAmountStr, isGmfTaxed, targetType);
    const gmfFeeNum = parseFloat(gmfFeeStr);
    const hasGmfApplied = isGmfTaxed && gmfFeeNum > 0;
    const totalAmountStr = hasGmfApplied ? addMoney(baseAmountStr, gmfFeeStr) : baseAmountStr;

    const finalDescription = validated.description ?? existingTx.description;
    const finalTransactionDate = validated.transaction_date ?? existingTx.transaction_date;
    const finalInstallmentCount = validated.installment_count ?? existingTx.installment_count;
    const finalIsInstallment = finalInstallmentCount > 1;
    const finalIsPaid = validated.is_paid ?? existingTx.is_paid;
    const finalNotes = validated.notes !== undefined ? validated.notes : existingTx.notes;
    const finalGmfAmount =
      validated.four_per_thousand_amount !== undefined
        ? validated.four_per_thousand_amount
        : hasGmfApplied
          ? gmfFeeNum
          : null;
    const finalGmfApplied =
      validated.is_four_per_thousand_applied !== undefined
        ? validated.is_four_per_thousand_applied
        : hasGmfApplied;
    const finalAmountNum = parseFloat(totalAmountStr);

    let updatedTx: TransactionRow;

    // 5. Ejecutar actualización atómica vía RPC transaccional en PostgreSQL cuando esté disponible
    const hasRpc = typeof (supabase as unknown as Record<string, unknown>).rpc === "function";

    if (hasRpc) {
      const { data: rpcTx, error: rpcError } = await supabase.rpc("update_transaction_atomic", {
        p_transaction_id: transactionId,
        p_account_id: targetAccountId,
        p_category_id: resolvedCategoryId,
        p_description: finalDescription,
        p_amount: finalAmountNum,
        p_transaction_type: targetType,
        p_transaction_date: finalTransactionDate,
        p_installment_count: finalInstallmentCount,
        p_is_installment: finalIsInstallment,
        p_is_paid: finalIsPaid,
        p_four_per_thousand_amount: finalGmfAmount,
        p_is_four_per_thousand_applied: finalGmfApplied,
        p_notes: finalNotes ?? null,
      });

      if (rpcError || !rpcTx) {
        return {
          success: false,
          error: `Failed to update transaction: ${rpcError?.message || "Unknown RPC error"}`,
        };
      }

      updatedTx = rpcTx;
    } else {
      // Fallback determinístico para entornos sin RPC (ej. pruebas unitarias con mocks de tablas)
      const updatePayload: Database["public"]["Tables"]["transactions"]["Update"] = {
        updated_at: new Date().toISOString(),
        account_id: targetAccountId,
        category_id: resolvedCategoryId,
        description: finalDescription,
        amount: finalAmountNum,
        transaction_type: targetType,
        transaction_date: finalTransactionDate,
        installment_count: finalInstallmentCount,
        is_installment: finalIsInstallment,
        is_paid: finalIsPaid,
        four_per_thousand_amount: finalGmfAmount,
        is_four_per_thousand_applied: finalGmfApplied,
        notes: finalNotes,
      };

      const { data: directTx, error: updateError } = await supabase
        .from("transactions")
        .update(updatePayload)
        .eq("id", transactionId)
        .eq("user_id", user.id)
        .select()
        .single();

      if (updateError || !directTx) {
        return { success: false, error: `Failed to update transaction: ${updateError?.message}` };
      }

      updatedTx = directTx;

      // Ajustar balances de cuentas afectadas utilizando aritmética decimal
      const oldAmountStr = roundMoney(existingTx.amount);
      const newAmountStr = roundMoney(updatedTx.amount);

      if (existingTx.account_id === targetAccountId) {
        // Misma cuenta: revertir efecto anterior y aplicar efecto nuevo
        let currentBalStr = roundMoney(targetAccount.current_balance);

        if (targetAccount.account_type === "credit_card") {
          if (existingTx.transaction_type === "expense" && !existingTx.is_paid) {
            currentBalStr = subtractMoney(currentBalStr, oldAmountStr);
          }
          if (updatedTx.transaction_type === "expense" && !updatedTx.is_paid) {
            currentBalStr = addMoney(currentBalStr, newAmountStr);
          }
          if (parseFloat(currentBalStr) < 0) currentBalStr = "0.00";
        } else {
          currentBalStr =
            existingTx.transaction_type === "income"
              ? subtractMoney(currentBalStr, oldAmountStr)
              : addMoney(currentBalStr, oldAmountStr);
          currentBalStr =
            updatedTx.transaction_type === "income"
              ? addMoney(currentBalStr, newAmountStr)
              : subtractMoney(currentBalStr, newAmountStr);
        }

        const { error: accUpdateError } = await supabase
          .from("accounts")
          .update({
            current_balance: parseFloat(currentBalStr),
            updated_at: new Date().toISOString(),
          })
          .eq("id", targetAccount.id)
          .eq("user_id", user.id);

        if (accUpdateError) {
          return {
            success: false,
            error: `Failed to update account balance: ${accUpdateError.message}`,
          };
        }
      } else {
        // Cambio de cuenta: 1) Revertir en cuenta original
        const { data: oldAccount, error: oldAccFetchError } = await supabase
          .from("accounts")
          .select("id, account_type, current_balance")
          .eq("id", existingTx.account_id)
          .eq("user_id", user.id)
          .single();

        if (oldAccFetchError || !oldAccount) {
          return { success: false, error: "Original account not found or access denied" };
        }

        let oldBalStr = roundMoney(oldAccount.current_balance);

        if (oldAccount.account_type === "credit_card") {
          if (existingTx.transaction_type === "expense" && !existingTx.is_paid) {
            oldBalStr = subtractMoney(oldBalStr, oldAmountStr);
            if (parseFloat(oldBalStr) < 0) oldBalStr = "0.00";
          }
        } else {
          oldBalStr =
            existingTx.transaction_type === "income"
              ? subtractMoney(oldBalStr, oldAmountStr)
              : addMoney(oldBalStr, oldAmountStr);
        }

        const { error: oldAccUpdateError } = await supabase
          .from("accounts")
          .update({
            current_balance: parseFloat(oldBalStr),
            updated_at: new Date().toISOString(),
          })
          .eq("id", oldAccount.id)
          .eq("user_id", user.id);

        if (oldAccUpdateError) {
          return {
            success: false,
            error: `Failed to revert original account balance: ${oldAccUpdateError.message}`,
          };
        }

        // 2) Aplicar en nueva cuenta
        let newBalStr = roundMoney(targetAccount.current_balance);

        if (targetAccount.account_type === "credit_card") {
          if (updatedTx.transaction_type === "expense" && !updatedTx.is_paid) {
            newBalStr = addMoney(newBalStr, newAmountStr);
          }
        } else {
          newBalStr =
            updatedTx.transaction_type === "income"
              ? addMoney(newBalStr, newAmountStr)
              : subtractMoney(newBalStr, newAmountStr);
        }

        const { error: newAccUpdateError } = await supabase
          .from("accounts")
          .update({
            current_balance: parseFloat(newBalStr),
            updated_at: new Date().toISOString(),
          })
          .eq("id", targetAccount.id)
          .eq("user_id", user.id);

        if (newAccUpdateError) {
          return {
            success: false,
            error: `Failed to update target account balance: ${newAccUpdateError.message}`,
          };
        }
      }
    }

    try {
      revalidatePath("/transactions");
      revalidatePath("/accounts");
      revalidatePath("/credit-cards");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch (revalidateErr) {
      console.warn("Non-critical: revalidatePath failed after updateTransaction:", revalidateErr);
    }

    return { success: true, data: updatedTx };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while updating transaction";
    return { success: false, error: message };
  }
}

/**
 * Elimina una transacción (gasto, ingreso o compra a cuotas) y recalcula
 * con exactitud decimal el saldo de la cuenta afectada.
 *
 * @param transactionId UUID de la transacción a eliminar.
 */
export async function deleteTransaction(
  transactionId: string
): Promise<ActionResult<{ id: string; accountId: string }>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const uuidCheck = UuidParamSchema.safeParse(transactionId);
    if (!uuidCheck.success) {
      return { success: false, error: "ID de transacción inválido (formato UUID requerido)" };
    }

    // 1. Obtener los datos de la transacción antes de eliminarla
    const { data: transaction, error: fetchTxError } = await supabase
      .from("transactions")
      .select("*")
      .eq("id", transactionId)
      .eq("user_id", user.id)
      .single();

    if (fetchTxError || !transaction) {
      return { success: false, error: "Transaction not found or access denied" };
    }

    // 2. Obtener la cuenta vinculada para actualizar su balance
    const { data: account } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance")
      .eq("id", transaction.account_id)
      .eq("user_id", user.id)
      .single();

    // 3. Eliminar la transacción
    const { error: deleteError } = await supabase
      .from("transactions")
      .delete()
      .eq("id", transactionId)
      .eq("user_id", user.id);

    if (deleteError) {
      return { success: false, error: `Failed to delete transaction: ${deleteError.message}` };
    }

    // 4. Recalcular y actualizar balance de la cuenta afectada
    if (account) {
      const currentBalStr = roundMoney(account.current_balance);
      const amountStr = roundMoney(transaction.amount);
      let newBalanceStr: string;

      if (account.account_type === "credit_card") {
        // En tarjetas de crédito: eliminar un gasto no pagado reduce la deuda
        if (transaction.transaction_type === "expense" && !transaction.is_paid) {
          newBalanceStr = subtractMoney(currentBalStr, amountStr);
          if (parseFloat(newBalanceStr) < 0) newBalanceStr = "0.00";
        } else {
          newBalanceStr = currentBalStr;
        }
      } else {
        // En cuentas de efectivo/banco:
        // Eliminar un ingreso reduce el saldo disponible.
        // Eliminar un gasto restaura el dinero disponible.
        newBalanceStr =
          transaction.transaction_type === "income"
            ? subtractMoney(currentBalStr, amountStr)
            : addMoney(currentBalStr, amountStr);
      }

      await supabase
        .from("accounts")
        .update({
          current_balance: parseFloat(newBalanceStr),
          updated_at: new Date().toISOString(),
        })
        .eq("id", account.id)
        .eq("user_id", user.id);
    }

    try {
      revalidatePath("/transactions");
      revalidatePath("/accounts");
      revalidatePath("/credit-cards");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch (revalidateErr) {
      console.warn("Non-critical: revalidatePath failed after deleteTransaction:", revalidateErr);
    }

    return {
      success: true,
      data: { id: transactionId, accountId: transaction.account_id },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error while deleting transaction";
    return { success: false, error: message };
  }
}


