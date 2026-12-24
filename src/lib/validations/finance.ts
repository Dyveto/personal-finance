import { z } from "zod";
import Decimal from "decimal.js";
import { parseCivilDate } from "@/lib/finance/calendar";

/**
 * Validador para fechas civiles en formato ISO YYYY-MM-DD.
 */
export const CivilDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
  .refine(
    (dateStr) => {
      try {
        parseCivilDate(dateStr);
        return true;
      } catch {
        return false;
      }
    },
    { message: "Date is not a valid civil calendar date" }
  );

/**
 * Validador de día del mes (1 a 31). Acepta enteros o strings numéricos.
 */
export const DayOfMonthSchema = z
  .union([
    z.number().int("Day must be an integer"),
    z.string().regex(/^\d+$/, "Day must be an integer").transform((s) => parseInt(s, 10)),
  ])
  .refine((val) => val >= 1 && val <= 31, {
    message: "Day must be an integer between 1 and 31",
  });

/**
 * Validador de número de cuotas (>= 1). Acepta enteros o strings numéricos.
 */
export const InstallmentCountSchema = z
  .union([
    z.number().int("Installment count must be an integer"),
    z.string().regex(/^\d+$/, "Installment count must be an integer").transform((s) => parseInt(s, 10)),
  ])
  .refine((val) => val >= 1, {
    message: "Installment count must be at least 1",
  });

/**
 * Validador de montos monetarios positivos con máximo 2 decimales.
 * Soporta números y strings con formatos estándar o colombianos (ej: 30800, "30800", "30800.50", "30800,50", "$ 30800").
 */
export const PositiveMoneySchema = z
  .union([
    z.number(),
    z.string().trim(),
  ])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isFinite(val) || val <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Amount must be greater than zero",
        });
        return z.NEVER;
      }
      return new Decimal(val).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
    }

    let clean = val.replace(/[$ ]/g, "");
    if (clean.includes(",") && clean.includes(".")) {
      if (clean.lastIndexOf(",") > clean.lastIndexOf(".")) {
        clean = clean.replace(/\./g, "").replace(",", ".");
      } else {
        clean = clean.replace(/,/g, "");
      }
    } else if (clean.includes(",")) {
      clean = clean.replace(",", ".");
    }

    if (!/^\d+(\.\d{1,2})?$/.test(clean)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Amount must have at most 2 decimal places",
      });
      return z.NEVER;
    }

    const dec = new Decimal(clean);
    if (!dec.isFinite() || dec.lte(0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Amount must be greater than zero",
      });
      return z.NEVER;
    }

    return dec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  });

/**
 * Validador de balance inicial no negativo (>= 0).
 */
export const NonNegativeMoneySchema = z
  .union([
    z.number(),
    z.string().trim(),
  ])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isFinite(val) || val < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Initial balance cannot be negative",
        });
        return z.NEVER;
      }
      return new Decimal(val).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
    }

    let clean = val.replace(/[$ ]/g, "");
    if (clean.includes(",") && clean.includes(".")) {
      if (clean.lastIndexOf(",") > clean.lastIndexOf(".")) {
        clean = clean.replace(/\./g, "").replace(",", ".");
      } else {
        clean = clean.replace(/,/g, "");
      }
    } else if (clean.includes(",")) {
      clean = clean.replace(",", ".");
    }

    if (!/^\d+(\.\d{1,2})?$/.test(clean)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Initial balance must have at most 2 decimal places",
      });
      return z.NEVER;
    }

    const dec = new Decimal(clean);
    if (!dec.isFinite() || dec.lt(0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Initial balance cannot be negative",
      });
      return z.NEVER;
    }

    return dec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  })
  .default(0);

/**
 * Validador estricto para entradas de usuario en COP sin centavos (> 0, entero).
 */
export const IntegerCopMoneySchema = z
  .union([z.number(), z.string().trim()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isFinite(val) || !Number.isInteger(val) || val <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "El monto en COP debe ser un entero mayor a 0 (sin centavos)",
        });
        return z.NEVER;
      }
      return val;
    }

    const clean = val.replace(/[$ .]/g, "");
    if (!/^\d+$/.test(clean)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "El monto en COP no admite centavos ni decimales",
      });
      return z.NEVER;
    }

    const num = parseInt(clean, 10);
    if (!Number.isFinite(num) || num <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "El monto en COP debe ser mayor a 0",
      });
      return z.NEVER;
    }

    return num;
  });

/**
 * Validador estricto para saldos o cuotas en COP sin centavos (>= 0, entero).
 */
export const NonNegativeIntegerCopMoneySchema = z
  .union([z.number(), z.string().trim()])
  .transform((val, ctx) => {
    if (typeof val === "number") {
      if (!Number.isFinite(val) || !Number.isInteger(val) || val < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "El valor en COP debe ser un entero mayor o igual a 0 (sin centavos)",
        });
        return z.NEVER;
      }
      return val;
    }

    const clean = val.replace(/[$ .]/g, "");
    if (!/^\d+$/.test(clean)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "El valor en COP no admite centavos ni decimales",
      });
      return z.NEVER;
    }

    return parseInt(clean, 10);
  });

/**
 * Catálogo de modalidades de cobro de cuota de manejo en tarjetas de crédito.
 */
export const ManagementFeeTypeSchema = z.enum(
  ["fixed_monthly", "only_on_use", "exempt_if_used", "exempt"],
  {
    message: "Modalidad de cuota de manejo inválida",
  }
);

export type ManagementFeeType = z.infer<typeof ManagementFeeTypeSchema>;

export const CreditCardInterestModeSchema = z.enum(
  ["none", "fixed_rate", "variable_ea", "manual_per_statement"],
  {
    message: "Modalidad de interés inválida",
  }
);

export const DeclaredInterestRateSchema = z
  .number()
  .min(0, "La tasa de interés no puede ser negativa")
  .max(200, "La tasa de interés no puede superar el 200%")
  .nullable()
  .optional();

/**
 * Esquema para cuentas estándar (Efectivo y Bancos).
 */
export const StandardAccountSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Account name is required")
    .max(100, "Account name cannot exceed 100 characters"),
  account_type: z.enum(["cash", "bank"], {
    message: "Account type must be 'cash' or 'bank'",
  }),
  institution: z.string().trim().max(100).nullable().optional(),
  currency: z.string().trim().length(3).default("COP"),
  initial_balance: NonNegativeMoneySchema,
  color: z.string().trim().max(30).nullable().optional(),
  has_four_per_thousand: z.boolean().default(false),
  credit_limit: z.null().optional(),
  closing_day: z.null().optional(),
  payment_due_day: z.null().optional(),
  management_fee: z.null().optional(),
  management_fee_type: z.null().optional(),
  interest_mode: z.null().optional(),
  declared_interest_rate: z.null().optional(),
});

/**
 * Esquema para tarjetas de crédito.
 */
export const CreditCardAccountSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Card name is required")
    .max(100, "Card name cannot exceed 100 characters"),
  account_type: z.literal("credit_card"),
  institution: z.string().trim().max(100).nullable().optional(),
  currency: z.string().trim().length(3).default("COP"),
  initial_balance: NonNegativeMoneySchema,
  color: z.string().trim().max(30).nullable().optional(),
  credit_limit: PositiveMoneySchema,
  closing_day: DayOfMonthSchema,
  payment_due_day: DayOfMonthSchema,
  management_fee: NonNegativeMoneySchema.default(0),
  management_fee_type: ManagementFeeTypeSchema.default("exempt"),
  interest_mode: CreditCardInterestModeSchema.default("none"),
  declared_interest_rate: DeclaredInterestRateSchema,
});

/**
 * Esquema unificado para la creación de cuentas.
 */
export const CreateAccountSchema = z.discriminatedUnion("account_type", [
  StandardAccountSchema,
  CreditCardAccountSchema,
]);

export type CreateAccountInput = z.infer<typeof CreateAccountSchema>;

/**
 * Esquema para actualización de cuentas estándar (Efectivo y Bancos).
 */
export const UpdateStandardAccountSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Account name is required")
    .max(100, "Account name cannot exceed 100 characters"),
  account_type: z.enum(["cash", "bank"], {
    message: "Account type must be 'cash' or 'bank'",
  }),
  institution: z.string().trim().max(100).nullable().optional(),
  currency: z.string().trim().length(3).default("COP"),
  initial_balance: NonNegativeMoneySchema.optional(),
  current_balance: NonNegativeMoneySchema.optional(),
  balance: NonNegativeMoneySchema.optional(),
  color: z.string().trim().max(30).nullable().optional(),
  has_four_per_thousand: z.boolean().optional(),
  is_active: z.boolean().optional(),
  credit_limit: z.null().optional(),
  closing_day: z.null().optional(),
  payment_due_day: z.null().optional(),
  management_fee: z.null().optional(),
  management_fee_type: z.null().optional(),
  interest_mode: z.null().optional(),
  declared_interest_rate: z.null().optional(),
});

/**
 * Esquema para actualización de tarjetas de crédito.
 */
export const UpdateCreditCardAccountSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Card name is required")
    .max(100, "Card name cannot exceed 100 characters"),
  account_type: z.literal("credit_card"),
  institution: z.string().trim().max(100).nullable().optional(),
  currency: z.string().trim().length(3).default("COP"),
  initial_balance: NonNegativeMoneySchema.optional(),
  current_balance: NonNegativeMoneySchema.optional(),
  balance: NonNegativeMoneySchema.optional(),
  color: z.string().trim().max(30).nullable().optional(),
  has_four_per_thousand: z.boolean().optional(),
  is_active: z.boolean().optional(),
  credit_limit: PositiveMoneySchema.optional(),
  closing_day: DayOfMonthSchema.optional(),
  payment_due_day: DayOfMonthSchema.optional(),
  management_fee: NonNegativeMoneySchema.optional(),
  management_fee_type: ManagementFeeTypeSchema.optional(),
  interest_mode: CreditCardInterestModeSchema.optional(),
  declared_interest_rate: DeclaredInterestRateSchema,
});

/**
 * Esquema unificado para edición y actualización de cuentas y tarjetas.
 */
export const UpdateAccountSchema = z.discriminatedUnion("account_type", [
  UpdateStandardAccountSchema,
  UpdateCreditCardAccountSchema,
]);

export type UpdateAccountInput = z.infer<typeof UpdateAccountSchema>;

/**
 * Esquema de validación para creación de categorías personalizadas.
 */
export const CreateCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "El nombre de la categoría es obligatorio")
    .max(100, "El nombre no puede exceder 100 caracteres"),
  category_type: z.enum(["income", "expense"], {
    message: "El tipo de categoría debe ser 'income' o 'expense'",
  }),
  icon: z.string().trim().max(50).nullable().optional(),
  color: z.string().trim().max(50).nullable().optional(),
  is_active: z.boolean().default(true),
});

export type CreateCategoryInput = z.infer<typeof CreateCategorySchema>;

/**
 * Esquema de validación para actualización y edición de categorías.
 */
export const UpdateCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "El nombre de la categoría no puede estar vacío")
    .max(100, "El nombre no puede exceder 100 caracteres")
    .optional(),
  category_type: z
    .enum(["income", "expense"], {
      message: "El tipo de categoría debe ser 'income' o 'expense'",
    })
    .optional(),
  icon: z.string().trim().max(50).nullable().optional(),
  color: z.string().trim().max(50).nullable().optional(),
  is_active: z.boolean().optional(),
});

export type UpdateCategoryInput = z.infer<typeof UpdateCategorySchema>;

/**
 * Esquema para registro de Transacciones.
 * Permite seleccionar una categoría existente vía category_id o registrar una nueva al vuelo con new_category_name.
 */
export const CreateTransactionSchema = z
  .object({
    account_id: z.string().uuid("Invalid account UUID"),
    destination_account_id: z.string().uuid("Invalid destination account UUID").nullable().optional(),
    category_id: z.string().uuid("Invalid category UUID").nullable().optional(),
    categoryIds: z
      .array(z.string().uuid("Invalid category UUID"))
      .transform((ids) => Array.from(new Set(ids)))
      .optional(),
    new_category_name: z
      .string()
      .trim()
      .min(1, "El nombre de la categoría no puede estar vacío")
      .max(100, "El nombre de la categoría no puede exceder 100 caracteres")
      .nullable()
      .optional(),
    description: z
      .string()
      .trim()
      .min(1, "Description is required")
      .max(255, "Description cannot exceed 255 characters"),
    amount: PositiveMoneySchema,
    transaction_type: z.enum(["income", "expense", "transfer"], {
      message: "Transaction type must be 'income', 'expense', or 'transfer'",
    }),
    transaction_date: CivilDateSchema,
    is_installment: z.boolean().default(false),
    installment_count: InstallmentCountSchema.default(1),
    four_per_thousand_amount: PositiveMoneySchema.optional().nullable(),
    is_four_per_thousand_applied: z.boolean().optional().default(false),
    is_reimbursement: z.boolean().optional().default(false),
    is_loan_principal: z.boolean().optional().default(false),
    notes: z.string().trim().max(1000, "Notes cannot exceed 1000 characters").nullable().optional(),
  })
  .superRefine((data, ctx) => {
    // Reglas específicas para transferencias entre cuentas
    if (data.transaction_type === "transfer") {
      if (!data.destination_account_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["destination_account_id"],
          message: "Debes seleccionar una cuenta destino para la transferencia",
        });
      } else if (data.destination_account_id === data.account_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["destination_account_id"],
          message: "La cuenta destino debe ser distinta a la cuenta origen",
        });
      }
      if (data.installment_count > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["installment_count"],
          message: "Las transferencias no pueden tener cuotas",
        });
      }
    } else {
      // Debe proveerse categoryIds, category_id o new_category_name para ingresos/gastos
      const hasCategoryIds = Array.isArray(data.categoryIds) && data.categoryIds.length > 0;
      if (!hasCategoryIds && !data.category_id && !data.new_category_name) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["category_id"],
          message: "Debes seleccionar al menos una categoría o ingresar el nombre de una nueva",
        });
      }
    }

    // Si la transacción es de tipo ingreso, no puede tener cuotas
    if (data.transaction_type === "income" && data.installment_count > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["installment_count"],
        message: "Income transactions cannot have installments",
      });
    }

    // Regla de consistencia: is_installment debe ser coherente con installment_count > 1
    if (data.installment_count > 1 && !data.is_installment) {
      data.is_installment = true;
    }
  });

export type CreateTransactionInput = z.infer<typeof CreateTransactionSchema>;

/**
 * Esquema especializado para compras a cuotas en tarjeta de crédito.
 * Soporta asignación de category_id o creación al vuelo con new_category_name.
 */
export const CreateInstallmentPurchaseSchema = z
  .object({
    account_id: z.string().uuid("Invalid credit card account UUID"),
    category_id: z.string().uuid("Invalid category UUID").nullable().optional(),
    categoryIds: z
      .array(z.string().uuid("Invalid category UUID"))
      .transform((ids) => Array.from(new Set(ids)))
      .optional(),
    new_category_name: z
      .string()
      .trim()
      .min(1, "El nombre de la categoría no puede estar vacío")
      .max(100, "El nombre de la categoría no puede exceder 100 caracteres")
      .nullable()
      .optional(),
    description: z
      .string()
      .trim()
      .min(1, "Purchase description is required")
      .max(255, "Description cannot exceed 255 characters"),
    amount: PositiveMoneySchema,
    transaction_date: CivilDateSchema,
    installment_count: InstallmentCountSchema,
    paid_installments_count: z.number().int().min(0).default(0).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const hasCategoryIds = Array.isArray(data.categoryIds) && data.categoryIds.length > 0;
    if (!hasCategoryIds && !data.category_id && !data.new_category_name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["category_id"],
        message: "Debes seleccionar al menos una categoría o ingresar el nombre de una nueva",
      });
    }
    const paidCount = data.paid_installments_count ?? 0;
    if (paidCount > 0 && paidCount >= data.installment_count) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["paid_installments_count"],
        message: "Las cuotas previas pagadas deben ser menores al total de cuotas",
      });
    }
  });

export type CreateInstallmentPurchaseInput = z.infer<typeof CreateInstallmentPurchaseSchema>;

/**
 * Esquema de validación para parámetros de identificación UUID.
 */
export const UuidParamSchema = z.string().uuid("Formato de UUID inválido");

/**
 * Esquema para actualización y edición de transacciones existentes.
 */
export const UpdateTransactionSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(1, "Description is required")
      .max(255, "Description cannot exceed 255 characters")
      .optional(),
    amount: PositiveMoneySchema.optional(),
    transaction_type: z
      .enum(["income", "expense", "transfer"], {
        message: "Transaction type must be 'income', 'expense', or 'transfer'",
      })
      .optional(),
    transaction_date: CivilDateSchema.optional(),
    destination_account_id: z.string().uuid("Invalid destination account UUID").nullable().optional(),
    category_id: z.string().uuid("Invalid category UUID").nullable().optional(),
    categoryIds: z
      .array(z.string().uuid("Invalid category UUID"))
      .transform((ids) => Array.from(new Set(ids)))
      .optional(),
    new_category_name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .nullable()
      .optional(),
    account_id: z.string().uuid("Invalid account UUID").optional(),
    installment_count: InstallmentCountSchema.optional(),
    four_per_thousand_amount: PositiveMoneySchema.optional().nullable(),
    is_four_per_thousand_applied: z.boolean().optional(),
    is_reimbursement: z.boolean().optional(),
    is_loan_principal: z.boolean().optional(),
    notes: z.string().trim().max(1000, "Notes cannot exceed 1000 characters").nullable().optional(),
    is_paid: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.transaction_type === "income" && data.installment_count && data.installment_count > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["installment_count"],
        message: "Income transactions cannot have installments",
      });
    }
    if (data.transaction_type === "transfer") {
      if (data.installment_count && data.installment_count > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["installment_count"],
          message: "Las transferencias no pueden tener cuotas",
        });
      }
      if (
        data.destination_account_id &&
        data.account_id &&
        data.destination_account_id === data.account_id
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["destination_account_id"],
          message: "La cuenta destino debe ser distinta a la cuenta origen",
        });
      }
    }
  });

export type UpdateTransactionInput = z.infer<typeof UpdateTransactionSchema>;

/**
 * Modalidades de pago de extracto de tarjeta de crédito.
 */
export const StatementPaymentTypeSchema = z.enum(
  ["minimum", "statement_total", "full_debt", "custom_payment", "full", "custom"],
  {
    message:
      "La modalidad de pago debe ser 'minimum', 'statement_total', 'full_debt', 'custom_payment', 'full' o 'custom'",
  }
);

export type StatementPaymentType = z.infer<typeof StatementPaymentTypeSchema>;

/**
 * Esquema de validación para registrar el pago de un extracto de tarjeta de crédito.
 */
export const MarkExtractAsPaidSchema = z.object({
  statementMonth: z
    .string()
    .regex(/^\d{4}-\d{2}$/, "El mes del extracto debe tener el formato YYYY-MM (ej. 2026-04)"),
  creditCardAccountId: z.string().uuid("ID de tarjeta de crédito inválido"),
  paymentAccountId: z.string().uuid("ID de cuenta de pago inválido").optional().nullable(),
  paymentType: StatementPaymentTypeSchema.default("full").optional(),
  amount: PositiveMoneySchema.optional(),
  categoryId: z.string().uuid("ID de categoría inválido").optional().nullable(),
  paymentDate: CivilDateSchema.optional(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export type MarkExtractAsPaidInput = z.infer<typeof MarkExtractAsPaidSchema>;

/**
 * Esquema para reversión de pago de extracto.
 */
export const RevertStatementPaymentSchema = z.object({
  statementId: z.string().uuid("ID de extracto inválido"),
});

export type RevertStatementPaymentInput = z.infer<typeof RevertStatementPaymentSchema>;

/**
 * Identificadores y orden predeterminado de los widgets del Dashboard.
 */
export const DEFAULT_DASHBOARD_WIDGET_ORDER = [
  "kpi_summary",
  "period_metrics",
  "period_records",
  "pockets_summary",
  "financial_charts",
  "installment_projections",
  "active_accounts",
  "recent_transactions",
] as const;

export type DashboardWidgetId = (typeof DEFAULT_DASHBOARD_WIDGET_ORDER)[number];

/**
 * Esquema de validación para la configuración y persistencia del layout del Dashboard.
 */
export const DashboardLayoutSchema = z.object({
  widget_order: z
    .array(z.string().trim().min(1, "El ID del widget no puede estar vacío"))
    .min(1, "widget_order debe contener al menos un widget"),
  visible_widgets: z
    .array(z.string().trim().min(1, "El ID del widget no puede estar vacío"))
    .default([...DEFAULT_DASHBOARD_WIDGET_ORDER]),
  hidden_widgets: z
    .array(z.string().trim().min(1, "El ID del widget no puede estar vacío"))
    .default([]),
  collapsed_widgets: z
    .array(z.string().trim().min(1, "El ID del widget no puede estar vacío"))
    .default([]),
});

export type DashboardLayoutConfig = z.infer<typeof DashboardLayoutSchema>;

/**
 * Configuración predeterminada del layout del Dashboard.
 */
export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayoutConfig = {
  widget_order: [...DEFAULT_DASHBOARD_WIDGET_ORDER],
  visible_widgets: [...DEFAULT_DASHBOARD_WIDGET_ORDER],
  hidden_widgets: [],
  collapsed_widgets: [],
};

/**
 * Reconcilia un layout persistido contra el catálogo actual de widgets
 * respetando estrictamente `hidden_widgets` (regla anti-reaparición).
 */
export function reconcileDashboardLayout(
  saved: Partial<DashboardLayoutConfig> | null | undefined,
  catalogIds: readonly string[] = DEFAULT_DASHBOARD_WIDGET_ORDER
): DashboardLayoutConfig {
  if (!saved) {
    return {
      widget_order: [...catalogIds],
      visible_widgets: [...catalogIds],
      hidden_widgets: [],
      collapsed_widgets: [],
    };
  }

  const rawOrder = Array.isArray(saved.widget_order)
    ? Array.from(new Set(saved.widget_order.filter((id) => id.trim().length > 0)))
    : [];
  const savedOrderSet = new Set(rawOrder);
  const missingNewIds = catalogIds.filter((id) => !savedOrderSet.has(id));
  const mergedOrder = rawOrder.length > 0 ? [...rawOrder, ...missingNewIds] : [...catalogIds];

  const explicitHiddenSet = new Set(
    Array.isArray(saved.hidden_widgets)
      ? saved.hidden_widgets.filter((id) => id.trim().length > 0)
      : []
  );

  // Todo widget que estaba en saved.widget_order pero no en saved.visible_widgets
  // también se considera explícitamente oculto (compatibilidad con layouts previos).
  const savedVisibleArr = Array.isArray(saved.visible_widgets)
    ? saved.visible_widgets.filter((id) => id.trim().length > 0)
    : undefined;
  const savedVisibleSet = savedVisibleArr !== undefined ? new Set(savedVisibleArr) : null;

  for (const id of rawOrder) {
    if (savedVisibleSet && !savedVisibleSet.has(id)) {
      explicitHiddenSet.add(id);
    }
  }

  const finalVisible: string[] = [];
  const finalHidden: string[] = [];

  for (const id of mergedOrder) {
    if (explicitHiddenSet.has(id)) {
      finalHidden.push(id);
    } else if (savedVisibleSet === null || savedVisibleSet.has(id) || missingNewIds.includes(id)) {
      finalVisible.push(id);
    } else {
      finalHidden.push(id);
    }
  }

  const collapsed = Array.isArray(saved.collapsed_widgets)
    ? Array.from(new Set(saved.collapsed_widgets.filter((id) => id.trim().length > 0)))
    : [];

  return {
    widget_order: mergedOrder,
    visible_widgets: finalVisible,
    hidden_widgets: finalHidden,
    collapsed_widgets: collapsed,
  };
}

// Re-exportación de esquemas y tipos para parseo de SMS/notificaciones bancarias
export {
  UserAccountSchema,
  SmsParseResultSchema,
  type UserAccount,
  type SmsParseResult,
} from "@/lib/sms-transaction-parser";

/**
 * Esquemas de validación para Préstamos por cobrar (con % interés) y Bolsillos por cuenta.
 */
export const LoanInterestModeSchema = z.enum(["none", "simple", "fixed"], {
  message: "Modalidad de interés inválida (none, simple o fixed)",
});

export const CreateLoanSchema = z.object({
  account_id: z.string().uuid("Cuenta origen inválida"),
  borrower_name: z
    .string()
    .trim()
    .min(1, "El nombre del titular/deudor es obligatorio")
    .max(120, "El nombre no puede superar 120 caracteres"),
  principal_amount: PositiveMoneySchema,
  interest_rate: z.number().min(0, "La tasa no puede ser negativa").max(200, "Máximo 200%").default(0),
  interest_mode: LoanInterestModeSchema.default("none"),
  total_installments: z.number().int().min(1, "Mínimo 1 cuota").default(1),
  due_date: CivilDateSchema.nullable().optional(),
  disbursement_date: CivilDateSchema,
  notes: z.string().trim().max(1000).nullable().optional(),
});

export type CreateLoanInput = z.infer<typeof CreateLoanSchema>;

export const RecordLoanRepaymentSchema = z
  .object({
    loan_id: z.string().uuid("ID de préstamo inválido"),
    account_id: z.string().uuid("Cuenta destino inválida"),
    principal_paid: NonNegativeMoneySchema.default(0),
    interest_paid: NonNegativeMoneySchema.default(0),
    payment_date: CivilDateSchema,
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const total = Number(data.principal_paid) + Number(data.interest_paid);
    if (total <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["principal_paid"],
        message: "El abono total (capital + interés) debe ser mayor a 0 COP",
      });
    }
  });

export type RecordLoanRepaymentInput = z.infer<typeof RecordLoanRepaymentSchema>;

export const CreatePocketSchema = z.object({
  account_id: z.string().uuid("Cuenta inválida"),
  name: z
    .string()
    .trim()
    .min(1, "El nombre del bolsillo es obligatorio")
    .max(80, "El nombre no puede exceder 80 caracteres"),
  target_amount: PositiveMoneySchema.nullable().optional(),
  allocated_amount: NonNegativeMoneySchema.default(0),
});

export type CreatePocketInput = z.infer<typeof CreatePocketSchema>;

export const UpdatePocketSchema = z.object({
  pocket_id: z.string().uuid("ID de bolsillo inválido"),
  name: z
    .string()
    .trim()
    .min(1, "El nombre del bolsillo es obligatorio")
    .max(80, "El nombre no puede exceder 80 caracteres")
    .optional(),
  target_amount: PositiveMoneySchema.nullable().optional(),
  allocated_amount: NonNegativeMoneySchema.optional(),
  is_archived: z.boolean().optional(),
});

export type UpdatePocketInput = z.infer<typeof UpdatePocketSchema>;



