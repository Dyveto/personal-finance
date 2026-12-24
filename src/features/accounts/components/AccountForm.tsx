"use client";

import { useState, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Decimal from "decimal.js";
import { CopCurrencyInput } from "@/components/shared/CopCurrencyInput";
import {
  copDecimalStringToCanonical,
  normalizeCopInitialValue,
} from "@/lib/finance/cop-input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  createAccount,
  updateAccount,
  type AccountRow,
} from "@/features/accounts/actions/account-actions";
import type { ActionResult } from "@/types/actions";
import type { ManagementFeeType } from "@/lib/validations/account";
import type { CreditCardInterestMode } from "@/types/database.types";
import { AlertCircle, Loader2 } from "lucide-react";

const AccountFormValidationSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "El nombre de la cuenta es obligatorio")
      .max(100, "El nombre no puede exceder 100 caracteres"),
    account_type: z.enum(["cash", "bank", "credit_card"], {
      message: "Selecciona un tipo de cuenta válido",
    }),
    institution: z.string().trim().max(100).optional().or(z.literal("")),
    initial_balance: z
      .string()
      .trim()
      .min(1, "Ingresa un saldo inicial (ej. 0)")
      .regex(/^\d+(,\d{1,2})?$/, "Ingresa un monto válido en COP (hasta 2 decimales con coma, ej. 150000 o 150000,52)"),
    has_four_per_thousand: z.boolean(),
    credit_limit: z.string().optional().or(z.literal("")),
    closing_day: z.string().optional().or(z.literal("")),
    payment_due_day: z.string().optional().or(z.literal("")),
    management_fee: z.string().optional().or(z.literal("")),
    management_fee_type: z
      .enum(["fixed_monthly", "only_on_use", "exempt_if_used", "exempt"])
      .optional()
      .or(z.literal("")),
    interest_mode: z
      .enum(["none", "fixed_rate", "variable_ea", "manual_per_statement"])
      .optional()
      .or(z.literal("")),
    declared_interest_rate: z.string().optional().or(z.literal("")),
    color: z.string().optional().or(z.literal("")),
  })
  .superRefine((data, ctx) => {
    if (data.account_type === "credit_card") {
      // Validar cupo de crédito (permite hasta 2 decimales con coma)
      const creditCanonical = copDecimalStringToCanonical(data.credit_limit || "");
      const creditVal = creditCanonical ? new Decimal(creditCanonical) : new Decimal(0);
      if (
        !data.credit_limit ||
        !/^\d+(,\d{1,2})?$/.test(data.credit_limit) ||
        creditVal.lte(0)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["credit_limit"],
          message: "El cupo de crédito debe ser un monto válido en COP mayor a 0 (hasta 2 decimales con coma)",
        });
      }

      // Validar día de corte
      const closing = parseInt(data.closing_day || "", 10);
      if (isNaN(closing) || closing < 1 || closing > 31) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["closing_day"],
          message: "El día de corte debe ser un número entre 1 y 31",
        });
      }

      // Validar día de pago
      const due = parseInt(data.payment_due_day || "", 10);
      if (isNaN(due) || due < 1 || due > 31) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["payment_due_day"],
          message: "El día límite de pago debe ser un número entre 1 y 31",
        });
      }

      // Validar cuota de manejo si se ingresa (permite hasta 2 decimales con coma)
      if (data.management_fee) {
        const feeCanonical = copDecimalStringToCanonical(data.management_fee);
        const feeVal = feeCanonical ? new Decimal(feeCanonical) : new Decimal(-1);
        if (!/^\d+(,\d{1,2})?$/.test(data.management_fee) || feeVal.lt(0)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["management_fee"],
            message: "La cuota de manejo debe ser un monto válido en COP mayor o igual a 0 (hasta 2 decimales con coma)",
          });
        }
      }
    }
  });

type AccountFormValues = z.infer<typeof AccountFormValidationSchema>;

interface AccountFormProps {
  account?: AccountRow | null;
  onSuccess?: (account: AccountRow) => void;
  onCancel?: () => void;
}

export function AccountForm({ account, onSuccess, onCancel }: AccountFormProps) {
  const [serverError, setServerError] = useState<string | null>(null);
  const isEditing = !!account;

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<AccountFormValues>({
    resolver: zodResolver(AccountFormValidationSchema),
    defaultValues: {
      name: account?.name || "",
      account_type: account?.account_type || "bank",
      institution: account?.institution || "",
      initial_balance: account
        ? normalizeCopInitialValue(account.current_balance ?? "0", { allowDecimals: true }) || "0"
        : "0",
      credit_limit: account?.credit_limit
        ? normalizeCopInitialValue(account.credit_limit, { allowDecimals: true })
        : "",
      closing_day: account?.closing_day ? String(account.closing_day) : "15",
      payment_due_day: account?.payment_due_day ? String(account.payment_due_day) : "5",
      management_fee:
        account?.management_fee !== null && account?.management_fee !== undefined
          ? normalizeCopInitialValue(account.management_fee, { allowDecimals: true }) || "0"
          : "0",
      management_fee_type: account?.management_fee_type || "exempt",
      interest_mode: account?.interest_mode || "none",
      declared_interest_rate:
        account?.declared_interest_rate !== null && account?.declared_interest_rate !== undefined
          ? String(account.declared_interest_rate)
          : "",
      has_four_per_thousand: account?.has_four_per_thousand ?? false,
      color: account?.color || "",
    },
  });

  useEffect(() => {
    if (account) {
      reset({
        name: account.name,
        account_type: account.account_type,
        institution: account.institution || "",
        initial_balance:
          normalizeCopInitialValue(account.current_balance ?? "0", { allowDecimals: true }) || "0",
        credit_limit: account.credit_limit
          ? normalizeCopInitialValue(account.credit_limit, { allowDecimals: true })
          : "",
        closing_day: account.closing_day ? String(account.closing_day) : "15",
        payment_due_day: account.payment_due_day ? String(account.payment_due_day) : "5",
        management_fee:
          account.management_fee !== null && account.management_fee !== undefined
            ? normalizeCopInitialValue(account.management_fee, { allowDecimals: true }) || "0"
            : "0",
        management_fee_type: account.management_fee_type || "exempt",
        interest_mode: account.interest_mode || "none",
        declared_interest_rate:
          account.declared_interest_rate !== null && account.declared_interest_rate !== undefined
            ? String(account.declared_interest_rate)
            : "",
        has_four_per_thousand: account.has_four_per_thousand ?? false,
        color: account.color || "",
      });
    }
  }, [account, reset]);

  const selectedType = watch("account_type");

  const onSubmit = async (values: AccountFormValues) => {
    try {
      setServerError(null);

      const canonicalBalance = copDecimalStringToCanonical(values.initial_balance || "0") || "0.00";
      const numericBalance = new Decimal(canonicalBalance).toDecimalPlaces(2).toNumber();
      const canonicalCreditLimit = copDecimalStringToCanonical(values.credit_limit || "0") || "0.00";
      const numericCreditLimit = new Decimal(canonicalCreditLimit).toDecimalPlaces(2).toNumber();
      const canonicalManagementFee = copDecimalStringToCanonical(values.management_fee || "0") || "0.00";
      const numericManagementFee = new Decimal(canonicalManagementFee).toDecimalPlaces(2).toNumber();

      if (isEditing && account) {
        // Modo Edición: consume updateAccount
        const payload =
          values.account_type === "credit_card"
            ? {
                name: values.name,
                account_type: "credit_card" as const,
                institution: values.institution || null,
                currency: "COP",
                current_balance: numericBalance,
                credit_limit: numericCreditLimit,
                closing_day: parseInt(values.closing_day || "15", 10),
                payment_due_day: parseInt(values.payment_due_day || "5", 10),
                management_fee: numericManagementFee,
                management_fee_type: (values.management_fee_type as ManagementFeeType) || "exempt",
                interest_mode: (values.interest_mode as CreditCardInterestMode) || "none",
                declared_interest_rate:
                  values.interest_mode === "fixed_rate" || values.interest_mode === "variable_ea"
                    ? parseFloat(values.declared_interest_rate || "0") || 0
                    : null,
                color: values.color || null,
              }
            : {
                name: values.name,
                account_type: values.account_type,
                institution: values.institution || null,
                currency: "COP",
                current_balance: numericBalance,
                credit_limit: null,
                closing_day: null,
                payment_due_day: null,
                management_fee: null,
                management_fee_type: null,
                has_four_per_thousand: values.account_type === "bank" ? Boolean(values.has_four_per_thousand) : false,
                color: values.color || null,
              };

        let result: ActionResult<AccountRow> | undefined;
        try {
          result = await updateAccount(account.id, payload);
        } catch (callErr) {
          const msg = callErr instanceof Error && callErr.message
            ? callErr.message
            : "Error de comunicación con el servidor al actualizar la cuenta.";
          setServerError(msg);
          return;
        }

        if (!result || typeof result !== "object" || !("success" in result) || !result.success) {
          const errorMsg =
            result && typeof result === "object" && "error" in result && typeof result.error === "string"
              ? result.error
              : "No se recibió una confirmación válida del servidor al actualizar la cuenta.";
          setServerError(errorMsg);
          return;
        }

        if (onSuccess) {
          onSuccess(result.data);
        }
      } else {
        // Modo Creación: consume createAccount
        const payload =
          values.account_type === "credit_card"
            ? {
                name: values.name,
                account_type: "credit_card" as const,
                institution: values.institution || null,
                currency: "COP",
                initial_balance: numericBalance,
                credit_limit: numericCreditLimit,
                closing_day: parseInt(values.closing_day || "15", 10),
                payment_due_day: parseInt(values.payment_due_day || "5", 10),
                management_fee: numericManagementFee,
                management_fee_type: (values.management_fee_type as ManagementFeeType) || "exempt",
                interest_mode: (values.interest_mode as CreditCardInterestMode) || "none",
                declared_interest_rate:
                  values.interest_mode === "fixed_rate" || values.interest_mode === "variable_ea"
                    ? parseFloat(values.declared_interest_rate || "0") || 0
                    : null,
                color: values.color || null,
              }
            : {
                name: values.name,
                account_type: values.account_type,
                institution: values.institution || null,
                currency: "COP",
                initial_balance: numericBalance,
                credit_limit: null,
                closing_day: null,
                payment_due_day: null,
                management_fee: null,
                management_fee_type: null,
                has_four_per_thousand: values.account_type === "bank" ? Boolean(values.has_four_per_thousand) : false,
                color: values.color || null,
              };

        let result: ActionResult<AccountRow> | undefined;
        try {
          result = await createAccount(payload);
        } catch (callErr) {
          const msg = callErr instanceof Error && callErr.message
            ? callErr.message
            : "Error de comunicación con el servidor al registrar la cuenta.";
          setServerError(msg);
          return;
        }

        if (!result || typeof result !== "object" || !("success" in result) || !result.success) {
          const errorMsg =
            result && typeof result === "object" && "error" in result && typeof result.error === "string"
              ? result.error
              : "No se recibió respuesta válida del servidor al registrar la cuenta.";
          setServerError(errorMsg);
          return;
        }

        if (onSuccess) {
          onSuccess(result.data);
        }
      }
    } catch (err) {
      let msg = err instanceof Error ? err.message : "Error inesperado al guardar la cuenta";
      if (
        typeof msg === "string" &&
        (msg.includes("undefined is not an object") ||
          msg.includes("Cannot read properties of undefined") ||
          msg.includes("evaluating 's.success'") ||
          msg.includes("success"))
      ) {
        msg = "No se pudo completar la operación en el servidor. Por favor verifica tu conexión e intenta nuevamente.";
      }
      setServerError(msg);
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y px-5 py-4 space-y-4">
      {serverError && (
        <div className="p-3.5 rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{serverError}</span>
        </div>
      )}

      {/* Tipo de Cuenta */}
      <div className="space-y-1.5">
        <Label htmlFor="account_type">Tipo de Cuenta</Label>
        <Select
          value={selectedType}
          onValueChange={(val: "cash" | "bank" | "credit_card") =>
            setValue("account_type", val, { shouldValidate: true })
          }
        >
          <SelectTrigger id="account_type" className="w-full">
            <SelectValue placeholder="Selecciona el tipo" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="bank">Cuenta Bancaria (Ahorros / Corriente)</SelectItem>
            <SelectItem value="cash">Efectivo / Billetera</SelectItem>
            <SelectItem value="credit_card">Tarjeta de Crédito</SelectItem>
          </SelectContent>
        </Select>
        {errors.account_type && (
          <p className="text-xs text-rose-500">{errors.account_type.message}</p>
        )}
      </div>

      {/* Nombre de la Cuenta */}
      <div className="space-y-1.5">
        <Label htmlFor="name">Nombre de la Cuenta</Label>
        <Input
          id="name"
          placeholder="Ej. Bancolombia Principal, Billetera, Visa Oro"
          className="text-base md:text-xs"
          {...register("name")}
        />
        {errors.name && <p className="text-xs text-rose-500">{errors.name.message}</p>}
      </div>

      {/* Institución / Banco */}
      <div className="space-y-1.5">
        <Label htmlFor="institution">
          Entidad Financiera <span className="text-xs text-slate-400 font-normal">(Opcional)</span>
        </Label>
        <Input
          id="institution"
          placeholder="Ej. Bancolombia, Nu, Davivienda, Colpatria"
          className="text-base md:text-xs"
          {...register("institution")}
        />
        {errors.institution && (
          <p className="text-xs text-rose-500">{errors.institution.message}</p>
        )}
      </div>

      {/* Saldo / Deuda Inicial */}
      <div className="space-y-1.5">
        <Label htmlFor="initial_balance">
          {selectedType === "credit_card"
            ? isEditing
              ? "Deuda Actual (COP)"
              : "Deuda Actual Inicial (COP)"
            : isEditing
            ? "Saldo Disponible (COP)"
            : "Saldo Inicial (COP)"}
        </Label>
        <CopCurrencyInput
          id="initial_balance"
          name="initial_balance"
          value={watch("initial_balance") || ""}
          onValueChange={(val) => setValue("initial_balance", val || "0", { shouldValidate: true })}
          min={0}
          placeholder="0"
          allowDecimals
          disabled={isEditing && selectedType === "credit_card"}
        />
        {isEditing && selectedType === "credit_card" ? (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            El saldo adeudado de la tarjeta se calcula automáticamente a partir de compras y pagos de extractos.
          </p>
        ) : errors.initial_balance ? (
          <p className="text-xs text-rose-500">{errors.initial_balance.message}</p>
        ) : null}
      </div>

      {/* Opción 4x1000 para Cuentas Bancarias */}
      {selectedType === "bank" && (
        <div className="p-3.5 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-[#0B0F19]/50 space-y-2">
          <label htmlFor="has_four_per_thousand" className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              id="has_four_per_thousand"
              className="mt-0.5 w-4 h-4 rounded border-slate-300 dark:border-white/20 text-amber-600 focus:ring-amber-500 bg-white dark:bg-[#0B0F19]"
              {...register("has_four_per_thousand")}
            />
            <div className="space-y-0.5">
              <span className="text-xs font-heading font-bold text-slate-900 dark:text-[#F8FAFC] block">
                Cuenta gravada con 4x1000 (GMF)
              </span>
              <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
                Márcala si esta entidad descuenta el 4x1000 (0.4%) en transferencias y retiros (ej. Nu Ahorros).
                Déjala desmarcada si la cuenta está exenta (ej. Bancolombia o Nequi).
              </p>
            </div>
          </label>
        </div>
      )}

      {/* Campos condicionales para Tarjeta de Crédito */}
      {selectedType === "credit_card" && (
        <div className="pt-3 border-t border-slate-200 dark:border-white/[0.08] space-y-4">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold tracking-wider text-amber-700 dark:text-[#D4AF37] uppercase">
              Configuración de Tarjeta
            </span>
          </div>

          {/* Cupo de Crédito */}
          <div className="space-y-1.5">
            <Label htmlFor="credit_limit">Cupo Total de Crédito (COP)</Label>
            <CopCurrencyInput
              id="credit_limit"
              name="credit_limit"
              value={watch("credit_limit") || ""}
              onValueChange={(val) => setValue("credit_limit", val, { shouldValidate: true })}
              min={0}
              placeholder="5.000.000"
              allowDecimals
            />
            {errors.credit_limit && (
              <p className="text-xs text-[#F43F5E]">{errors.credit_limit.message}</p>
            )}
          </div>

          {/* Días de corte y pago */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="closing_day">Día de Corte</Label>
              <Input
                id="closing_day"
                type="number"
                min="1"
                max="31"
                placeholder="15"
                className="text-base md:text-xs"
                {...register("closing_day")}
              />
              {errors.closing_day && (
                <p className="text-xs text-[#F43F5E]">{errors.closing_day.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="payment_due_day">Día Límite de Pago</Label>
              <Input
                id="payment_due_day"
                type="number"
                min="1"
                max="31"
                placeholder="5"
                className="text-base md:text-xs"
                {...register("payment_due_day")}
              />
              {errors.payment_due_day && (
                <p className="text-xs text-[#F43F5E]">{errors.payment_due_day.message}</p>
              )}
            </div>
          </div>

          {/* Cuota de Manejo y Modalidad de Cobro */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="management_fee">Cuota de Manejo (COP)</Label>
              <CopCurrencyInput
                id="management_fee"
                name="management_fee"
                value={watch("management_fee") || ""}
                onValueChange={(val) => setValue("management_fee", val || "0", { shouldValidate: true })}
                min={0}
                placeholder="12.000"
                allowDecimals
              />
              {errors.management_fee && (
                <p className="text-xs text-[#F43F5E]">{errors.management_fee.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="management_fee_type">Forma de Cobro</Label>
              <select
                id="management_fee_type"
                {...register("management_fee_type")}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-white/[0.1] bg-white dark:bg-[#0B0F19] text-base md:text-xs font-medium text-slate-900 dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-amber-500 dark:focus:ring-[#D4AF37]"
              >
                <option value="exempt">Exenta / Sin cuota ($0)</option>
                <option value="fixed_monthly">Todos los meses (fija, se use o no)</option>
                <option value="only_on_use">Solo si se usa en el período (compras o saldo)</option>
                <option value="exempt_if_used">Exenta si se usa (sin cobro si hay consumo)</option>
              </select>
            </div>
          </div>

          {/* Micro-texto explicativo dinámico según la modalidad */}
          <div className="text-[11px] text-slate-500 dark:text-[#94A3B8] bg-slate-50 dark:bg-[#0B0F19]/60 p-2.5 rounded-xl border border-slate-200/60 dark:border-white/[0.06] leading-relaxed">
            {watch("management_fee_type") === "fixed_monthly" ? (
              <p>
                ℹ️ <strong>Cobro mensual fijo:</strong> Se liquidará mensualmente la cuota configurada (ej. Nu con $12.000 COP) se use o no la tarjeta.
              </p>
            ) : watch("management_fee_type") === "only_on_use" ? (
              <p>
                ℹ️ <strong>Solo si se usa:</strong> Únicamente se cobrará la cuota de manejo en aquellos ciclos donde se registren compras o saldo adeudado.
              </p>
            ) : watch("management_fee_type") === "exempt_if_used" ? (
              <p>
                ℹ️ <strong>Exenta si se usa:</strong> Si registras al menos un consumo en el mes, la cuota será de $0; si no se usa, aplicará la cuota establecida.
              </p>
            ) : (
              <p>
                ℹ️ <strong>Exenta permanente:</strong> Tarjeta 100% libre de cuota de manejo en cualquier circunstancia.
              </p>
            )}
          </div>

          {/* Perfil de Intereses Configurable por Tarjeta */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200/60 dark:border-white/[0.06]">
            <div className="space-y-1.5">
              <Label htmlFor="interest_mode">Perfil de Intereses</Label>
              <select
                id="interest_mode"
                {...register("interest_mode")}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-white/[0.1] bg-white dark:bg-[#0B0F19] text-base md:text-xs font-medium text-slate-900 dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-amber-500 dark:focus:ring-[#D4AF37]"
              >
                <option value="none">Sin interés / 0% (1 cuota o sin tasa)</option>
                <option value="fixed_rate">Tasa mensual declarada (% M.V.)</option>
                <option value="variable_ea">Tasa efectiva anual declarada (% E.A.)</option>
                <option value="manual_per_statement">Ajuste manual al corte (extracto real)</option>
              </select>
            </div>

            {(watch("interest_mode") === "fixed_rate" ||
              watch("interest_mode") === "variable_ea") && (
              <div className="space-y-1.5">
                <Label htmlFor="declared_interest_rate">
                  {watch("interest_mode") === "fixed_rate" ? "Tasa Mensual (% M.V.)" : "Tasa Anual (% E.A.)"}
                </Label>
                <Input
                  id="declared_interest_rate"
                  type="number"
                  step="0.01"
                  min="0"
                  max="200"
                  placeholder={watch("interest_mode") === "fixed_rate" ? "Ej. 2.15" : "Ej. 28.50"}
                  className="text-base md:text-xs"
                  {...register("declared_interest_rate")}
                />
              </div>
            )}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
            💡 Las tasas configuradas generan una <strong>estimación informativa</strong>; al pagar el corte prevalece el valor del extracto real.
          </p>
        </div>
      )}

      </div>

      {/* Footer fijo con botones de acción */}
      <div className="shrink-0 flex items-center justify-end gap-2.5 px-5 py-3.5 border-t border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E]">
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={isSubmitting}
            className="border-slate-300 dark:border-white/[0.08] bg-slate-50 dark:bg-[#0B0F19] text-slate-700 dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-xl"
          >
            Cancelar
          </Button>
        )}
        <Button
          type="submit"
          disabled={isSubmitting}
          className="bg-amber-600 hover:bg-amber-700 text-white shadow-[0_0_15px_rgba(217,119,6,0.3)] dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 dark:font-bold dark:shadow-[0_0_15px_rgba(212,175,55,0.3)] rounded-xl transition-all"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              {isEditing ? "Guardando cambios..." : "Creando cuenta..."}
            </>
          ) : (
            isEditing ? "Guardar Cambios" : "Crear Cuenta"
          )}
        </Button>
      </div>
    </form>
  );
}
