"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  CreatePocketSchema,
  UpdatePocketSchema,
  UuidParamSchema,
  type CreatePocketInput,
  type UpdatePocketInput,
} from "@/lib/validations/finance";
import { addMoney, subtractMoney, roundMoney, compareMoney } from "@/lib/finance/money";
import type { AccountPocketRow } from "@/types/database.types";
import type { ActionResult } from "@/types/actions";

export interface AccountPocketsSummary {
  accountId: string;
  totalAllocated: string;
  pockets: AccountPocketRow[];
}

export async function listAccountPockets(
  accountId?: string
): Promise<ActionResult<AccountPocketRow[]>> {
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
      .from("account_pockets")
      .select("*")
      .eq("user_id", user.id)
      .eq("is_archived", false)
      .order("created_at", { ascending: true });

    if (accountId) {
      query = query.eq("account_id", accountId);
    }

    const { data, error } = await query;
    if (error) {
      return { success: false, error: `Error consultando bolsillos: ${error.message}` };
    }

    return { success: true, data: data || [] };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al listar bolsillos",
    };
  }
}

export async function createAccountPocket(
  rawInput: unknown
): Promise<ActionResult<AccountPocketRow>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const parsed = CreatePocketSchema.safeParse(rawInput);
    if (!parsed.success) {
      return {
        success: false,
        error: "Validación fallida en datos del bolsillo.",
        validationErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const validated: CreatePocketInput = parsed.data;

    // 1. Verificar ownership de la cuenta
    const { data: account, error: accErr } = await supabase
      .from("accounts")
      .select("id, account_type, current_balance, is_active")
      .eq("id", validated.account_id)
      .eq("user_id", user.id)
      .single();

    if (accErr || !account) {
      return { success: false, error: "Cuenta no encontrada o acceso denegado" };
    }
    if (!account.is_active) {
      return { success: false, error: "La cuenta está inactiva" };
    }
    if (account.account_type === "credit_card") {
      return { success: false, error: "Las tarjetas de crédito no admiten bolsillos de ahorro" };
    }

    // 2. Validar que la suma de bolsillos activos + nuevo monto no supere el saldo real de la cuenta
    const { data: existingPockets, error: pocketsErr } = await supabase
      .from("account_pockets")
      .select("id, allocated_amount")
      .eq("account_id", account.id)
      .eq("user_id", user.id)
      .eq("is_archived", false);

    if (pocketsErr) {
      return { success: false, error: `Error validando bolsillos existentes: ${pocketsErr.message}` };
    }

    let currentAllocated = "0.00";
    for (const p of existingPockets || []) {
      currentAllocated = addMoney(currentAllocated, roundMoney(p.allocated_amount));
    }

    const newAllocStr = roundMoney(validated.allocated_amount);
    const projectedTotal = addMoney(currentAllocated, newAllocStr);
    const accountBalanceStr = roundMoney(account.current_balance);

    if (compareMoney(projectedTotal, accountBalanceStr) > 0) {
      const available = subtractMoney(accountBalanceStr, currentAllocated);
      return {
        success: false,
        error: `El monto asignado ($${newAllocStr} COP) supera el saldo libre disponible en la cuenta ($${available} COP).`,
      };
    }

    const { data: pocket, error: insertErr } = await supabase
      .from("account_pockets")
      .insert({
        user_id: user.id,
        account_id: account.id,
        name: validated.name,
        target_amount: validated.target_amount ?? null,
        allocated_amount: parseFloat(newAllocStr),
        is_archived: false,
      })
      .select()
      .single();

    if (insertErr || !pocket) {
      return { success: false, error: `Error creando bolsillo: ${insertErr?.message || "Desconocido"}` };
    }

    try {
      revalidatePath("/accounts");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {
      // ignore in unit tests
    }

    return { success: true, data: pocket };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al crear bolsillo",
    };
  }
}

export async function updateAccountPocket(
  rawInput: unknown
): Promise<ActionResult<AccountPocketRow>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const parsed = UpdatePocketSchema.safeParse(rawInput);
    if (!parsed.success) {
      return {
        success: false,
        error: "Validación fallida al actualizar el bolsillo.",
        validationErrors: parsed.error.flatten().fieldErrors,
      };
    }

    const validated: UpdatePocketInput = parsed.data;

    const { data: existingPocket, error: fetchErr } = await supabase
      .from("account_pockets")
      .select("*")
      .eq("id", validated.pocket_id)
      .eq("user_id", user.id)
      .single();

    if (fetchErr || !existingPocket) {
      return { success: false, error: "Bolsillo no encontrado o acceso denegado" };
    }

    const targetIsArchived = validated.is_archived ?? existingPocket.is_archived;
    const targetAllocStr = roundMoney(
      validated.allocated_amount !== undefined
        ? validated.allocated_amount
        : existingPocket.allocated_amount
    );

    if (!targetIsArchived && compareMoney(targetAllocStr, "0.00") > 0) {
      const { data: account, error: accErr } = await supabase
        .from("accounts")
        .select("id, current_balance")
        .eq("id", existingPocket.account_id)
        .eq("user_id", user.id)
        .single();

      if (accErr || !account) {
        return { success: false, error: "Cuenta asociada no encontrada" };
      }

      const { data: otherPockets } = await supabase
        .from("account_pockets")
        .select("id, allocated_amount")
        .eq("account_id", existingPocket.account_id)
        .eq("user_id", user.id)
        .eq("is_archived", false)
        .neq("id", existingPocket.id);

      let otherSum = "0.00";
      for (const p of otherPockets || []) {
        otherSum = addMoney(otherSum, roundMoney(p.allocated_amount));
      }

      const totalAfter = addMoney(otherSum, targetAllocStr);
      const accountBalStr = roundMoney(account.current_balance);
      if (compareMoney(totalAfter, accountBalStr) > 0) {
        const available = subtractMoney(accountBalStr, otherSum);
        return {
          success: false,
          error: `Asignación inválida: supera el saldo libre disponible en la cuenta ($${available} COP).`,
        };
      }
    }

    const { data: updated, error: updateErr } = await supabase
      .from("account_pockets")
      .update({
        ...(validated.name !== undefined ? { name: validated.name } : {}),
        ...(validated.target_amount !== undefined ? { target_amount: validated.target_amount } : {}),
        ...(validated.allocated_amount !== undefined ? { allocated_amount: parseFloat(targetAllocStr) } : {}),
        ...(validated.is_archived !== undefined ? { is_archived: validated.is_archived } : {}),
      })
      .eq("id", existingPocket.id)
      .eq("user_id", user.id)
      .select()
      .single();

    if (updateErr || !updated) {
      return { success: false, error: `Error actualizando bolsillo: ${updateErr?.message || "Desconocido"}` };
    }

    try {
      revalidatePath("/accounts");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {
      // ignore in unit tests
    }

    return { success: true, data: updated };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al actualizar bolsillo",
    };
  }
}

export async function deleteAccountPocket(
  pocketId: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const supabase = createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const uuidCheck = UuidParamSchema.safeParse(pocketId);
    if (!uuidCheck.success) {
      return { success: false, error: "ID de bolsillo inválido" };
    }

    const { error: deleteErr } = await supabase
      .from("account_pockets")
      .delete()
      .eq("id", pocketId)
      .eq("user_id", user.id);

    if (deleteErr) {
      return { success: false, error: `Error eliminando bolsillo: ${deleteErr.message}` };
    }

    try {
      revalidatePath("/accounts");
      revalidatePath("/dashboard");
      revalidatePath("/");
    } catch {
      // ignore in unit tests
    }

    return { success: true, data: { id: pocketId } };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Error inesperado al eliminar bolsillo",
    };
  }
}
