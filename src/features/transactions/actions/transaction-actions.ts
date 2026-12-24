"use server";

import { revalidatePath } from "next/cache";
import Decimal from "decimal.js";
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
import { addMoney, subtractMoney, splitInstallments, roundMoney, compareMoney } from "@/lib/finance/money";
import { calculateFourPerThousand } from "@/lib/finance/four-per-thousand";
import { evaluateInstallmentDateCoherence } from "@/lib/finance/projections";
import type { Database } from "@/types/database.types";
import type { ActionResult } from "@/types/actions";

export interface TransactionCategorySummary {
  id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  category_type?: "income" | "expense";
}

export type TransactionRow = Database["public"]["Tables"]["transactions"]["Row"] & {
  category_ids?: string[];
  categories?: TransactionCategorySummary[];
};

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

    let pivotMatchedTxIds: string[] | null = null;
    if (filters.categoryId) {
      const { data: pivotMatches, error: pivotFilterErr } = await supabase
        .from("transaction_categories")
        .select("transaction_id")
        .eq("user_id", user.id)
        .eq("category_id", filters.categoryId);

      if (!pivotFilterErr && pivotMatches && pivotMatches.length > 0) {
        pivotMatchedTxIds = pivotMatches.map((m) => m.transaction_id);
      }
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
      if (pivotMatchedTxIds && pivotMatchedTxIds.length > 0) {
        query = query.or(
          `category_id.eq.${filters.categoryId},id.in.(${pivotMatchedTxIds.join(",")})`
        );
      } else {
        query = query.eq("category_id", filters.categoryId);
      }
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

    const txRows = transactions || [];
    if (txRows.length === 0) {
      return { success: true, data: [] };
    }

    // Hidratar categorías múltiples sin multiplicar filas ni alterar montos
    const txIds = txRows.map((t) => t.id);
    const { data: pivotData, error: pivotError } = await supabase
      .from("transaction_categories")
      .select("transaction_id, category_id, created_at, categories(id, name, icon, color, category_type)")
      .eq("user_id", user.id)
      .in("transaction_id", txIds)
      .order("created_at", { ascending: true });

    if (pivotError || !pivotData) {
      return {
        success: true,
        data: txRows.map((t) => ({
          ...t,
          category_ids: t.category_id ? [t.category_id] : [],
        })),
      };
    }

    const categoriesByTxId = new Map<string, TransactionCategorySummary[]>();
    for (const row of pivotData) {
      const catRel = (
        row as unknown as {
          categories?: TransactionCategorySummary | TransactionCategorySummary[] | null;
        }
      ).categories;
      const catObj = Array.isArray(catRel) ? catRel[0] : catRel;
      if (!catObj) continue;

      const list = categoriesByTxId.get(row.transaction_id) ?? [];
      if (!list.some((c) => c.id === catObj.id)) {
        list.push(catObj);
      }
      categoriesByTxId.set(row.transaction_id, list);
    }

    const hydratedTransactions: TransactionRow[] = txRows.map((tx) => {
      const rawList = categoriesByTxId.get(tx.id) ?? [];
      // Ordenar poniendo la categoría principal (transactions.category_id) primero
      const orderedList = [...rawList].sort((a, b) => {
        if (a.id === tx.category_id) return -1;
        if (b.id === tx.category_id) return 1;
        return 0;
      });
      const orderedIds =
        orderedList.length > 0
          ? orderedList.map((c) => c.id)
          : tx.category_id
            ? [tx.category_id]
            : [];

      return {
        ...tx,
        category_ids: orderedIds,
        categories: orderedList,
      };
    });

    return { success: true, data: hydratedTransactions };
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
 * Resuelve y valida ownership + tipo de múltiples categorías (deduplicadas),
 * manteniendo compatibilidad con single-category cuando solo se envía category_id o new_category_name.
 */
async function resolveMultipleCategories(
  supabase: ReturnType<typeof createClient>,
  userId: string,
  options: {
    categoryId?: string | null;
    categoryIds?: string[];
    newCategoryName?: string | null;
    transactionType: "income" | "expense";
  }
): Promise<
  | { success: true; primaryCategoryId: string; categoryIds: string[]; hasExplicitMulti: boolean }
  | { success: false; error: string }
> {
  const { categoryId, categoryIds, newCategoryName, transactionType } = options;

  // Compatibilidad exacta con flujo clásico de 1 categoría si no se envió categoryIds
  if (!categoryIds || categoryIds.length === 0) {
    const singleRes = await resolveCategoryId(
      supabase,
      userId,
      categoryId,
      newCategoryName,
      transactionType
    );
    if (!singleRes.success) return singleRes;
    return {
      success: true,
      primaryCategoryId: singleRes.categoryId,
      categoryIds: [singleRes.categoryId],
      hasExplicitMulti: false,
    };
  }

  // Deduplicar preservando orden (categoryId primero si también fue enviado)
  const orderedSeed = categoryId ? [categoryId, ...categoryIds] : [...categoryIds];
  const uniqueIds = Array.from(new Set(orderedSeed));

  // Si además se indicó nueva categoría al vuelo, crearla/resolverla primero
  let createdCategoryId: string | null = null;
  if (newCategoryName && newCategoryName.trim()) {
    const newRes = await resolveCategoryId(supabase, userId, null, newCategoryName, transactionType);
    if (!newRes.success) return newRes;
    createdCategoryId = newRes.categoryId;
  }

  if (uniqueIds.length > 0) {
    const { data: foundCategories, error: catErr } = await supabase
      .from("categories")
      .select("id, category_type, is_active")
      .eq("user_id", userId)
      .in("id", uniqueIds);

    if (catErr || !foundCategories || foundCategories.length !== uniqueIds.length) {
      return {
        success: false,
        error: "Una o más categorías seleccionadas no existen o no pertenecen al usuario",
      };
    }

    const wrongType = foundCategories.find((c) => c.category_type !== transactionType);
    if (wrongType) {
      return {
        success: false,
        error: `Category type '${wrongType.category_type}' does not match transaction type '${transactionType}'`,
      };
    }
  }

  const finalIds = createdCategoryId
    ? Array.from(new Set([...uniqueIds, createdCategoryId]))
    : uniqueIds;

  return {
    success: true,
    primaryCategoryId: finalIds[0],
    categoryIds: finalIds,
    hasExplicitMulti: true,
  };
}

/**
 * Sincroniza la tabla pivote transaction_categories para una transacción del usuario autenticado.
 */
async function syncTransactionCategoriesPivot(
  supabase: ReturnType<typeof createClient>,
  userId: string,
  transactionId: string,
  categoryIds: string[]
): Promise<{ success: true } | { success: false; error: string }> {
  const { error: deleteErr } = await supabase
    .from("transaction_categories")
    .delete()
    .eq("transaction_id", transactionId)
    .eq("user_id", userId);

  if (deleteErr) {
    return {
      success: false,
      error: `Error sincronizando categorías de la transacción: ${deleteErr.message}`,
    };
  }

  const rows = categoryIds.map((categoryId) => ({
    transaction_id: transactionId,
    category_id: categoryId,
    user_id: userId,
  }));

  const { error: upsertErr } = await supabase
    .from("transaction_categories")
    .upsert(rows, { onConflict: "transaction_id,category_id" });

  if (upsertErr) {
    return {
      success: false,
      error: `Error guardando categorías de la transacción: ${upsertErr.message}`,
    };
  }

  return { success: true };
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

    // Regla de negocio: No se pueden registrar ingresos ni transferencias salientes en tarjetas de crédito
    if (
      account.account_type === "credit_card" &&
      (validated.transaction_type === "income" || validated.transaction_type === "transfer")
    ) {
      return {
        success: false,
        error:
          validated.transaction_type === "transfer"
            ? "Las transferencias entre cuentas no pueden originarse desde una tarjeta de crédito"
            : "Income transactions cannot be registered against a credit card account",
      };
    }

    // 1b. Si es transferencia, validar cuenta destino perteneciente al mismo usuario
    let destinationAccount: {
      id: string;
      account_type: string;
      current_balance: number;
      is_active: boolean;
    } | null = null;

    if (validated.transaction_type === "transfer") {
      if (!validated.destination_account_id || validated.destination_account_id === validated.account_id) {
        return {
          success: false,
          error: "Debes seleccionar una cuenta destino válida y distinta a la cuenta origen",
        };
      }

      const { data: destAcc, error: destError } = await supabase
        .from("accounts")
        .select("id, account_type, current_balance, is_active")
        .eq("id", validated.destination_account_id)
        .eq("user_id", user.id)
        .single();

      if (destError || !destAcc) {
        return {
          success: false,
          error: "La cuenta destino no existe o no pertenece al usuario autenticado",
        };
      }

      if (!destAcc.is_active) {
        return { success: false, error: "La cuenta destino está inactiva" };
      }

      destinationAccount = destAcc;
    }

    // 2. Validar y resolver categoría(s) (existente(s) o creada al vuelo de forma transparente)
    const categoryLookupType: "income" | "expense" =
      validated.transaction_type === "transfer" ? "expense" : validated.transaction_type;
    const hasExplicitCategoryInput = Boolean(
      validated.category_id ||
        (validated.categoryIds && validated.categoryIds.length > 0) ||
        validated.new_category_name
    );

    const categoryResolution =
      validated.transaction_type === "transfer" && !hasExplicitCategoryInput
        ? await resolveCategoryId(supabase, user.id, null, "Transferencias", "expense")
        : await resolveMultipleCategories(supabase, user.id, {
            categoryId: validated.category_id,
            categoryIds: validated.categoryIds,
            newCategoryName: validated.new_category_name,
            transactionType: categoryLookupType,
          });

    if (!categoryResolution.success) {
      return { success: false, error: categoryResolution.error };
    }

    const resolvedCategoryId =
      "primaryCategoryId" in categoryResolution
        ? categoryResolution.primaryCategoryId
        : categoryResolution.categoryId;
    const resolvedCategoryIdsList =
      "categoryIds" in categoryResolution
        ? categoryResolution.categoryIds
        : [resolvedCategoryId];
    const hasExplicitMulti =
      "hasExplicitMulti" in categoryResolution ? categoryResolution.hasExplicitMulti : false;

    // 3. Evaluar cálculo de 4x1000 si la cuenta es de tipo banco y está gravada
    const isGmfTaxed = Boolean(
      account.account_type === "bank" &&
      account.has_four_per_thousand &&
      (validated.transaction_type === "expense" || validated.transaction_type === "transfer")
    );
    const gmfFeeStr = calculateFourPerThousand(validated.amount, isGmfTaxed, validated.transaction_type);
    const gmfFeeNum = parseFloat(gmfFeeStr);
    const hasGmfApplied = isGmfTaxed && gmfFeeNum > 0;

    // Calcular el monto total debitado de la cuenta (base + 4x1000)
    const currentBalanceStr = roundMoney(account.current_balance);
    const baseAmountStr = roundMoney(validated.amount);
    const totalDebitStr = hasGmfApplied ? addMoney(baseAmountStr, gmfFeeStr) : baseAmountStr;

    if (
      validated.transaction_type === "transfer" &&
      compareMoney(currentBalanceStr, totalDebitStr) < 0
    ) {
      return {
        success: false,
        error: `Saldo insuficiente en la cuenta origen. Requerido: $${totalDebitStr} COP (incluye $${gmfFeeStr} de 4x1000). Disponible: $${currentBalanceStr} COP.`,
      };
    }

    let newBalanceStr: string;

    if (account.account_type === "credit_card") {
      // En tarjetas de crédito, un gasto incrementa la deuda pendiente
      newBalanceStr = addMoney(currentBalanceStr, totalDebitStr);
    } else {
      // En cuentas bancarias o efectivo:
      // Ingreso incrementa el dinero disponible; gasto o transferencia saliente lo reduce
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
      ...(validated.transaction_type === "transfer" && destinationAccount
        ? { destination_account_id: destinationAccount.id }
        : {}),
      category_id: resolvedCategoryId,
      description: validated.description,
      amount: parseFloat(totalDebitStr),
      transaction_type: validated.transaction_type,
      transaction_date: validated.transaction_date,
      is_installment: validated.installment_count > 1,
      installment_count: validated.installment_count,
      four_per_thousand_amount: hasGmfApplied ? gmfFeeNum : null,
      is_four_per_thousand_applied: hasGmfApplied,
      ...(validated.is_reimbursement ? { is_reimbursement: true } : {}),
      ...(validated.is_loan_principal ? { is_loan_principal: true } : {}),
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

    if (hasExplicitMulti) {
      const pivotSync = await syncTransactionCategoriesPivot(
        supabase,
        user.id,
        insertedTransaction.id,
        resolvedCategoryIdsList
      );
      if (!pivotSync.success) {
        return { success: false, error: pivotSync.error };
      }
    }

    // 5. Actualizar el balance actual de la cuenta origen (y destino si es transferencia)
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

    if (validated.transaction_type === "transfer" && destinationAccount) {
      const destCurrentStr = roundMoney(destinationAccount.current_balance);
      const destNewStr =
        destinationAccount.account_type === "credit_card"
          ? (() => {
              const reduced = subtractMoney(destCurrentStr, baseAmountStr);
              return parseFloat(reduced) < 0 ? "0.00" : reduced;
            })()
          : addMoney(destCurrentStr, baseAmountStr);

      const { error: destUpdateError } = await supabase
        .from("accounts")
        .update({ current_balance: parseFloat(destNewStr) })
        .eq("id", destinationAccount.id)
        .eq("user_id", user.id);

      if (destUpdateError) {
        // Compensar balance origen para evitar estado parcial
        await supabase
          .from("accounts")
          .update({ current_balance: parseFloat(currentBalanceStr) })
          .eq("id", account.id)
          .eq("user_id", user.id);
        return {
          success: false,
          error: `Transfer created, but failed to credit destination account: ${destUpdateError.message}`,
        };
      }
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

    return {
      success: true,
      data: {
        ...insertedTransaction,
        category_ids: resolvedCategoryIdsList,
      },
    };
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
      .select("id, account_type, current_balance, credit_limit, closing_day, payment_due_day, is_active")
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

    // 2. Validar y resolver categoría(s) para compra diferida (tipo gasto)
    const categoryResolution = await resolveMultipleCategories(supabase, user.id, {
      categoryId: validated.category_id,
      categoryIds: validated.categoryIds,
      newCategoryName: validated.new_category_name,
      transactionType: "expense",
    });

    if (!categoryResolution.success) {
      return { success: false, error: categoryResolution.error };
    }

    const resolvedCategoryId = categoryResolution.primaryCategoryId;

    // 3. Calcular la división de cuotas con precisión decimal
    const amountStr = roundMoney(validated.amount);
    const installments = splitInstallments(amountStr, validated.installment_count);
    const paidInstallmentsCount = validated.paid_installments_count ?? 0;

    if (paidInstallmentsCount > 0 && paidInstallmentsCount >= validated.installment_count) {
      return {
        success: false,
        error: "Las cuotas previas pagadas deben ser estrictamente menores al total de cuotas.",
      };
    }

    if (paidInstallmentsCount > 0) {
      const closingDay = (account as { closing_day?: number | null }).closing_day ?? 15;
      const paymentDueDay = (account as { payment_due_day?: number | null }).payment_due_day ?? 5;
      const coherence = evaluateInstallmentDateCoherence({
        transactionDate: validated.transaction_date,
        closingDay,
        paymentDueDay,
        totalInstallments: validated.installment_count,
        paidInstallmentsCount,
      });

      if (coherence.isFuturePurchaseWithPaid && coherence.warning) {
        return {
          success: false,
          error: coherence.warning,
        };
      }

      if (!coherence.isCoherent && coherence.warning) {
        console.warn("[InstallmentDateCoherence]", coherence.warning);
      }
    }

    let historicalPaidStr = "0.00";
    for (let i = 0; i < paidInstallmentsCount; i++) {
      historicalPaidStr = addMoney(historicalPaidStr, installments[i]);
    }
    const pendingDebtStr = subtractMoney(amountStr, historicalPaidStr);

    // 4. Actualizar balance de la tarjeta (únicamente con el saldo pendiente real, sin inflar con cuotas históricas)
    const currentBalanceStr = roundMoney(account.current_balance);
    const newBalanceStr = addMoney(currentBalanceStr, pendingDebtStr);
    const newBalanceNum = parseFloat(newBalanceStr);

    // 5. Insertar la transacción (almacenada como 1 registro con trazabilidad de cuotas previas)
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
      paid_installments_count: paidInstallmentsCount,
      historical_paid_amount: parseFloat(historicalPaidStr),
      is_already_started: paidInstallmentsCount > 0,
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

    if (categoryResolution.hasExplicitMulti) {
      const pivotSync = await syncTransactionCategoriesPivot(
        supabase,
        user.id,
        insertedTransaction.id,
        categoryResolution.categoryIds
      );
      if (!pivotSync.success) {
        return { success: false, error: pivotSync.error };
      }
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

    // 2. Si se actualiza la(s) categoría(s) o se introduce una nueva categoría al vuelo
    let resolvedCategoryId = existingTx.category_id;
    let resolvedCategoryIds: string[] | null = null;
    if (
      (validated.categoryIds && validated.categoryIds.length > 0) ||
      validated.new_category_name ||
      validated.category_id ||
      validated.transaction_type
    ) {
      const categoryResolution = await resolveMultipleCategories(supabase, user.id, {
        categoryId:
          validated.category_id ??
          (validated.new_category_name || (validated.categoryIds && validated.categoryIds.length > 0)
            ? null
            : existingTx.category_id),
        categoryIds: validated.categoryIds,
        newCategoryName: validated.new_category_name,
        transactionType: targetType === "transfer" ? "expense" : targetType,
      });

      if (!categoryResolution.success) {
        return { success: false, error: categoryResolution.error };
      }

      resolvedCategoryId = categoryResolution.primaryCategoryId;
      if (categoryResolution.hasExplicitMulti) {
        resolvedCategoryIds = categoryResolution.categoryIds;
      }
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

    if (targetAccount.account_type === "credit_card" && (targetType === "income" || targetType === "transfer")) {
      return {
        success: false,
        error:
          targetType === "transfer"
            ? "Outgoing transfer transactions cannot originate from a credit card"
            : "Income transactions cannot be assigned to a credit card",
      };
    }

    const targetDestinationAccountId =
      targetType === "transfer"
        ? validated.destination_account_id ?? existingTx.destination_account_id ?? null
        : null;

    let targetDestAccount: {
      id: string;
      account_type: string;
      current_balance: number;
      is_active: boolean;
    } | null = null;

    if (targetType === "transfer") {
      if (!targetDestinationAccountId || targetDestinationAccountId === targetAccountId) {
        return {
          success: false,
          error: "Debes seleccionar una cuenta destino válida y distinta a la cuenta origen",
        };
      }

      const { data: destAcc, error: destAccErr } = await supabase
        .from("accounts")
        .select("id, account_type, current_balance, is_active")
        .eq("id", targetDestinationAccountId)
        .eq("user_id", user.id)
        .single();

      if (destAccErr || !destAcc) {
        return { success: false, error: "Destination account not found or access denied" };
      }

      if (!destAcc.is_active) {
        return { success: false, error: "Destination account is inactive" };
      }

      targetDestAccount = destAcc;
    }

    // 4. Recalcular monto base, 4x1000 según la cuenta origen y monto total con Decimal.js (NUMERIC(12,2))
    const oldGmfDec = existingTx.four_per_thousand_amount
      ? new Decimal(roundMoney(existingTx.four_per_thousand_amount))
      : new Decimal(0);
    const oldGmfNum = oldGmfDec.toNumber();
    const oldAmountDec = new Decimal(roundMoney(existingTx.amount));
    const baseAmountStr =
      validated.amount !== undefined
        ? roundMoney(validated.amount)
        : existingTx.is_four_per_thousand_applied && oldGmfDec.gt(0)
          ? subtractMoney(roundMoney(existingTx.amount), oldGmfDec.toFixed(2))
          : roundMoney(existingTx.amount);

    const isGmfTaxed = Boolean(
      targetAccount.account_type === "bank" &&
        targetAccount.has_four_per_thousand &&
        (targetType === "expense" || targetType === "transfer")
    );
    const gmfFeeStr = calculateFourPerThousand(baseAmountStr, isGmfTaxed, targetType);
    const gmfFeeDec = new Decimal(gmfFeeStr).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const gmfFeeNum = gmfFeeDec.toNumber();
    const hasGmfApplied = isGmfTaxed && gmfFeeDec.gt(0);
    const totalAmountStr = hasGmfApplied ? addMoney(baseAmountStr, gmfFeeStr) : baseAmountStr;
    const totalAmountDec = new Decimal(totalAmountStr).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    // 4.1 Validación estricta de saldo suficiente en la cuenta origen para transferencias
    //     (revierta previamente el efecto de la transacción anterior si involucra esta misma cuenta).
    if (targetType === "transfer") {
      let effectiveAvailableDec = new Decimal(roundMoney(targetAccount.current_balance));

      if (existingTx.account_id === targetAccountId) {
        if (existingTx.transaction_type === "income") {
          effectiveAvailableDec = effectiveAvailableDec.minus(oldAmountDec);
        } else {
          // expense o transfer saliente: devolver total descontado (incluye oldGmf)
          effectiveAvailableDec = effectiveAvailableDec.plus(oldAmountDec);
        }
      }

      if (
        existingTx.transaction_type === "transfer" &&
        existingTx.destination_account_id === targetAccountId
      ) {
        // Caso intercambio A -> B a B -> A: revertir el abono neto previo en B antes de debitar como nuevo origen
        const oldPrincipalDec =
          existingTx.is_four_per_thousand_applied && oldGmfDec.gt(0)
            ? Decimal.max(0, oldAmountDec.minus(oldGmfDec))
            : oldAmountDec;
        effectiveAvailableDec = effectiveAvailableDec.minus(oldPrincipalDec);
      }

      effectiveAvailableDec = effectiveAvailableDec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

      if (effectiveAvailableDec.lt(totalAmountDec)) {
        return {
          success: false,
          error: `Saldo insuficiente en la cuenta origen para esta transferencia. Disponible: $${effectiveAvailableDec.toFixed(2)} COP, requerido: $${totalAmountDec.toFixed(2)} COP${hasGmfApplied ? ` (incluye $${gmfFeeDec.toFixed(2)} COP de 4x1000)` : ""}.`,
        };
      }
    }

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
    const finalAmountNum = totalAmountDec.toNumber();

    let updatedTx: TransactionRow;

    // 5. Ejecutar actualización atómica:
    //    - Si la edición involucra una transferencia (anterior o nueva) con cambio estructural
    //      en cuenta origen, cuenta destino, monto o tipo, en Supabase real (hasRpc) ejecutamos
    //      reemplazo explícito tipo borrar-y-crear (DELETE + INSERT) sin mezclar con update_transaction_atomic.
    //      Así los triggers AFTER DELETE / AFTER INSERT recalculan de forma limpia y determinista
    //      tanto old_source/old_dest (revirtiendo old_amount + old_gmf y old_principal) como new_source/new_dest,
    //      evitando conflictos si la RPC remota no está alineada.
    const hasRpc = typeof (supabase as unknown as Record<string, unknown>).rpc === "function";
    const isTransferInvolved =
      existingTx.transaction_type === "transfer" || targetType === "transfer";
    const hasTransferStructuralChange =
      isTransferInvolved &&
      (existingTx.account_id !== targetAccountId ||
        (existingTx.destination_account_id ?? null) !== (targetDestinationAccountId ?? null) ||
        !oldAmountDec.eq(totalAmountDec) ||
        existingTx.transaction_type !== targetType);

    if (hasRpc && hasTransferStructuralChange) {
      // Respaldar categorías pivote antes de DELETE (ON DELETE CASCADE en transaction_categories)
      let categoryIdsToRestore: string[] = resolvedCategoryIds ? [...resolvedCategoryIds] : [];
      if (categoryIdsToRestore.length === 0) {
        const { data: existingPivot } = await supabase
          .from("transaction_categories")
          .select("category_id")
          .eq("transaction_id", transactionId)
          .eq("user_id", user.id);

        if (existingPivot && existingPivot.length > 0) {
          categoryIdsToRestore = existingPivot.map((row) => row.category_id);
        } else if (resolvedCategoryId) {
          categoryIdsToRestore = [resolvedCategoryId];
        }
      }

      // 1) Reversión exacta equivalente a deleteTransaction: DELETE dispara AFTER DELETE
      //    recalculando old_source (devuelve old_amount = base + old_gmf) y old_dest (resta old_principal).
      const { error: deleteErr } = await supabase
        .from("transactions")
        .delete()
        .eq("id", transactionId)
        .eq("user_id", user.id);

      if (deleteErr) {
        console.error("[updateTransaction] transfer delete failed:", deleteErr.message);
        return {
          success: false,
          error: "No se pudo revertir la transferencia anterior para editarla. Intenta nuevamente.",
        };
      }

      // 2) Aplicación equivalente a createTransaction: INSERT con el mismo id dispara AFTER INSERT
      //    recalculando new_source (debita new_amount + new_gmf) y new_dest (acredita new_base).
      const replacementPayload: Database["public"]["Tables"]["transactions"]["Insert"] = {
        id: existingTx.id,
        user_id: user.id,
        account_id: targetAccountId,
        destination_account_id: targetType === "transfer" ? targetDestinationAccountId : null,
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
        is_reimbursement:
          validated.is_reimbursement !== undefined
            ? validated.is_reimbursement
            : existingTx.is_reimbursement,
        is_loan_principal:
          validated.is_loan_principal !== undefined
            ? validated.is_loan_principal
            : existingTx.is_loan_principal,
        notes: finalNotes ?? null,
        created_at: existingTx.created_at,
        updated_at: new Date().toISOString(),
      };

      const { data: recreatedTx, error: recreateErr } = await supabase
        .from("transactions")
        .insert(replacementPayload)
        .select()
        .single();

      if (recreateErr || !recreatedTx) {
        // Red de seguridad: restaurar la transacción original si falla el INSERT de reemplazo
        const rollbackPayload: Database["public"]["Tables"]["transactions"]["Insert"] = {
          id: existingTx.id,
          user_id: existingTx.user_id,
          account_id: existingTx.account_id,
          destination_account_id: existingTx.destination_account_id,
          category_id: existingTx.category_id,
          description: existingTx.description,
          amount: existingTx.amount,
          transaction_type: existingTx.transaction_type,
          transaction_date: existingTx.transaction_date,
          installment_count: existingTx.installment_count,
          is_installment: existingTx.is_installment,
          is_paid: existingTx.is_paid,
          four_per_thousand_amount: existingTx.four_per_thousand_amount,
          is_four_per_thousand_applied: existingTx.is_four_per_thousand_applied,
          is_reimbursement: existingTx.is_reimbursement,
          is_loan_principal: existingTx.is_loan_principal,
          notes: existingTx.notes,
          created_at: existingTx.created_at,
          updated_at: existingTx.updated_at,
        };
        await supabase.from("transactions").insert(rollbackPayload);
        if (categoryIdsToRestore.length > 0) {
          await syncTransactionCategoriesPivot(supabase, user.id, existingTx.id, categoryIdsToRestore);
        }
        console.error("[updateTransaction] transfer recreate failed:", recreateErr?.message || "Unknown insert error");
        return {
          success: false,
          error: "No se pudo aplicar la nueva transferencia tras revertir la anterior. Se intentó restaurar el movimiento original.",
        };
      }

      if (categoryIdsToRestore.length > 0 && (!resolvedCategoryIds || resolvedCategoryIds.length === 0)) {
        resolvedCategoryIds = categoryIdsToRestore;
      }

      updatedTx = recreatedTx;
    } else if (hasRpc) {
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
        p_destination_account_id: targetDestinationAccountId,
      });

      if (rpcError || !rpcTx) {
        console.error("[updateTransaction] update_transaction_atomic failed:", rpcError?.message || "Unknown RPC error");
        return {
          success: false,
          error: "No se pudo actualizar la transacción en este momento. Verifica los datos e intenta nuevamente.",
        };
      }

      updatedTx = rpcTx;
    } else {
      // Fallback determinístico para entornos sin RPC (ej. pruebas unitarias con mocks de tablas)
      const updatePayload: Database["public"]["Tables"]["transactions"]["Update"] = {
        updated_at: new Date().toISOString(),
        account_id: targetAccountId,
        ...(targetType === "transfer" && targetDestinationAccountId
          ? { destination_account_id: targetDestinationAccountId }
          : existingTx.destination_account_id
            ? { destination_account_id: null }
            : {}),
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
        ...(validated.is_reimbursement !== undefined
          ? { is_reimbursement: validated.is_reimbursement }
          : {}),
        ...(validated.is_loan_principal !== undefined
          ? { is_loan_principal: validated.is_loan_principal }
          : {}),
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

      // 3) Si involucró transferencia anterior o nueva, revertir destino anterior y acreditar destino nuevo
      const oldDestId =
        existingTx.transaction_type === "transfer" ? existingTx.destination_account_id ?? null : null;
      const newDestId = targetType === "transfer" ? targetDestinationAccountId : null;
      const oldPrincipalStr =
        existingTx.is_four_per_thousand_applied && oldGmfNum > 0
          ? subtractMoney(oldAmountStr, roundMoney(oldGmfNum))
          : oldAmountStr;

      if (oldDestId && oldDestId !== newDestId) {
        const { data: oldDestAcc } = await supabase
          .from("accounts")
          .select("id, account_type, current_balance")
          .eq("id", oldDestId)
          .eq("user_id", user.id)
          .single();

        if (oldDestAcc) {
          const revertedDestBal =
            oldDestAcc.account_type === "credit_card"
              ? addMoney(roundMoney(oldDestAcc.current_balance), oldPrincipalStr)
              : subtractMoney(roundMoney(oldDestAcc.current_balance), oldPrincipalStr);
          await supabase
            .from("accounts")
            .update({
              current_balance: parseFloat(revertedDestBal),
              updated_at: new Date().toISOString(),
            })
            .eq("id", oldDestAcc.id)
            .eq("user_id", user.id);
        }
      }

      if (newDestId && targetDestAccount) {
        let destBalStr = roundMoney(targetDestAccount.current_balance);
        if (oldDestId === newDestId) {
          destBalStr =
            targetDestAccount.account_type === "credit_card"
              ? addMoney(destBalStr, oldPrincipalStr)
              : subtractMoney(destBalStr, oldPrincipalStr);
        }
        destBalStr =
          targetDestAccount.account_type === "credit_card"
            ? (() => {
                const reduced = subtractMoney(destBalStr, baseAmountStr);
                return parseFloat(reduced) < 0 ? "0.00" : reduced;
              })()
            : addMoney(destBalStr, baseAmountStr);

        await supabase
          .from("accounts")
          .update({
            current_balance: parseFloat(destBalStr),
            updated_at: new Date().toISOString(),
          })
          .eq("id", targetDestAccount.id)
          .eq("user_id", user.id);
      }
    }

    if (resolvedCategoryIds && resolvedCategoryIds.length > 0) {
      const pivotSync = await syncTransactionCategoriesPivot(
        supabase,
        user.id,
        updatedTx.id,
        resolvedCategoryIds
      );
      if (!pivotSync.success) {
        return { success: false, error: pivotSync.error };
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

    return {
      success: true,
      data: resolvedCategoryIds
        ? { ...updatedTx, category_ids: resolvedCategoryIds }
        : updatedTx,
    };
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

    // 2. Obtener la cuenta vinculada (y destino si es transferencia) para actualizar balances
    const { data: account } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance")
      .eq("id", transaction.account_id)
      .eq("user_id", user.id)
      .single();

    let destinationAccount: {
      id: string;
      account_type: string;
      current_balance: number;
    } | null = null;

    if (transaction.transaction_type === "transfer" && transaction.destination_account_id) {
      const { data: destAcc } = await supabase
        .from("accounts")
        .select("id, account_type, current_balance")
        .eq("id", transaction.destination_account_id)
        .eq("user_id", user.id)
        .single();
      destinationAccount = destAcc ?? null;
    }

    // 3. Eliminar la transacción
    const { error: deleteError } = await supabase
      .from("transactions")
      .delete()
      .eq("id", transactionId)
      .eq("user_id", user.id);

    if (deleteError) {
      return { success: false, error: `Failed to delete transaction: ${deleteError.message}` };
    }

    // 4. Recalcular y actualizar balance de la cuenta afectada (y destino si fue transferencia)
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
        // Eliminar un gasto o transferencia saliente restaura el dinero disponible (incluyendo 4x1000).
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

    if (transaction.transaction_type === "transfer" && destinationAccount) {
      const destBalStr = roundMoney(destinationAccount.current_balance);
      const gmfNum = transaction.four_per_thousand_amount
        ? Number(transaction.four_per_thousand_amount)
        : 0;
      const principalStr =
        transaction.is_four_per_thousand_applied && gmfNum > 0
          ? subtractMoney(roundMoney(transaction.amount), roundMoney(gmfNum))
          : roundMoney(transaction.amount);

      const revertedDestBalStr =
        destinationAccount.account_type === "credit_card"
          ? addMoney(destBalStr, principalStr)
          : subtractMoney(destBalStr, principalStr);

      await supabase
        .from("accounts")
        .update({
          current_balance: parseFloat(revertedDestBalStr),
          updated_at: new Date().toISOString(),
        })
        .eq("id", destinationAccount.id)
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


