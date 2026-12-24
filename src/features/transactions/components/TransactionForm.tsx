"use client";

import { useState, useMemo, useEffect } from "react";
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
import type { AccountRow } from "@/features/accounts/actions/account-actions";
import type { CategoryRow } from "@/features/categories/actions/category-actions";
import {
  createTransaction,
  createInstallmentPurchase,
  updateTransaction,
  type TransactionRow,
} from "@/features/transactions/actions/transaction-actions";
import type { ActionResult } from "@/types/actions";
import { formatMoneyCOP, splitInstallments, roundMoney } from "@/lib/finance/money";
import { evaluateInstallmentDateCoherence } from "@/lib/finance/projections";
import { breakdownFourPerThousand } from "@/lib/finance/four-per-thousand";
import { AlertCircle, ArrowLeftRight, Check, CreditCard, Loader2, Sparkles, Star, Receipt, X } from "lucide-react";

const TransactionFormSchema = z
  .object({
    account_id: z.string().uuid("Selecciona una cuenta válida"),
    destination_account_id: z.string().optional(),
    category_id: z.string().optional(),
    categoryIds: z.array(z.string()).optional(),
    new_category_name: z.string().trim().max(100).optional(),
    description: z
      .string()
      .trim()
      .min(1, "La descripción es requerida")
      .max(255, "La descripción no puede exceder 255 caracteres"),
    amount: z
      .string()
      .trim()
      .min(1, "Ingresa un monto")
      .regex(/^\d+(,\d{1,2})?$/, "Ingresa un monto válido en COP (hasta 2 decimales con coma, ej. 50000 o 50000,90)"),
    transaction_type: z.enum(["income", "expense", "transfer"], {
      message: "Selecciona el tipo de transacción",
    }),
    transaction_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Formato de fecha inválido (YYYY-MM-DD)"),
    is_installment: z.boolean(),
    installment_count: z.string(),
    is_already_started: z.boolean().optional(),
    paid_installments_count: z.string().optional(),
    is_reimbursement: z.boolean().optional(),
    notes: z.string().trim().max(1000).optional().or(z.literal("")),
  })
  .superRefine((data, ctx) => {
    const canonicalAmt = copDecimalStringToCanonical(data.amount || "");
    const amt = canonicalAmt ? new Decimal(canonicalAmt) : new Decimal(0);
    if (amt.lte(0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["amount"],
        message: "El monto debe ser estrictamente mayor a 0",
      });
    }

    if (data.transaction_type === "transfer") {
      if (!data.destination_account_id || !/^[0-9a-f-]{36}$/i.test(data.destination_account_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["destination_account_id"],
          message: "Selecciona una cuenta destino válida",
        });
      } else if (data.destination_account_id === data.account_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["destination_account_id"],
          message: "La cuenta destino debe ser distinta a la cuenta origen",
        });
      }
    } else {
      // Debe existir al menos una categoría en categoryIds/category_id o new_category_name
      const hasSelected = (data.categoryIds && data.categoryIds.length > 0) || Boolean(data.category_id);
      if (!hasSelected && (!data.new_category_name || data.new_category_name.trim().length === 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["category_id"],
          message: "Selecciona al menos una categoría o ingresa una nueva",
        });
      }
    }

    if (data.is_installment) {
      const count = parseInt(data.installment_count || "1", 10);
      if (isNaN(count) || count < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["installment_count"],
          message: "El número de cuotas debe ser al menos 1",
        });
      }
    }
  });

type TransactionFormValues = z.infer<typeof TransactionFormSchema>;

export type TransactionCreatedResult =
  | TransactionRow
  | { transaction: TransactionRow; installments: string[] };

export interface TransactionPrefillData {
  account_id?: string;
  destination_account_id?: string;
  category_id?: string;
  categoryIds?: string[];
  new_category_name?: string;
  description?: string;
  amount?: string;
  transaction_type?: "income" | "expense" | "transfer";
  transaction_date?: string;
  is_installment?: boolean;
  installment_count?: string;
  notes?: string;
  autoFocusAccount?: boolean;
}

interface TransactionFormProps {
  accounts: AccountRow[];
  categories: CategoryRow[];
  initialData?: TransactionRow;
  prefillData?: TransactionPrefillData;
  onSuccess?: (result?: TransactionCreatedResult) => void;
  onCancel?: () => void;
}

export function TransactionForm({
  accounts,
  categories,
  initialData,
  prefillData,
  onSuccess,
  onCancel,
}: TransactionFormProps) {
  const [serverError, setServerError] = useState<string | null>(null);
  const [isCustomCategory, setIsCustomCategory] = useState(false);
  const isEditing = Boolean(initialData);

  // Fecha civil actual en Colombia (YYYY-MM-DD)
  const todayStr = useMemo(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }, []);

  const initialSelectedCategoryIds = useMemo(() => {
    if (initialData?.category_ids && initialData.category_ids.length > 0) {
      return Array.from(new Set(initialData.category_ids));
    }
    if (initialData?.category_id) {
      return [initialData.category_id];
    }
    if (prefillData?.categoryIds && prefillData.categoryIds.length > 0) {
      return Array.from(new Set(prefillData.categoryIds));
    }
    if (prefillData?.category_id) {
      return [prefillData.category_id];
    }
    return [];
  }, [initialData?.category_ids, initialData?.category_id, prefillData?.categoryIds, prefillData?.category_id]);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<TransactionFormValues>({
    resolver: zodResolver(TransactionFormSchema),
    defaultValues: {
      account_id:
        initialData?.account_id ??
        (prefillData?.account_id !== undefined ? prefillData.account_id : accounts[0]?.id || ""),
      destination_account_id:
        initialData?.destination_account_id || prefillData?.destination_account_id || "",
      category_id: initialSelectedCategoryIds[0] || "",
      categoryIds: initialSelectedCategoryIds,
      new_category_name: prefillData?.new_category_name || "",
      description: initialData?.description || prefillData?.description || "",
      amount: initialData?.amount
        ? normalizeCopInitialValue(initialData.amount, { allowDecimals: true })
        : prefillData?.amount
          ? normalizeCopInitialValue(prefillData.amount, { allowDecimals: true })
          : "",
      transaction_type:
        initialData?.transaction_type || prefillData?.transaction_type || "expense",
      transaction_date: initialData?.transaction_date || prefillData?.transaction_date || todayStr,
      is_installment: initialData?.is_installment ?? prefillData?.is_installment ?? false,
      installment_count: initialData?.installment_count ? initialData.installment_count.toString() : prefillData?.installment_count || "1",
      is_already_started: initialData?.is_already_started ?? false,
      paid_installments_count: initialData?.paid_installments_count ? initialData.paid_installments_count.toString() : "0",
      is_reimbursement: initialData?.is_reimbursement ?? false,
      notes: initialData?.notes || prefillData?.notes || "",
    },
  });

  // Sincronizar prefillData si cambia dinámicamente
  useEffect(() => {
    if (prefillData) {
      if (prefillData.account_id !== undefined) setValue("account_id", prefillData.account_id);
      if (prefillData.category_id !== undefined) setValue("category_id", prefillData.category_id);
      if (prefillData.description !== undefined) setValue("description", prefillData.description);
      if (prefillData.amount !== undefined)
        setValue("amount", normalizeCopInitialValue(prefillData.amount, { allowDecimals: true }));
      if (prefillData.transaction_type !== undefined) setValue("transaction_type", prefillData.transaction_type);
      if (prefillData.transaction_date !== undefined) setValue("transaction_date", prefillData.transaction_date);
      if (prefillData.notes !== undefined) setValue("notes", prefillData.notes);
    }
  }, [prefillData, setValue]);

  // Auto-focus en el selector de cuenta si autoFocusAccount es verdadero, o en categoría si la cuenta ya está vinculada
  useEffect(() => {
    if (prefillData?.autoFocusAccount) {
      const timer = setTimeout(() => {
        const trigger = document.getElementById("account_id");
        if (trigger) {
          trigger.focus();
        }
      }, 150);
      return () => clearTimeout(timer);
    } else if (prefillData && prefillData.autoFocusAccount === false) {
      const timer = setTimeout(() => {
        const trigger = document.getElementById("category_id");
        if (trigger) {
          trigger.focus();
        }
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [prefillData?.autoFocusAccount]);

  const selectedAccountId = watch("account_id");
  const selectedType = watch("transaction_type");
  const isInstallment = watch("is_installment");
  const isAlreadyStarted = watch("is_already_started");
  const currentPaidInstallments = watch("paid_installments_count");
  const currentAmount = watch("amount");
  const currentInstallments = watch("installment_count");
  const currentCategoryIds = watch("categoryIds") ?? [];

  const toggleCategorySelection = (catId: string) => {
    const exists = currentCategoryIds.includes(catId);
    const nextIds = exists
      ? currentCategoryIds.filter((id) => id !== catId)
      : [...currentCategoryIds, catId];
    setValue("categoryIds", nextIds, { shouldValidate: true });
    setValue("category_id", nextIds[0] || "", { shouldValidate: true });
  };

  const setPrimaryCategory = (catId: string) => {
    const nextIds = [catId, ...currentCategoryIds.filter((id) => id !== catId)];
    setValue("categoryIds", nextIds, { shouldValidate: true });
    setValue("category_id", catId, { shouldValidate: true });
  };

  // Identificar si la cuenta seleccionada es Tarjeta de Crédito
  const selectedAccount = useMemo(() => {
    return accounts.find((acc) => acc.id === selectedAccountId);
  }, [accounts, selectedAccountId]);

  const isCreditCard = selectedAccount?.account_type === "credit_card";

  // Filtrar categorías según el tipo de transacción seleccionado
  const filteredCategories = useMemo(() => {
    const targetCatType = selectedType === "transfer" ? "expense" : selectedType;
    return categories.filter((cat) => cat.category_type === targetCatType && cat.is_active !== false);
  }, [categories, selectedType]);

  // Cuentas destino disponibles (excluyendo la cuenta origen seleccionada)
  const destinationAccounts = useMemo(() => {
    return accounts.filter((acc) => acc.id !== selectedAccountId && acc.is_active !== false);
  }, [accounts, selectedAccountId]);

  const currentTransactionDate = watch("transaction_date");

  // Cálculo en vivo de cuotas, meses de extracto afectados y coherencia de fechas
  const installmentPreview = useMemo(() => {
    if (!isCreditCard || !isInstallment) return null;
    const canonicalAmt = copDecimalStringToCanonical(currentAmount || "");
    const amt = canonicalAmt ? new Decimal(canonicalAmt).toNumber() : 0;
    const count = parseInt(currentInstallments, 10);
    if (!Number.isFinite(amt) || amt <= 0 || isNaN(count) || count < 1) return null;

    try {
      const splits = splitInstallments(roundMoney(amt), count);
      const paidCount = isAlreadyStarted
        ? Math.max(0, Math.min(count - 1, parseInt(currentPaidInstallments || "0", 10) || 0))
        : 0;
      const remainingCount = count - paidCount;
      const remainingSum = splits
        .slice(paidCount)
        .reduce((acc, val) => acc + parseFloat(val), 0);
      const coherence =
        currentTransactionDate && /^\d{4}-\d{2}-\d{2}$/.test(currentTransactionDate)
          ? evaluateInstallmentDateCoherence({
              transactionDate: currentTransactionDate,
              closingDay: selectedAccount?.closing_day ?? 15,
              paymentDueDay: selectedAccount?.payment_due_day ?? 5,
              totalInstallments: count,
              paidInstallmentsCount: paidCount,
            })
          : null;
      return {
        count,
        paidCount,
        remainingCount,
        remainingBalance: roundMoney(remainingSum),
        first: splits[0],
        remaining: splits.length > 1 ? splits[1] : splits[0],
        total: roundMoney(amt),
        coherence,
      };
    } catch {
      return null;
    }
  }, [
    isCreditCard,
    isInstallment,
    currentAmount,
    currentInstallments,
    isAlreadyStarted,
    currentPaidInstallments,
    currentTransactionDate,
    selectedAccount?.closing_day,
    selectedAccount?.payment_due_day,
  ]);

  // Cálculo en vivo de 4x1000 para cuentas bancarias gravadas (gastos y transferencias)
  const fourPerThousandPreview = useMemo(() => {
    if (
      !selectedAccount?.has_four_per_thousand ||
      selectedAccount.account_type !== "bank" ||
      (selectedType !== "expense" && selectedType !== "transfer")
    ) {
      return null;
    }
    const canonicalAmt = copDecimalStringToCanonical(currentAmount || "");
    const amt = canonicalAmt ? new Decimal(canonicalAmt).toNumber() : 0;
    if (!Number.isFinite(amt) || amt <= 0) return null;

    try {
      return breakdownFourPerThousand(amt, true, selectedType);
    } catch {
      return null;
    }
  }, [selectedAccount?.has_four_per_thousand, selectedAccount?.account_type, selectedType, currentAmount]);

  // Si se selecciona tarjeta de crédito, forzar tipo de transacción a "gasto"
  const handleAccountChange = (accId: string) => {
    setValue("account_id", accId, { shouldValidate: true });
    if (watch("destination_account_id") === accId) {
      setValue("destination_account_id", "", { shouldValidate: true });
    }
    const acc = accounts.find((a) => a.id === accId);
    if (acc?.account_type === "credit_card" && selectedType !== "expense") {
      setValue("transaction_type", "expense", { shouldValidate: true });
      setValue("destination_account_id", "");
      setValue("category_id", "");
      setValue("categoryIds", []);
      setIsCustomCategory(false);
    }
  };

  const onSubmit = async (values: TransactionFormValues) => {
    try {
      setServerError(null);
      const count = parseInt(values.installment_count || "1", 10);
      const isInstallmentActive = isCreditCard && values.is_installment && count > 1;

      const newCategoryTrimmed = isCustomCategory && values.new_category_name?.trim()
        ? values.new_category_name.trim()
        : undefined;

      const selectedIds = Array.from(
        new Set((values.categoryIds ?? []).filter((id) => id.trim().length > 0))
      );
      const categoryIdVal = selectedIds[0] || (!isCustomCategory && values.category_id ? values.category_id : undefined);
      const categoryIdsVal = selectedIds.length > 0 ? selectedIds : undefined;

      let createdOrUpdated: TransactionCreatedResult | undefined;

      const canonicalAmount = copDecimalStringToCanonical(values.amount || "0") || "0.00";
      const numericAmount = new Decimal(canonicalAmount).toDecimalPlaces(2).toNumber();

      if (initialData) {
        // Edición de transacción existente
        const payload = {
          account_id: values.account_id,
          destination_account_id:
            values.transaction_type === "transfer" ? values.destination_account_id || null : null,
          category_id: categoryIdVal,
          categoryIds: categoryIdsVal,
          new_category_name: newCategoryTrimmed,
          description: values.description,
          amount: numericAmount,
          transaction_type: values.transaction_type,
          transaction_date: values.transaction_date,
          installment_count: isInstallmentActive ? count : 1,
          is_reimbursement:
            values.transaction_type !== "transfer" ? Boolean(values.is_reimbursement) : false,
          notes: values.notes || null,
        };

        let result: ActionResult<TransactionRow> | undefined;
        try {
          result = await updateTransaction(initialData.id, payload);
        } catch (callErr) {
          const msg = callErr instanceof Error && callErr.message
            ? callErr.message
            : "Error de comunicación con el servidor al actualizar la transacción.";
          setServerError(msg);
          return;
        }

        if (!result || typeof result !== "object" || !("success" in result) || !result.success) {
          const errorMsg =
            result && typeof result === "object" && "error" in result && typeof result.error === "string"
              ? result.error
              : "No se recibió una confirmación válida del servidor al actualizar la transacción.";
          setServerError(errorMsg);
          return;
        }
        createdOrUpdated = result.data;
      } else if (isInstallmentActive) {
        // Compra diferida en Tarjeta de Crédito
        const paidCount =
          values.is_already_started && values.paid_installments_count
            ? Math.max(0, parseInt(values.paid_installments_count, 10) || 0)
            : 0;
        const payload = {
          account_id: values.account_id,
          category_id: categoryIdVal,
          categoryIds: categoryIdsVal,
          new_category_name: newCategoryTrimmed,
          description: values.description,
          amount: numericAmount,
          transaction_date: values.transaction_date,
          installment_count: count,
          paid_installments_count: paidCount,
          notes: values.notes || null,
        };

        let result: ActionResult<{ transaction: TransactionRow; installments: string[] }> | undefined;
        try {
          result = await createInstallmentPurchase(payload);
        } catch (callErr) {
          const msg = callErr instanceof Error && callErr.message
            ? callErr.message
            : "Error de comunicación con el servidor al procesar la compra a cuotas.";
          setServerError(msg);
          return;
        }

        if (!result || typeof result !== "object" || !("success" in result) || !result.success) {
          const errorMsg =
            result && typeof result === "object" && "error" in result && typeof result.error === "string"
              ? result.error
              : "No se recibió una confirmación válida del servidor al crear la compra diferida.";
          setServerError(errorMsg);
          return;
        }
        createdOrUpdated = result.data;
      } else {
        // Transacción estándar o transferencia entre cuentas
        const payload = {
          account_id: values.account_id,
          ...(values.transaction_type === "transfer" && values.destination_account_id
            ? { destination_account_id: values.destination_account_id }
            : {}),
          category_id: categoryIdVal,
          categoryIds: categoryIdsVal,
          new_category_name: newCategoryTrimmed,
          description: values.description,
          amount: numericAmount,
          transaction_type: values.transaction_type,
          transaction_date: values.transaction_date,
          is_installment: false,
          installment_count: 1,
          is_reimbursement:
            values.transaction_type !== "transfer" ? Boolean(values.is_reimbursement) : false,
          notes: values.notes || null,
        };

        let result: ActionResult<TransactionRow> | undefined;
        try {
          result = await createTransaction(payload);
        } catch (callErr) {
          const msg = callErr instanceof Error && callErr.message
            ? callErr.message
            : "Error de comunicación con el servidor al registrar la transacción.";
          setServerError(msg);
          return;
        }

        if (!result || typeof result !== "object" || !("success" in result) || !result.success) {
          const errorMsg =
            result && typeof result === "object" && "error" in result && typeof result.error === "string"
              ? result.error
              : "No se recibió respuesta válida del servidor al registrar la transacción. Por favor verifica tu conexión e intenta de nuevo.";
          setServerError(errorMsg);
          return;
        }
        createdOrUpdated = result.data;
      }

      if (onSuccess) {
        onSuccess(createdOrUpdated);
      }
    } catch (err) {
      let msg = err instanceof Error ? err.message : "Error al procesar la transacción";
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
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {serverError && (
        <div className="p-3.5 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{serverError}</span>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* 1. PRIMER CAMPO: SELECTOR DE CUENTA DE ORIGEN / PAGO          */}
      {/* ------------------------------------------------------------- */}
      <div className="space-y-1.5">
        <Label htmlFor="account_id" className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
          Cuenta de Origen / Pago
        </Label>
        <Select value={selectedAccountId} onValueChange={handleAccountChange}>
          <SelectTrigger id="account_id" className="bg-slate-50 dark:bg-[#0B0F19] border-slate-200 dark:border-white/[0.1] text-base md:text-xs">
            <SelectValue placeholder="Selecciona una cuenta" />
          </SelectTrigger>
          <SelectContent className="bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.1] text-slate-900 dark:text-[#F8FAFC]">
            {accounts.map((acc) => (
              <SelectItem key={acc.id} value={acc.id} className="text-xs">
                {acc.name} (
                {acc.account_type === "credit_card"
                  ? "Tarjeta de Crédito"
                  : acc.account_type === "bank"
                  ? "Banco"
                  : "Efectivo"}
                )
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.account_id && (
          <p className="text-xs text-rose-500">{errors.account_id.message}</p>
        )}
      </div>

      {/* ------------------------------------------------------------- */}
      {/* 2. SEGUNDO CAMPO: SELECTOR DE TIPO DE MOVIMIENTO              */}
      {/* ------------------------------------------------------------- */}
      <div className="space-y-1.5">
        <Label className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
          Tipo de Movimiento
        </Label>
        <div className="grid grid-cols-3 gap-2">
          <Button
            type="button"
            variant={selectedType === "expense" ? "default" : "outline"}
            onClick={() => {
              setValue("transaction_type", "expense", { shouldValidate: true });
              setValue("destination_account_id", "");
              setValue("category_id", "");
              setValue("categoryIds", []);
              setIsCustomCategory(false);
            }}
            className={`w-full text-xs font-bold rounded-xl transition-all ${
              selectedType === "expense"
                ? "bg-[#F43F5E] hover:bg-rose-600 text-white shadow-[0_0_12px_rgba(244,63,94,0.3)]"
                : "border-slate-200 dark:border-white/[0.1] text-slate-600 dark:text-[#94A3B8]"
            }`}
          >
            Gasto / Compra
          </Button>

          <Button
            type="button"
            disabled={isCreditCard}
            variant={selectedType === "income" ? "default" : "outline"}
            onClick={() => {
              setValue("transaction_type", "income", { shouldValidate: true });
              setValue("destination_account_id", "");
              setValue("category_id", "");
              setValue("categoryIds", []);
              setValue("is_installment", false);
              setIsCustomCategory(false);
            }}
            className={`w-full text-xs font-bold rounded-xl transition-all ${
              selectedType === "income"
                ? "bg-[#10B981] hover:bg-emerald-600 text-white shadow-[0_0_12px_rgba(16,185,129,0.3)]"
                : "border-slate-200 dark:border-white/[0.1] text-slate-600 dark:text-[#94A3B8]"
            } ${isCreditCard ? "opacity-40 cursor-not-allowed" : ""}`}
          >
            Ingreso
          </Button>

          <Button
            type="button"
            disabled={isCreditCard}
            variant={selectedType === "transfer" ? "default" : "outline"}
            onClick={() => {
              setValue("transaction_type", "transfer", { shouldValidate: true });
              setValue("is_installment", false);
              setValue("category_id", "");
              setValue("categoryIds", []);
              setIsCustomCategory(false);
            }}
            className={`w-full text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-1 ${
              selectedType === "transfer"
                ? "bg-sky-600 hover:bg-sky-700 text-white shadow-[0_0_12px_rgba(2,132,199,0.3)]"
                : "border-slate-200 dark:border-white/[0.1] text-slate-600 dark:text-[#94A3B8]"
            } ${isCreditCard ? "opacity-40 cursor-not-allowed" : ""}`}
          >
            <ArrowLeftRight className="w-3.5 h-3.5 flex-shrink-0" />
            <span>Transferir</span>
          </Button>
        </div>
        {isCreditCard && (
          <p className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
            * Las tarjetas de crédito solo admiten compras o registros de gasto.
          </p>
        )}
      </div>

      {/* Cuenta Destino (exclusiva para transferencias) */}
      {selectedType === "transfer" && (
        <div className="space-y-1.5 p-3 rounded-xl bg-sky-500/[0.06] border border-sky-500/25">
          <Label
            htmlFor="destination_account_id"
            className="text-xs font-semibold text-sky-800 dark:text-sky-300 flex items-center gap-1.5"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            <span>Cuenta Destino</span>
          </Label>
          <Select
            value={watch("destination_account_id") || ""}
            onValueChange={(val) =>
              setValue("destination_account_id", val, { shouldValidate: true })
            }
          >
            <SelectTrigger
              id="destination_account_id"
              className="bg-white dark:bg-[#0B0F19] border-slate-200 dark:border-white/[0.1] text-base md:text-xs"
            >
              <SelectValue placeholder="Selecciona la cuenta que recibe el dinero..." />
            </SelectTrigger>
            <SelectContent className="bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.1] text-slate-900 dark:text-[#F8FAFC]">
              {destinationAccounts.map((acc) => (
                <SelectItem key={acc.id} value={acc.id} className="text-xs">
                  {acc.name} (
                  {acc.account_type === "credit_card"
                    ? "Tarjeta de Crédito"
                    : acc.account_type === "bank"
                      ? "Banco"
                      : "Efectivo"}
                  )
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errors.destination_account_id && (
            <p className="text-xs text-rose-500">{errors.destination_account_id.message}</p>
          )}
        </div>
      )}

      {/* Monto y Fecha */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
        <div className="space-y-1.5">
          <Label htmlFor="amount" className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
            Monto
          </Label>
          <CopCurrencyInput
            id="amount"
            name="amount"
            value={watch("amount") || ""}
            onValueChange={(val) => setValue("amount", val, { shouldValidate: true })}
            min={0}
            placeholder="100.000"
            allowDecimals
          />
          {errors.amount && <p className="text-xs text-rose-500">{errors.amount.message}</p>}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="transaction_date" className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
            Fecha
          </Label>
          <Input
            id="transaction_date"
            type="date"
            onClick={(e) => {
              const input = e.currentTarget as HTMLInputElement & { showPicker?: () => void };
              try {
                input.showPicker?.();
              } catch {
                // fallback nativo
              }
            }}
            className="h-10 rounded-xl bg-slate-50 dark:bg-[#0B0F19] border-slate-200 dark:border-white/[0.1] text-base md:text-xs [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-80"
            {...register("transaction_date")}
          />
          {errors.transaction_date && (
            <p className="text-xs text-rose-500">{errors.transaction_date.message}</p>
          )}
        </div>
      </div>

      {/* Previsualización 4x1000 para Cuentas Bancarias Gravadas */}
      {fourPerThousandPreview && (
        <div className="p-3.5 rounded-xl bg-amber-500/[0.08] border border-amber-500/25 space-y-2 text-xs">
          <div className="flex items-center justify-between text-amber-800 dark:text-[#D4AF37] font-semibold">
            <span className="flex items-center gap-1.5">
              <Receipt className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />
              <span>Desglose 4x1000 (GMF · 0.4%)</span>
            </span>
            <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-[#D4AF37] border border-amber-500/30">
              Cuenta Gravada
            </span>
          </div>
          <div className="space-y-1 text-[11px] text-slate-600 dark:text-[#CBD5E1]">
            <div className="flex justify-between">
              <span>Monto base del gasto:</span>
              <span className="font-semibold text-slate-900 dark:text-[#F8FAFC]">
                {formatMoneyCOP(fourPerThousandPreview.baseAmount)}
              </span>
            </div>
            <div className="flex justify-between text-amber-700 dark:text-[#D4AF37]">
              <span>Impuesto 4x1000 (+0.4%):</span>
              <span className="font-bold">
                +{formatMoneyCOP(fourPerThousandPreview.fourPerThousand)}
              </span>
            </div>
            <div className="flex justify-between border-t border-amber-500/20 pt-1.5 font-semibold text-slate-900 dark:text-[#F8FAFC]">
              <span>Total debitado del saldo:</span>
              <span className="text-amber-600 dark:text-[#D4AF37] font-extrabold text-xs">
                {formatMoneyCOP(fourPerThousandPreview.totalAmount)}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------------------------------------- */}
      {/* CATEGORÍA CON SOPORTE PERSONALIZADO AL VUELO                  */}
      {/* ------------------------------------------------------------- */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="category_id" className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
            Categorías {currentCategoryIds.length > 0 ? `(${currentCategoryIds.length})` : ""}
          </Label>
          <button
            type="button"
            onClick={() => {
              const nextState = !isCustomCategory;
              setIsCustomCategory(nextState);
              if (!nextState) {
                setValue("new_category_name", "");
              }
            }}
            className="text-[11px] text-amber-600 hover:text-amber-700 dark:text-[#D4AF37] dark:hover:text-[#F3E5AB] font-medium flex items-center gap-1 transition-colors"
          >
            {isCustomCategory ? "Ocultar nueva categoría" : "+ Nueva categoría"}
          </button>
        </div>

        {/* Chips removibles de categorías seleccionadas + control de categoría principal */}
        {currentCategoryIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-xl bg-slate-50 dark:bg-[#0B0F19]/60 border border-slate-200 dark:border-white/[0.08]">
            {currentCategoryIds.map((catId, idx) => {
              const cat = filteredCategories.find((c) => c.id === catId) ?? categories.find((c) => c.id === catId);
              if (!cat) return null;
              const isPrimary = idx === 0;
              return (
                <span
                  key={`selected-cat-${catId}`}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold transition-colors ${
                    isPrimary
                      ? "bg-amber-500/15 text-amber-800 dark:text-[#D4AF37] border border-amber-500/35"
                      : "bg-white dark:bg-[#131B2E] text-slate-700 dark:text-[#E2E8F0] border border-slate-200 dark:border-white/[0.1]"
                  }`}
                >
                  {currentCategoryIds.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setPrimaryCategory(catId)}
                      title={isPrimary ? "Categoría principal" : "Marcar como categoría principal"}
                      className={`p-0.5 rounded transition-colors ${
                        isPrimary
                          ? "text-amber-600 dark:text-[#D4AF37]"
                          : "text-slate-400 hover:text-amber-600 dark:hover:text-[#D4AF37]"
                      }`}
                    >
                      <Star className={`w-3 h-3 ${isPrimary ? "fill-current" : ""}`} />
                    </button>
                  )}
                  <span className="break-words">{cat.name}</span>
                  {isPrimary && currentCategoryIds.length > 1 && (
                    <span className="text-[9px] uppercase tracking-wider opacity-80">Principal</span>
                  )}
                  <button
                    type="button"
                    onClick={() => toggleCategorySelection(catId)}
                    className="ml-0.5 p-0.5 text-slate-400 hover:text-rose-500 transition-colors"
                    title={`Quitar ${cat.name}`}
                    aria-label={`Quitar ${cat.name}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Lista multi-selector de categorías con indicador visual de desplazamiento */}
        <div className="relative">
          <div
            id="category_id"
            tabIndex={0}
            className="max-h-36 overflow-y-auto overscroll-contain rounded-xl bg-slate-50 dark:bg-[#0B0F19] border border-slate-200 dark:border-white/[0.1] p-1.5 pb-3 grid grid-cols-1 sm:grid-cols-2 gap-1"
          >
            {filteredCategories.map((cat) => {
              const isSelected = currentCategoryIds.includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => toggleCategorySelection(cat.id)}
                  className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left text-xs font-medium transition-colors ${
                    isSelected
                      ? "bg-amber-500/15 text-amber-800 dark:text-[#D4AF37] border border-amber-500/30 font-semibold"
                      : "text-slate-700 dark:text-[#E2E8F0] hover:bg-slate-200/60 dark:hover:bg-white/[0.06] border border-transparent"
                  }`}
                >
                  <span className="truncate">{cat.name}</span>
                  <span
                    className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 border ${
                      isSelected
                        ? "bg-amber-500 border-amber-500 text-white dark:bg-[#D4AF37] dark:border-[#D4AF37] dark:text-[#0B0F19]"
                        : "border-slate-300 dark:border-white/20"
                    }`}
                  >
                    {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                  </span>
                </button>
              );
            })}
          </div>
          {filteredCategories.length > 4 && (
            <p className="text-[10px] text-slate-500 dark:text-[#94A3B8] mt-1 text-right">
              Desliza dentro de la lista para ver todas ({filteredCategories.length})
            </p>
          )}
        </div>

        {isCustomCategory && (
          <div className="space-y-1.5 p-3 rounded-xl bg-slate-100/60 dark:bg-[#0B0F19]/60 border border-slate-200 dark:border-white/[0.08]">
            <div className="relative">
              <Input
                placeholder="Nombre de la nueva categoría (ej. Mascotas, Streaming, Gym)"
                {...register("new_category_name")}
                className="bg-white dark:bg-[#131B2E] border-slate-200 dark:border-white/[0.1] text-base md:text-xs pr-16"
                autoFocus
              />
              <button
                type="button"
                onClick={() => {
                  setIsCustomCategory(false);
                  setValue("new_category_name", "");
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-500 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-white px-2 py-0.5 rounded bg-slate-200 dark:bg-white/[0.08]"
              >
                Cancelar
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] flex items-center gap-1">
              <Sparkles className="w-3 h-3 text-amber-600 dark:text-[#D4AF37]" />
              <span>Se guardará automáticamente y quedará disponible para futuros movimientos.</span>
            </p>
          </div>
        )}

        {errors.category_id && (
          <p className="text-xs text-rose-500">{errors.category_id.message}</p>
        )}
      </div>

      {/* Descripción */}
      <div className="space-y-1.5">
        <Label htmlFor="description" className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
          Descripción
        </Label>
        <Input
          id="description"
          placeholder="Ej. Compra supermercado, Cena restaurante, Gasolina"
          className="bg-slate-50 dark:bg-[#0B0F19] border-slate-200 dark:border-white/[0.1] text-xs"
          {...register("description")}
        />
        {errors.description && (
          <p className="text-xs text-rose-500">{errors.description.message}</p>
        )}
      </div>

      {/* Marca de Devolución / Gasto Reembolsable */}
      {selectedType !== "transfer" && (
        <label
          htmlFor="is_reimbursement"
          className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-[#0B0F19]/40 cursor-pointer"
        >
          <input
            id="is_reimbursement"
            type="checkbox"
            checked={Boolean(watch("is_reimbursement"))}
            onChange={(e) => setValue("is_reimbursement", e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-white/20 text-amber-600 focus:ring-amber-500"
          />
          <span className="text-xs text-slate-700 dark:text-[#E2E8F0]">
            <strong className="block font-semibold">
              Gasto o devolución reembolsable (ej. viáticos o compras de trabajo)
            </strong>
            <span className="text-[11px] text-slate-500 dark:text-[#94A3B8]">
              Úsalo cuando pagas algo por terceros o recibes esa devolución: actualiza el saldo de tu cuenta, pero no infla tus gastos ni ingresos reales del mes.
            </span>
          </span>
        </label>
      )}

      {/* Opciones de Cuotas en Tarjeta de Crédito */}
      {isCreditCard && (
        <div className="p-4 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50 dark:bg-[#0B0F19]/50 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />
              <Label htmlFor="is_installment" className="text-xs font-semibold text-slate-900 dark:text-[#F8FAFC] cursor-pointer">
                ¿Diferir compra a cuotas?
              </Label>
            </div>
            <input
              id="is_installment"
              type="checkbox"
              className="h-4 w-4 rounded border-slate-300 dark:border-white/[0.2] text-amber-600 dark:text-[#D4AF37] focus:ring-amber-500 accent-amber-600 dark:accent-[#D4AF37]"
              {...register("is_installment")}
            />
          </div>

          {isInstallment && (
            <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-white/[0.08]">
              <div className="space-y-1">
                <Label htmlFor="installment_count" className="text-xs text-slate-500 dark:text-[#94A3B8]">
                  Número de Cuotas Mensuales
                </Label>
                <Input
                  id="installment_count"
                  type="number"
                  min="1"
                  max="48"
                  placeholder="Ej. 6"
                  className="bg-white dark:bg-[#131B2E] border-slate-200 dark:border-white/[0.1] text-base md:text-xs w-32"
                  {...register("installment_count")}
                />
                {errors.installment_count && (
                  <p className="text-xs text-rose-500">{errors.installment_count.message}</p>
                )}
              </div>

              {/* Modo: Compra diferida ya iniciada / saldo inicial */}
              {!isEditing && (
                <div className="p-3 rounded-lg border border-slate-200 dark:border-white/[0.08] bg-white/70 dark:bg-[#0B0F19]/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <Label
                      htmlFor="is_already_started"
                      className="text-xs font-semibold text-slate-800 dark:text-[#F8FAFC] cursor-pointer"
                    >
                      Ya iniciada / saldo inicial (cuotas previas pagadas)
                    </Label>
                    <input
                      id="is_already_started"
                      type="checkbox"
                      className="h-4 w-4 rounded border-slate-300 dark:border-white/[0.2] text-amber-600 dark:text-[#D4AF37] accent-amber-600 dark:accent-[#D4AF37]"
                      {...register("is_already_started")}
                    />
                  </div>

                  {isAlreadyStarted && (
                    <div className="space-y-1.5">
                      <Label
                        htmlFor="paid_installments_count"
                        className="text-[11px] text-slate-600 dark:text-[#94A3B8]"
                      >
                        ¿Cuántas cuotas ya pagaste antes de registrarla?
                      </Label>
                      <Input
                        id="paid_installments_count"
                        type="number"
                        min="0"
                        max={Math.max(0, (parseInt(currentInstallments || "1", 10) || 1) - 1)}
                        placeholder="Ej. 3"
                        className="bg-white dark:bg-[#131B2E] border-slate-200 dark:border-white/[0.1] text-base md:text-xs w-32"
                        {...register("paid_installments_count")}
                      />
                      <p className="text-[10px] text-slate-500 dark:text-[#94A3B8]">
                        Solo se cargará a la tarjeta el saldo pendiente de las cuotas restantes sin afectar saldos pasados.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Previsualización del Desglose de Cuotas */}
              {installmentPreview && installmentPreview.count > 1 && (
                <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-amber-700 dark:text-[#D4AF37]">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Proyección de Cuotas:</span>
                  </div>
                  <div className="text-slate-600 dark:text-[#94A3B8] text-[11px] space-y-0.5">
                    <p>
                      • Cuota 1: <strong className="text-slate-900 dark:text-white">{formatMoneyCOP(installmentPreview.first)}</strong>
                      {installmentPreview.first !== installmentPreview.remaining && (
                        <span className="italic ml-1">(ajuste exacto de centavos)</span>
                      )}
                    </p>
                    {installmentPreview.count > 1 && (
                      <p>
                        • Cuotas 2 a {installmentPreview.count}:{" "}
                        <strong className="text-slate-900 dark:text-white">{formatMoneyCOP(installmentPreview.remaining)}</strong> / mes
                      </p>
                    )}
                    {installmentPreview.paidCount > 0 ? (
                      <p className="pt-1 text-[11px] font-semibold text-amber-800 dark:text-[#D4AF37]">
                        Cuotas restantes: {installmentPreview.remainingCount} de {installmentPreview.count} · Saldo pendiente:{" "}
                        {formatMoneyCOP(installmentPreview.remainingBalance)} COP
                      </p>
                    ) : (
                      <p className="pt-1 text-[10px] text-slate-500">
                        Total exacto acumulado: {formatMoneyCOP(installmentPreview.total)} COP
                      </p>
                    )}
                    {installmentPreview.coherence?.pendingStatementMonths &&
                      installmentPreview.coherence.pendingStatementMonths.length > 0 && (
                        <p className="pt-1 text-[10px] text-slate-600 dark:text-[#94A3B8]">
                          Extractos afectados:{" "}
                          <strong className="text-slate-900 dark:text-[#F8FAFC]">
                            {installmentPreview.coherence.firstPendingStatementMonth}
                            {installmentPreview.coherence.lastPendingStatementMonth &&
                            installmentPreview.coherence.lastPendingStatementMonth !==
                              installmentPreview.coherence.firstPendingStatementMonth
                              ? ` → ${installmentPreview.coherence.lastPendingStatementMonth}`
                              : ""}
                          </strong>{" "}
                          ({installmentPreview.coherence.pendingStatementMonths.length}{" "}
                          {installmentPreview.coherence.pendingStatementMonths.length === 1
                            ? "mes"
                            : "meses"}
                          )
                        </p>
                      )}
                  </div>
                  {installmentPreview.coherence && !installmentPreview.coherence.isCoherent && (
                    <div className="mt-2 p-2.5 rounded-md bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-700 dark:text-rose-300 flex items-start gap-2">
                      <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                      <span>{installmentPreview.coherence.warning}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Notas adicionales */}
      <div className="space-y-1.5">
        <Label htmlFor="notes" className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
          Notas u Observaciones (Opcional)
        </Label>
        <Input
          id="notes"
          placeholder="Detalles adicionales, número de factura o comercio..."
          className="bg-slate-50 dark:bg-[#0B0F19] border-slate-200 dark:border-white/[0.1] text-xs"
          {...register("notes")}
        />
        {errors.notes && <p className="text-xs text-rose-500">{errors.notes.message}</p>}
      </div>

      {/* Acciones del formulario */}
      <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-white/[0.08]">
        {onCancel && (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={isSubmitting}
            className="text-xs border-slate-300 dark:border-white/[0.1] bg-white dark:bg-[#131B2E] text-slate-700 dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-xl font-medium"
          >
            Cancelar
          </Button>
        )}

        <Button
          type="submit"
          disabled={isSubmitting}
          className="text-xs bg-amber-600 hover:bg-amber-700 text-white shadow-[0_0_15px_rgba(217,119,6,0.3)] dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 dark:font-bold dark:shadow-[0_0_15px_rgba(212,175,55,0.3)] rounded-xl flex items-center gap-1.5 transition-all"
        >
          {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{isEditing ? "Guardar Cambios" : "Registrar Transacción"}</span>
        </Button>
      </div>
    </form>
  );
}
