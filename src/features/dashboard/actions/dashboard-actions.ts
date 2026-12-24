"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import type { ActionResult } from "@/types/actions";
import type { Json } from "@/types/database.types";
import {
  DashboardLayoutSchema,
  type DashboardLayoutConfig,
  DEFAULT_DASHBOARD_LAYOUT,
  reconcileDashboardLayout,
} from "@/lib/validations/finance";

/**
 * Obtiene la configuración de diseño del Dashboard para el usuario autenticado.
 * Si aún no existe registro de preferencias en la base de datos, inicializa
 * el registro con la configuración predeterminada.
 * Ante errores de lectura o datos corruptos, devuelve error sin pisar con default.
 */
export async function getDashboardLayout(): Promise<ActionResult<DashboardLayoutConfig>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const { data, error } = await supabase
      .from("user_preferences")
      .select("dashboard_layout")
      .eq("user_id", user.id)
      .maybeSingle();

    if (error) {
      console.error("[getDashboardLayout] Error de lectura:", error.message);
      return {
        success: false,
        error: "No se pudieron cargar las preferencias guardadas del dashboard.",
      };
    }

    if (!data || !data.dashboard_layout) {
      const { error: insertError } = await supabase
        .from("user_preferences")
        .upsert(
          {
            user_id: user.id,
            dashboard_layout: DEFAULT_DASHBOARD_LAYOUT as unknown as Json,
          },
          { onConflict: "user_id" }
        );

      if (insertError) {
        console.error("[getDashboardLayout] Error al sembrar preferencias:", insertError.message);
      }

      return { success: true, data: DEFAULT_DASHBOARD_LAYOUT };
    }

    const parsed = DashboardLayoutSchema.safeParse(data.dashboard_layout);
    if (!parsed.success) {
      console.error("[getDashboardLayout] Payload inválido en user_preferences:", parsed.error.flatten());
      return {
        success: false,
        error: "Las preferencias guardadas del dashboard tienen un formato inválido.",
      };
    }

    return { success: true, data: reconcileDashboardLayout(parsed.data) };
  } catch (err) {
    console.error("[getDashboardLayout] Excepción inesperada:", err);
    return {
      success: false,
      error: "Error inesperado al cargar las preferencias del dashboard.",
    };
  }
}

/**
 * Guarda o actualiza la configuración personalizada del layout del Dashboard para el usuario autenticado.
 * Valida la estructura mediante Zod y persiste el JSONB aislado por user_id.
 */
export async function saveDashboardLayout(
  layoutConfig: unknown
): Promise<ActionResult<DashboardLayoutConfig>> {
  try {
    const supabase = createClient();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return { success: false, error: "Unauthorized: User is not authenticated" };
    }

    const parseResult = DashboardLayoutSchema.safeParse(layoutConfig);
    if (!parseResult.success) {
      const validationErrors = parseResult.error.flatten().fieldErrors;
      return {
        success: false,
        error: "Configuración de layout de dashboard inválida.",
        validationErrors,
      };
    }

    const validatedLayout = reconcileDashboardLayout(parseResult.data);

    const { error: upsertError } = await supabase
      .from("user_preferences")
      .upsert(
        {
          user_id: user.id,
          dashboard_layout: validatedLayout as unknown as Json,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" }
      );

    if (upsertError) {
      console.error("[saveDashboardLayout] Error de upsert:", upsertError.message);
      return {
        success: false,
        error: "No se pudo sincronizar la personalización con la nube. Tus cambios siguen visibles en este dispositivo.",
      };
    }

    revalidatePath("/");
    return { success: true, data: validatedLayout };
  } catch (err) {
    console.error("[saveDashboardLayout] Excepción inesperada:", err);
    return {
      success: false,
      error: "Error inesperado al guardar la personalización del dashboard.",
    };
  }
}

/**
 * Restaura la disposición predeterminada de widgets para el usuario autenticado.
 */
export async function resetDashboardLayout(): Promise<ActionResult<DashboardLayoutConfig>> {
  return saveDashboardLayout(DEFAULT_DASHBOARD_LAYOUT);
}
