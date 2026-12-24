"use client";

import { useState, useMemo, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  PlusCircle,
  Search,
  CreditCard,
  Clock,
  Wallet,
  Pencil,
  Trash2,
  Eye,
  AlertCircle,
  CheckCircle2,
  Filter,
  Layers,
  PieChart,
  Tag,
  RotateCcw,
  Calendar,
  ChevronDown,
  ChevronUp,
  Utensils,
  Car,
  Home,
  Heart,
  Film,
  ShoppingBag,
  BookOpen,
  MoreHorizontal,
  Laptop,
  TrendingUp,
  Plus,
  MessageSquareText,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ConfirmDeleteDialog } from "@/components/shared/ConfirmDeleteDialog";
import {
  TransactionForm,
  type TransactionCreatedResult,
} from "@/features/transactions/components/TransactionForm";
import { TransactionDetailsDialog } from "@/features/transactions/components/TransactionDetailsDialog";
import { SmsTransactionModal } from "@/features/transactions/components/SmsTransactionModal";
import { CategoryMultiSelect } from "@/features/transactions/components/CategoryMultiSelect";
import { AccountMultiSelect } from "@/features/transactions/components/AccountMultiSelect";
import {
  deleteTransaction,
  type TransactionRow,
} from "@/features/transactions/actions/transaction-actions";
import type { AccountRow } from "@/features/accounts/actions/account-actions";
import type { CategoryRow } from "@/features/categories/actions/category-actions";
import { formatMoneyCOP, addMoney, subtractMoney, roundMoney } from "@/lib/finance/money";
import {
  getCategoryTotalsCollapsedPreference,
  setCategoryTotalsCollapsedPreference,
} from "@/lib/transactions-preferences";
import {
  matchesSearchKeywords,
  addSearchTag,
  removeSearchTag,
} from "@/lib/transactions-search";

interface TransactionsClientViewProps {
  initialTransactions?: TransactionRow[];
  accounts?: AccountRow[];
  categories?: CategoryRow[];
}

type DatePreset = "all" | "this_month" | "last_30_days" | "this_year" | "custom";

function formatCivilDateISO(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Mapeo de icono de categoría con base en el nombre de icono registrado o tipo
 */
function renderCategoryIcon(iconName: string | null, type: "income" | "expense") {
  switch (iconName) {
    case "wallet":
      return <Wallet className="w-4 h-4" />;
    case "laptop":
      return <Laptop className="w-4 h-4" />;
    case "trending-up":
      return <TrendingUp className="w-4 h-4" />;
    case "plus-circle":
      return <PlusCircle className="w-4 h-4" />;
    case "utensils":
      return <Utensils className="w-4 h-4" />;
    case "car":
      return <Car className="w-4 h-4" />;
    case "home":
      return <Home className="w-4 h-4" />;
    case "heart":
      return <Heart className="w-4 h-4" />;
    case "film":
      return <Film className="w-4 h-4" />;
    case "shopping-bag":
      return <ShoppingBag className="w-4 h-4" />;
    case "book":
      return <BookOpen className="w-4 h-4" />;
    case "more-horizontal":
      return <MoreHorizontal className="w-4 h-4" />;
    default:
      return type === "income" ? (
        <ArrowDownRight className="w-4 h-4" />
      ) : (
        <Tag className="w-4 h-4" />
      );
  }
}

export function TransactionsClientView({
  initialTransactions = [],
  accounts = [],
  categories = [],
}: TransactionsClientViewProps) {
  const router = useRouter();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isSmsModalOpen, setIsSmsModalOpen] = useState(false);
  const [transactions, setTransactions] = useState<TransactionRow[]>(initialTransactions ?? []);
  const [viewingTransaction, setViewingTransaction] = useState<TransactionRow | null>(null);
  const [editingTransaction, setEditingTransaction] = useState<TransactionRow | null>(null);
  const [deletingTransaction, setDeletingTransaction] = useState<TransactionRow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; message: string } | null>(null);

  // Sincronizar estado local de forma reactiva al revalidar datos del servidor
  useEffect(() => {
    setTransactions(initialTransactions ?? []);
  }, [initialTransactions]);

  // Estados de filtros
  const [searchInput, setSearchInput] = useState("");
  const [searchTags, setSearchTags] = useState<string[]>([]);
  const [typeFilter, setTypeFilter] = useState<"all" | "income" | "expense" | "transfer">("all");
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [selectedCategoryNames, setSelectedCategoryNames] = useState<string[]>([]);
  const [categoryMatchMode, setCategoryMatchMode] = useState<"any" | "all">("any");
  const [datePreset, setDatePreset] = useState<DatePreset>("all");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");

  // Manejadores para palabras clave de búsqueda multi-etiqueta (OR)
  const handleAddSearchTag = (tagToAdd?: string) => {
    const raw = (tagToAdd ?? searchInput).trim();
    if (!raw) return;
    setSearchTags((prev) => addSearchTag(prev, raw));
    setSearchInput("");
  };

  const handleRemoveSearchTag = (tagToRemove: string) => {
    setSearchTags((prev) => removeSearchTag(prev, tagToRemove));
  };

  // Estados visuales de la sección de categorías
  const [isCategorySummaryOpen, setIsCategorySummaryOpen] = useState(true);
  const [categoryViewTab, setCategoryViewTab] = useState<"all" | "expense" | "income">("all");

  // Restaurar preferencia guardada en localStorage para la sección de Totales por Categoría
  useEffect(() => {
    const isCollapsed = getCategoryTotalsCollapsedPreference();
    setIsCategorySummaryOpen(!isCollapsed);
  }, []);

  // Alternar y persistir el estado de colapso
  const handleToggleCategorySummary = () => {
    setIsCategorySummaryOpen((prev) => {
      const nextOpen = !prev;
      setCategoryTotalsCollapsedPreference(!nextOpen);
      return nextOpen;
    });
  };

  // Cambio reactivo de pestaña de Totales por Categoría (sincronizado con typeFilter)
  const handleCategoryViewTabChange = (tab: "all" | "expense" | "income") => {
    setCategoryViewTab(tab);
    setTypeFilter(tab);
  };

  // Cambio reactivo de filtro de tipo en barra de filtros (sincronizado con categoryViewTab)
  const handleTypeFilterChange = (type: "all" | "income" | "expense" | "transfer") => {
    setTypeFilter(type);
    setCategoryViewTab(type === "transfer" ? "all" : type);
  };

  // Manejador para clic en tarjeta de gastos de una categoría en "Totales por Categoría"
  const handleToggleExpenseCategory = (categoryName: string) => {
    const norm = categoryName.trim().toLowerCase();
    const isCurrentlyFiltered =
      typeFilter === "expense" &&
      selectedCategoryNames.some((n) => n.trim().toLowerCase() === norm);

    if (isCurrentlyFiltered) {
      // Si ya estaba filtrada como gasto, quitarla
      const remaining = selectedCategoryNames.filter(
        (n) => n.trim().toLowerCase() !== norm
      );
      setSelectedCategoryNames(remaining);
      if (remaining.length === 0) {
        setTypeFilter("all");
        setCategoryViewTab("all");
      }
    } else {
      // Filtrar precisamente como gasto de esta categoría
      setTypeFilter("expense");
      setCategoryViewTab("expense");
      setSelectedCategoryNames((prev) => {
        if (prev.some((n) => n.trim().toLowerCase() === norm)) {
          return prev;
        }
        return [...prev, categoryName.trim()];
      });
    }
  };

  // Manejador para clic en tarjeta de ingresos de una categoría en "Totales por Categoría"
  const handleToggleIncomeCategory = (categoryName: string) => {
    const norm = categoryName.trim().toLowerCase();
    const isCurrentlyFiltered =
      typeFilter === "income" &&
      selectedCategoryNames.some((n) => n.trim().toLowerCase() === norm);

    if (isCurrentlyFiltered) {
      // Si ya estaba filtrada como ingreso, quitarla
      const remaining = selectedCategoryNames.filter(
        (n) => n.trim().toLowerCase() !== norm
      );
      setSelectedCategoryNames(remaining);
      if (remaining.length === 0) {
        setTypeFilter("all");
        setCategoryViewTab("all");
      }
    } else {
      // Filtrar precisamente como ingreso de esta categoría
      setTypeFilter("income");
      setCategoryViewTab("income");
      setSelectedCategoryNames((prev) => {
        if (prev.some((n) => n.trim().toLowerCase() === norm)) {
          return prev;
        }
        return [...prev, categoryName.trim()];
      });
    }
  };

  // Mapas auxiliares para búsqueda rápida de nombres de cuentas y categorías
  const accountsMap = useMemo(() => {
    return new Map((accounts ?? []).map((a) => [a.id, a]));
  }, [accounts]);

  const categoriesMap = useMemo(() => {
    return new Map((categories ?? []).map((c) => [c.id, c]));
  }, [categories]);

  // Aplicación rápida de presets de fecha
  const handleDatePresetChange = (preset: DatePreset) => {
    setDatePreset(preset);
    const now = new Date();

    if (preset === "all") {
      setStartDate("");
      setEndDate("");
    } else if (preset === "this_month") {
      const y = now.getFullYear();
      const m = now.getMonth();
      const s = `${y}-${String(m + 1).padStart(2, "0")}-01`;
      const lastDay = new Date(y, m + 1, 0).getDate();
      const e = `${y}-${String(m + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
      setStartDate(s);
      setEndDate(e);
    } else if (preset === "last_30_days") {
      const prior = new Date();
      prior.setDate(now.getDate() - 30);
      setStartDate(formatCivilDateISO(prior));
      setEndDate(formatCivilDateISO(now));
    } else if (preset === "this_year") {
      const y = now.getFullYear();
      setStartDate(`${y}-01-01`);
      setEndDate(`${y}-12-31`);
    }
  };

  // Restablecer todos los filtros
  const handleClearFilters = () => {
    setSearchInput("");
    setSearchTags([]);
    setTypeFilter("all");
    setCategoryViewTab("all");
    setSelectedAccountIds([]);
    setSelectedCategoryNames([]);
    setDatePreset("all");
    setStartDate("");
    setEndDate("");
  };

  const isFilterActive =
    searchTags.length > 0 ||
    searchInput.trim() !== "" ||
    typeFilter !== "all" ||
    selectedAccountIds.length > 0 ||
    selectedCategoryNames.length > 0 ||
    startDate !== "" ||
    endDate !== "";

  // Transacciones base que cumplen con los filtros activos (cuentas, categorías, fechas, búsqueda)
  const categoryBaseTransactions = useMemo(() => {
    // Palabras clave activas para búsqueda: tags confirmados + texto en edición
    const activeKeywords = [
      ...searchTags,
      ...(searchInput.trim() ? [searchInput.trim()] : []),
    ];

    return transactions.filter((tx) => {
      // Filtro por cuentas (multi-select)
      if (selectedAccountIds.length > 0 && !selectedAccountIds.includes(tx.account_id)) {
        return false;
      }

      // Filtro por categoría (multi-categoría y multi-select con modo Cualquiera / Todas)
      const txCats =
        tx.categories && tx.categories.length > 0
          ? tx.categories
          : tx.category_ids && tx.category_ids.length > 0
            ? tx.category_ids
                .map((cid) => categoriesMap.get(cid))
                .filter((c): c is CategoryRow => Boolean(c))
            : categoriesMap.get(tx.category_id)
              ? [categoriesMap.get(tx.category_id)!]
              : [];

      if (selectedCategoryNames.length > 0) {
        const txCatNamesLower = txCats.map((c) => c.name.trim().toLowerCase());
        const matches =
          categoryMatchMode === "all"
            ? selectedCategoryNames.every((name) =>
                txCatNamesLower.includes(name.trim().toLowerCase())
              )
            : selectedCategoryNames.some((name) =>
                txCatNamesLower.includes(name.trim().toLowerCase())
              );
        if (!matches) {
          return false;
        }
      }

      // Filtro por rango de fechas
      if (startDate && tx.transaction_date < startDate) {
        return false;
      }
      if (endDate && tx.transaction_date > endDate) {
        return false;
      }

      // Filtro por palabras clave de búsqueda (descripción, notas, categorías o cuenta) - Lógica OR
      if (activeKeywords.length > 0) {
        const catName = txCats.map((c) => c.name).join(" ");
        const accName = accountsMap.get(tx.account_id)?.name || "";
        const matches = matchesSearchKeywords(tx, catName, accName, activeKeywords);
        if (!matches) {
          return false;
        }
      }

      return true;
    });
  }, [
    transactions,
    selectedAccountIds,
    selectedCategoryNames,
    categoryMatchMode,
    startDate,
    endDate,
    searchInput,
    searchTags,
    categoriesMap,
    accountsMap,
  ]);

  // Filtrado reactivo final de transacciones aplicando typeFilter
  const filteredTransactions = useMemo(() => {
    if (typeFilter === "all") {
      return categoryBaseTransactions;
    }
    return categoryBaseTransactions.filter((tx) => tx.transaction_type === typeFilter);
  }, [categoryBaseTransactions, typeFilter]);

  // Cálculos de métricas globales (históricas sin filtros)
  let overallIncome = "0.00";
  let overallExpense = "0.00";
  for (const tx of transactions) {
    if (tx.is_reimbursement) continue;
    const amtStr = roundMoney(tx.amount);
    if (tx.transaction_type === "transfer" || tx.is_loan_principal) {
      const gmfStr =
        tx.is_four_per_thousand_applied && tx.four_per_thousand_amount
          ? roundMoney(tx.four_per_thousand_amount)
          : "0.00";
      if (parseFloat(gmfStr) > 0) {
        overallExpense = addMoney(overallExpense, gmfStr);
      }
    } else if (tx.transaction_type === "income") {
      overallIncome = addMoney(overallIncome, amtStr);
    } else {
      overallExpense = addMoney(overallExpense, amtStr);
    }
  }

  // Cálculos dinámicos en tiempo real por categoría y métricas de transacciones filtradas
  const {
    filteredIncome,
    filteredExpense,
    filteredNet,
    categorySummariesExpense,
    categorySummariesIncome,
  } = useMemo(() => {
    let fIncome = "0.00";
    let fExpense = "0.00";

    interface CategoryAccumulator {
      id: string;
      name: string;
      type: "income" | "expense";
      icon: string | null;
      totalAmount: string;
      count: number;
    }

    const expenseMap = new Map<string, CategoryAccumulator>();
    const incomeMap = new Map<string, CategoryAccumulator>();

    for (const tx of categoryBaseTransactions) {
      if (tx.is_reimbursement) continue;
      const amtStr = roundMoney(tx.amount);
      const cat = categoriesMap.get(tx.category_id);
      const catId = tx.category_id || "uncategorized";
      const catName = cat?.name || (tx.category_id ? "Categoría no encontrada" : "Sin categoría");
      const catIcon = cat?.icon || null;
      const mapKey = catName.trim().toLowerCase();

      if (tx.transaction_type === "transfer" || tx.is_loan_principal) {
        const gmfStr =
          tx.is_four_per_thousand_applied && tx.four_per_thousand_amount
            ? roundMoney(tx.four_per_thousand_amount)
            : "0.00";
        if (parseFloat(gmfStr) > 0) {
          fExpense = addMoney(fExpense, gmfStr);
        }
      } else if (tx.transaction_type === "income") {
        fIncome = addMoney(fIncome, amtStr);
        const prev = incomeMap.get(mapKey) || {
          id: catId,
          name: catName,
          type: "income",
          icon: catIcon,
          totalAmount: "0.00",
          count: 0,
        };
        prev.totalAmount = addMoney(prev.totalAmount, amtStr);
        prev.count += 1;
        incomeMap.set(mapKey, prev);
      } else {
        fExpense = addMoney(fExpense, amtStr);
        const prev = expenseMap.get(mapKey) || {
          id: catId,
          name: catName,
          type: "expense",
          icon: catIcon,
          totalAmount: "0.00",
          count: 0,
        };
        prev.totalAmount = addMoney(prev.totalAmount, amtStr);
        prev.count += 1;
        expenseMap.set(mapKey, prev);
      }
    }

    const fNet = subtractMoney(fIncome, fExpense);
    const fExpenseNum = parseFloat(fExpense);
    const fIncomeNum = parseFloat(fIncome);

    const expenseList = Array.from(expenseMap.values())
      .map((item) => ({
        ...item,
        percentage: fExpenseNum > 0 ? (parseFloat(item.totalAmount) / fExpenseNum) * 100 : 0,
      }))
      .sort((a, b) => parseFloat(b.totalAmount) - parseFloat(a.totalAmount));

    const incomeList = Array.from(incomeMap.values())
      .map((item) => ({
        ...item,
        percentage: fIncomeNum > 0 ? (parseFloat(item.totalAmount) / fIncomeNum) * 100 : 0,
      }))
      .sort((a, b) => parseFloat(b.totalAmount) - parseFloat(a.totalAmount));

    return {
      filteredIncome: typeFilter === "expense" ? "0.00" : fIncome,
      filteredExpense: typeFilter === "income" ? "0.00" : fExpense,
      filteredNet:
        typeFilter === "expense"
          ? subtractMoney("0.00", fExpense)
          : typeFilter === "income"
          ? fIncome
          : fNet,
      categorySummariesExpense: expenseList,
      categorySummariesIncome: incomeList,
    };
  }, [categoryBaseTransactions, categoriesMap, typeFilter]);

  const handleTransactionCreated = (result?: TransactionCreatedResult) => {
    if (result && typeof result === "object") {
      const newTx = "transaction" in result && result.transaction ? result.transaction : result;
      if (newTx && "id" in newTx && typeof newTx.id === "string") {
        setTransactions((prev) => [newTx, ...prev.filter((t) => t.id !== newTx.id)]);
      }
    }
    setIsDialogOpen(false);
    setFeedback({
      type: "success",
      message: "Transacción registrada exitosamente. Los saldos han sido actualizados.",
    });
    router.refresh();
  };

  const handleTransactionUpdated = (result?: TransactionCreatedResult) => {
    if (result && typeof result === "object") {
      const updatedTx = "transaction" in result && result.transaction ? result.transaction : result;
      if (updatedTx && "id" in updatedTx && typeof updatedTx.id === "string") {
        setTransactions((prev) =>
          prev.map((t) => (t.id === updatedTx.id ? updatedTx : t))
        );
      }
    }
    setEditingTransaction(null);
    setFeedback({
      type: "success",
      message: "Transacción actualizada correctamente. Los saldos asociados han sido recalculados.",
    });
    router.refresh();
  };

  const handleConfirmDelete = async () => {
    if (!deletingTransaction) return;
    try {
      setIsDeleting(true);
      const res = await deleteTransaction(deletingTransaction.id);
      if (!res || typeof res !== "object" || !("success" in res) || !res.success) {
        setFeedback({
          type: "error",
          message:
            res && typeof res === "object" && "error" in res && typeof res.error === "string"
              ? res.error
              : "No se pudo eliminar la transacción por un error inesperado del servidor.",
        });
        return;
      }
      setTransactions((prev) => prev.filter((t) => t.id !== deletingTransaction.id));
      setDeletingTransaction(null);
      setFeedback({
        type: "success",
        message: "Transacción eliminada con éxito. El saldo de la cuenta ha sido recalculado.",
      });
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Error al eliminar la transacción";
      setFeedback({ type: "error", message: msg });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="w-full h-auto space-y-8">
      {/* Alerta de Notificación / Feedback */}
      {feedback && (
        <div
          className={`p-4 rounded-xl text-xs flex items-center justify-between gap-3 shadow-sm ${
            feedback.type === "success"
              ? "bg-[#10B981]/10 border border-[#10B981]/25 text-[#10B981]"
              : "bg-[#F43F5E]/10 border border-[#F43F5E]/30 text-[#F43F5E]"
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 text-[#10B981] flex-shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#F43F5E] flex-shrink-0" />
            )}
            <span className="font-medium">{feedback.message}</span>
          </div>
          <button
            onClick={() => setFeedback(null)}
            className="text-slate-500 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] text-xs font-bold"
          >
            ✕
          </button>
        </div>
      )}

      {/* Header y Modal Trigger */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl md:text-3xl font-heading font-bold text-slate-900 dark:text-[#F8FAFC] tracking-tight">
            Transacciones y Movimientos
          </h2>
          <p className="text-sm text-slate-500 dark:text-[#94A3B8] mt-1">
            Registro de ingresos, gastos, compras diferidas a cuotas y desglose por categorías.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
          {/* Botón Asistente SMS de Nueva Transacción */}
          <Button
            type="button"
            onClick={() => setIsSmsModalOpen(true)}
            variant="outline"
            className="border-slate-300 dark:border-white/[0.12] bg-white dark:bg-[#131B2E] text-slate-800 dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-xl flex items-center gap-1.5 transition-all shadow-sm font-semibold text-xs md:text-sm"
          >
            <MessageSquareText className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />
            <span>SMS de nueva transacción</span>
          </Button>

          {/* Modal y Botón Normal Nueva Transacción (Flujo tradicional limpio y sin pasos) */}
          <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
            <DialogTrigger asChild>
              <Button className="bg-amber-600 hover:bg-amber-700 text-white shadow-[0_0_15px_rgba(217,119,6,0.3)] dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 dark:font-bold dark:shadow-[0_0_15px_rgba(212,175,55,0.3)] rounded-xl flex items-center gap-1.5 transition-all text-xs md:text-sm">
                <PlusCircle className="w-4 h-4" />
                <span>Nueva Transacción</span>
              </Button>
            </DialogTrigger>
            <DialogContent
              centered
              className="bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.08] text-slate-900 dark:text-[#F8FAFC] shadow-2xl"
            >
              <DialogHeader className="shrink-0 text-left px-4 pt-5 pb-3.5 pr-12 sm:px-6 border-b border-slate-200/80 dark:border-white/[0.08]">
                <DialogTitle className="text-xl font-heading font-bold text-slate-900 dark:text-[#F8FAFC]">Registrar Transacción</DialogTitle>
                <DialogDescription className="text-sm text-slate-600 dark:text-[#CBD5E1]">
                  Ingresa los detalles del movimiento. En tarjetas de crédito puedes diferir a cuotas.
                </DialogDescription>
              </DialogHeader>
              <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain touch-scroll no-scrollbar modal-focus-subtle px-4 py-4 sm:px-6">
                <TransactionForm
                  accounts={accounts}
                  categories={categories}
                  onSuccess={handleTransactionCreated}
                  onCancel={() => setIsDialogOpen(false)}
                />
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Modal Asistente SMS de Nueva Transacción (Flujo guiado de 2 pasos) */}
      <SmsTransactionModal
        isOpen={isSmsModalOpen}
        onOpenChange={setIsSmsModalOpen}
        accounts={accounts}
        categories={categories}
        onSuccess={handleTransactionCreated}
      />

      {/* KPI Cards de Resumen Dinámico */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
        <div className="surface-card p-5 rounded-2xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase text-slate-500 dark:text-[#94A3B8]">
                {isFilterActive ? "Ingresos (Filtrado)" : "Total Ingresos"}
              </span>
              {isFilterActive && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/20">
                  Filtro
                </span>
              )}
            </div>
            <div className="w-8 h-8 rounded-lg bg-[#10B981]/15 border border-[#10B981]/25 flex items-center justify-center text-[#10B981]">
              <ArrowDownRight className="w-4 h-4" />
            </div>
          </div>
          <div className="text-xl md:text-2xl font-heading font-extrabold text-[#10B981] mt-3">
            +{formatMoneyCOP(isFilterActive ? filteredIncome : overallIncome)}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">
            {isFilterActive
              ? `${filteredTransactions.filter((t) => t.transaction_type === "income").length} movimientos filtrados`
              : "Ingresos acumulados registrados"}
          </p>
        </div>

        <div className="surface-card p-5 rounded-2xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase text-slate-500 dark:text-[#94A3B8]">
                {isFilterActive ? "Gastos (Filtrado)" : "Total Gastos"}
              </span>
              {isFilterActive && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#F43F5E]/15 text-[#F43F5E] border border-[#F43F5E]/20">
                  Filtro
                </span>
              )}
            </div>
            <div className="w-8 h-8 rounded-lg bg-[#F43F5E]/15 border border-[#F43F5E]/25 flex items-center justify-center text-[#F43F5E]">
              <ArrowUpRight className="w-4 h-4" />
            </div>
          </div>
          <div className="text-xl md:text-2xl font-heading font-extrabold text-[#F43F5E] mt-3">
            -{formatMoneyCOP(isFilterActive ? filteredExpense : overallExpense)}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">
            {isFilterActive
              ? `${filteredTransactions.filter((t) => t.transaction_type === "expense").length} movimientos filtrados`
              : "Gastos y compras en tarjetas"}
          </p>
        </div>

        <div className="surface-card p-5 rounded-2xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold uppercase text-slate-500 dark:text-[#94A3B8]">
                {isFilterActive ? "Balance (Filtrado)" : "Balance Neto"}
              </span>
              {isFilterActive && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-[#D4AF37] border border-amber-500/20">
                  Filtro
                </span>
              )}
            </div>
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-600 dark:text-[#D4AF37]">
              <Wallet className="w-4 h-4" />
            </div>
          </div>
          <div
            className={`text-xl md:text-2xl font-heading font-extrabold mt-3 ${
              parseFloat(isFilterActive ? filteredNet : subtractMoney(overallIncome, overallExpense)) >= 0
                ? "text-slate-900 dark:text-[#F8FAFC]"
                : "text-[#F43F5E]"
            }`}
          >
            {formatMoneyCOP(isFilterActive ? filteredNet : subtractMoney(overallIncome, overallExpense))}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">
            {isFilterActive ? "Ingresos menos gastos del filtro" : "Ingresos menos gastos totales"}
          </p>
        </div>
      </div>

      {/* Barra de Filtros Multicriterio */}
      <div className="surface-card p-5 rounded-2xl space-y-4 relative z-30 hover:transform-none min-w-0 max-w-full">
        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-white/[0.06]">
          <div className="flex items-center gap-2 text-xs font-heading font-bold text-slate-900 dark:text-[#F8FAFC]">
            <Filter className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />
            <span>Filtros y Búsqueda Avanzada</span>
            {isFilterActive && (
              <span className="ml-1.5 px-2 py-0.5 rounded-full text-[10px] bg-amber-500/15 text-amber-700 dark:text-[#D4AF37] border border-amber-500/25 font-bold">
                Activos: {filteredTransactions.length} de {transactions.length}
              </span>
            )}
          </div>

          {isFilterActive && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleClearFilters}
              className="h-7 px-2.5 text-xs border-rose-200 dark:border-rose-900/40 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/20 dark:hover:bg-rose-900/30 text-rose-600 dark:text-rose-300 rounded-lg flex items-center gap-1.5 font-medium transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Limpiar filtros</span>
            </Button>
          )}
        </div>

        {/* Fila 1: Búsqueda, Cuenta, Categoría y Selector de Fecha */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 relative z-30">
          {/* Búsqueda por texto con soporte multi-palabra (OR) */}
          <div className="space-y-1.5">
            <div className="relative flex items-center">
              <Search className="w-4 h-4 absolute left-3 text-slate-400 dark:text-[#94A3B8] pointer-events-none" />
              <Input
                placeholder="Buscar (Enter para añadir)..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddSearchTag();
                  }
                }}
                className="pl-9 pr-14 w-full bg-slate-50 dark:bg-[#0B0F19] border-slate-200 dark:border-white/[0.1] text-slate-900 dark:text-[#F8FAFC] rounded-xl text-xs h-10"
              />
              {searchInput.trim() && (
                <button
                  type="button"
                  onClick={() => handleAddSearchTag()}
                  className="absolute right-2 px-2 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-600 dark:text-cyan-400 text-[11px] font-bold flex items-center gap-1 transition-colors"
                  title="Añadir término de búsqueda"
                >
                  <Plus className="w-3 h-3" />
                  <span>Añadir</span>
                </button>
              )}
            </div>

            {/* Mini etiquetas bajo el input para confirmación inmediata */}
            {searchTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {searchTags.map((tag) => (
                  <span
                    key={`mini-tag-${tag}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/10 border border-cyan-500/20 text-cyan-600 dark:text-cyan-400 text-[10px] font-medium"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveSearchTag(tag)}
                      className="hover:text-rose-500 font-bold leading-none"
                      title={`Quitar ${tag}`}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Filtro por Cuentas (Multi-Select con Casillas) */}
          <div>
            <AccountMultiSelect
              accounts={accounts}
              selectedAccountIds={selectedAccountIds}
              onChange={setSelectedAccountIds}
              placeholder="Todas las cuentas"
            />
          </div>

          {/* Filtro por Categoría (Multi-Select unificado por nombre base) */}
          <div>
            <CategoryMultiSelect
              categories={categories}
              selectedCategoryNames={selectedCategoryNames}
              onChange={setSelectedCategoryNames}
              placeholder="Todas las categorías"
            />
          </div>

          {/* Preset Temporal */}
          <div>
            <select
              value={datePreset}
              onChange={(e) => handleDatePresetChange(e.target.value as DatePreset)}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-white/[0.1] bg-slate-50 dark:bg-[#0B0F19] text-xs font-medium text-slate-900 dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-amber-500 dark:focus:ring-[#D4AF37]"
            >
              <option value="all">Cualquier fecha</option>
              <option value="this_month">Este mes</option>
              <option value="last_30_days">Últimos 30 días</option>
              <option value="this_year">Este año</option>
              <option value="custom">Rango personalizado</option>
            </select>
          </div>
        </div>

        {/* Fila 2: Rango de Fechas Custom si se selecciona rango o preset */}
        {(datePreset === "custom" || startDate || endDate) && (
          <div className="p-3 rounded-xl bg-slate-100/60 dark:bg-[#0B0F19]/60 border border-slate-200 dark:border-white/[0.06] flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-[#94A3B8]">
              <Calendar className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37]" />
              <span className="font-semibold">Rango:</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-500 dark:text-[#94A3B8]">Desde:</span>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setDatePreset("custom");
                }}
                className="h-8 w-36 bg-white dark:bg-[#131B2E] border-slate-200 dark:border-white/[0.1] text-xs text-slate-900 dark:text-[#F8FAFC] rounded-lg"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-500 dark:text-[#94A3B8]">Hasta:</span>
              <Input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setDatePreset("custom");
                }}
                className="h-8 w-36 bg-white dark:bg-[#131B2E] border-slate-200 dark:border-white/[0.1] text-xs text-slate-900 dark:text-[#F8FAFC] rounded-lg"
              />
            </div>
            {(startDate || endDate) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStartDate("");
                  setEndDate("");
                  setDatePreset("all");
                }}
                className="h-7 px-2 text-[11px] text-slate-500 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC]"
              >
                Restablecer fechas
              </Button>
            )}
          </div>
        )}

        {/* Fila 3: Pestañas de Tipo */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 w-full max-w-full min-w-0 overflow-x-clip">
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center w-full max-w-full min-w-0">
            <Button
              variant={typeFilter === "all" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleTypeFilterChange("all")}
              className={
                typeFilter === "all"
                  ? "w-full sm:w-auto min-w-0 px-3 py-2 h-auto bg-amber-600 text-white hover:bg-amber-700 dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 dark:font-bold rounded-xl text-xs shadow-[0_0_12px_rgba(217,119,6,0.25)]"
                  : "w-full sm:w-auto min-w-0 px-3 py-2 h-auto text-slate-600 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-xl text-xs"
              }
            >
              <span className="truncate">Todos ({transactions.length})</span>
            </Button>
            <Button
              variant={typeFilter === "income" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleTypeFilterChange("income")}
              className={
                typeFilter === "income"
                  ? "w-full sm:w-auto min-w-0 px-3 py-2 h-auto bg-[#10B981] text-white hover:bg-emerald-600 rounded-xl text-xs shadow-[0_0_12px_rgba(16,185,129,0.25)]"
                  : "w-full sm:w-auto min-w-0 px-3 py-2 h-auto text-slate-600 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-xl text-xs"
              }
            >
              <span className="truncate">
                Ingresos ({transactions.filter((t) => t.transaction_type === "income").length})
              </span>
            </Button>
            <Button
              variant={typeFilter === "expense" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleTypeFilterChange("expense")}
              className={
                typeFilter === "expense"
                  ? "w-full sm:w-auto min-w-0 px-3 py-2 h-auto bg-[#F43F5E] text-white hover:bg-rose-600 rounded-xl text-xs shadow-[0_0_12px_rgba(244,63,94,0.25)]"
                  : "w-full sm:w-auto min-w-0 px-3 py-2 h-auto text-slate-600 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-xl text-xs"
              }
            >
              <span className="truncate">
                Gastos ({transactions.filter((t) => t.transaction_type === "expense").length})
              </span>
            </Button>
            <Button
              variant={typeFilter === "transfer" ? "default" : "ghost"}
              size="sm"
              onClick={() => handleTypeFilterChange("transfer")}
              className={
                typeFilter === "transfer"
                  ? "w-full sm:w-auto min-w-0 px-3 py-2 h-auto bg-sky-600 text-white hover:bg-sky-700 rounded-xl text-xs shadow-[0_0_12px_rgba(2,132,199,0.25)]"
                  : "w-full sm:w-auto min-w-0 px-3 py-2 h-auto text-slate-600 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-xl text-xs"
              }
            >
              <span className="truncate">
                Transferencias ({transactions.filter((t) => t.transaction_type === "transfer").length})
              </span>
            </Button>
          </div>

          {/* Badges de Palabras clave de Búsqueda (Multi-Tag OR) */}
          {searchTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] flex items-center gap-1">
                <Search className="w-3 h-3 text-cyan-500" />
                <span>Búsqueda ({searchTags.length} términos - OR):</span>
              </span>
              {searchTags.map((tag) => (
                <span
                  key={`chip-search-${tag}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-xs font-semibold text-cyan-600 dark:text-cyan-400 transition-all hover:bg-cyan-500/20"
                >
                  <span>&ldquo;{tag}&rdquo;</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveSearchTag(tag)}
                    className="hover:text-rose-500 font-bold ml-0.5 text-xs leading-none"
                    title={`Quitar palabra "${tag}"`}
                  >
                    ✕
                  </button>
                </span>
              ))}
              {searchTags.length > 1 && (
                <button
                  type="button"
                  onClick={() => setSearchTags([])}
                  className="text-xs text-rose-500 hover:text-rose-600 font-semibold hover:underline px-1 py-0.5"
                >
                  Limpiar palabras
                </button>
              )}
            </div>
          )}

          {/* Badges de Cuentas seleccionadas (Multi-Select) */}
          {selectedAccountIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] flex items-center gap-1">
                <Wallet className="w-3 h-3 text-[#3B82F6]" />
                <span>Cuentas ({selectedAccountIds.length}):</span>
              </span>
              {selectedAccountIds.map((accId) => {
                const acc = accountsMap.get(accId);
                const accName = acc?.name || "Cuenta";
                return (
                  <span
                    key={`chip-acc-${accId}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#3B82F6]/15 border border-[#3B82F6]/30 text-xs font-semibold text-[#3B82F6] dark:text-[#60A5FA] transition-all hover:bg-[#3B82F6]/20"
                  >
                    <span>{accName}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedAccountIds((prev) => prev.filter((id) => id !== accId))
                      }
                      className="hover:text-rose-500 font-bold ml-0.5 text-xs leading-none"
                      title={`Quitar ${accName}`}
                    >
                      ✕
                    </button>
                  </span>
                );
              })}
              {selectedAccountIds.length > 1 && (
                <button
                  type="button"
                  onClick={() => setSelectedAccountIds([])}
                  className="text-xs text-rose-500 hover:text-rose-600 font-semibold hover:underline px-1 py-0.5"
                >
                  Limpiar todas
                </button>
              )}
            </div>
          )}

          {/* Badges de Categorías seleccionadas (Multi-Select unificado) */}
          {selectedCategoryNames.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-[#94A3B8] flex items-center gap-1">
                <Tag className="w-3 h-3 text-amber-600 dark:text-[#D4AF37]" />
                <span>Categorías ({selectedCategoryNames.length}):</span>
              </span>
              {selectedCategoryNames.map((catName) => (
                <span
                  key={`chip-${catName}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-amber-500/15 border border-amber-500/30 text-xs font-semibold text-amber-700 dark:text-[#D4AF37] transition-all hover:bg-amber-500/20"
                >
                  <span>{catName}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedCategoryNames((prev) =>
                        prev.filter(
                          (n) => n.trim().toLowerCase() !== catName.trim().toLowerCase()
                        )
                      )
                    }
                    className="hover:text-rose-500 font-bold ml-0.5 text-xs leading-none"
                    title={`Quitar ${catName}`}
                  >
                    ✕
                  </button>
                </span>
              ))}
              {selectedCategoryNames.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setCategoryMatchMode((prev) => (prev === "any" ? "all" : "any"))
                    }
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-white/[0.08] border border-slate-200 dark:border-white/[0.1] text-[11px] font-semibold text-slate-700 dark:text-[#CBD5E1] hover:border-amber-500/40 transition-colors"
                    title="Cambiar modo de coincidencia entre categorías"
                  >
                    <span>Modo:</span>
                    <span className="text-amber-700 dark:text-[#D4AF37]">
                      {categoryMatchMode === "all" ? "Todas (Y)" : "Cualquiera (O)"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryNames([])}
                    className="text-xs text-rose-500 hover:text-rose-600 font-semibold hover:underline px-1 py-0.5"
                  >
                    Limpiar todas
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* SECCIÓN DINÁMICA: TOTALES AGRUPADOS POR CATEGORÍA EN TIEMPO REAL   */}
      {/* ------------------------------------------------------------------ */}
      <div className="surface-card p-5 rounded-2xl border border-slate-200 dark:border-white/[0.08] space-y-4 relative z-10 min-w-0 max-w-full">
        {/* Cabecera de la sección de categorías */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-white/[0.06] min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-600 dark:text-[#D4AF37] flex-shrink-0">
              <PieChart className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h3 className="text-base font-heading font-bold text-slate-900 dark:text-[#F8FAFC]">
                  Totales por Categoría
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-[#D4AF37] border border-amber-500/25 shrink-0">
                  Filtros Activos
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-[#94A3B8] mt-0.5">
                Desglose en tiempo real sobre {filteredTransactions.length} movimiento(s) filtrado(s)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 max-w-full self-start sm:self-auto min-w-0">
            {/* Selector de vista interna de categorías */}
            <div className="flex items-center p-0.5 rounded-xl bg-slate-100 dark:bg-[#0B0F19] border border-slate-200 dark:border-white/[0.08] text-xs max-w-full overflow-x-auto">
              <button
                type="button"
                onClick={() => handleCategoryViewTabChange("all")}
                className={`px-2.5 py-1 rounded-lg font-medium transition-all shrink-0 whitespace-nowrap ${
                  categoryViewTab === "all"
                    ? "bg-white dark:bg-[#131B2E] text-slate-900 dark:text-[#F8FAFC] shadow-sm font-bold"
                    : "text-slate-500 dark:text-[#94A3B8] hover:text-slate-900 dark:hover:text-[#F8FAFC]"
                }`}
              >
                Ambos ({categorySummariesExpense.length + categorySummariesIncome.length})
              </button>
              <button
                type="button"
                onClick={() => handleCategoryViewTabChange("expense")}
                className={`px-2.5 py-1 rounded-lg font-medium transition-all shrink-0 whitespace-nowrap ${
                  categoryViewTab === "expense"
                    ? "bg-[#F43F5E]/15 text-[#F43F5E] shadow-sm font-bold"
                    : "text-slate-500 dark:text-[#94A3B8] hover:text-slate-900 dark:hover:text-[#F8FAFC]"
                }`}
              >
                Gastos ({categorySummariesExpense.length})
              </button>
              <button
                type="button"
                onClick={() => handleCategoryViewTabChange("income")}
                className={`px-2.5 py-1 rounded-lg font-medium transition-all shrink-0 whitespace-nowrap ${
                  categoryViewTab === "income"
                    ? "bg-[#10B981]/15 text-[#10B981] shadow-sm font-bold"
                    : "text-slate-500 dark:text-[#94A3B8] hover:text-slate-900 dark:hover:text-[#F8FAFC]"
                }`}
              >
                Ingresos ({categorySummariesIncome.length})
              </button>
            </div>

            {/* Botón de Colapsar / Expandir */}
            <Button
              variant="ghost"
              size="sm"
              onClick={handleToggleCategorySummary}
              className="h-8 w-8 p-0 text-slate-500 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] rounded-lg"
              title={isCategorySummaryOpen ? "Ocultar desglose" : "Mostrar desglose"}
            >
              {isCategorySummaryOpen ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </Button>
          </div>
        </div>

        {/* Contenido colapsable */}
        {isCategorySummaryOpen && (
          <div>
            {categorySummariesExpense.length === 0 && categorySummariesIncome.length === 0 ? (
              <div className="py-8 text-center">
                <Layers className="w-8 h-8 text-slate-400 dark:text-[#94A3B8]/40 mx-auto mb-2" />
                <p className="text-xs font-semibold text-slate-700 dark:text-[#F8FAFC]">
                  No se encontraron transacciones en las categorías para los filtros seleccionados
                </p>
                <p className="text-[11px] text-slate-500 dark:text-[#94A3B8] mt-0.5">
                  Modifica los criterios de búsqueda o registra nuevos movimientos.
                </p>
              </div>
            ) : (
              <div
                className={`grid gap-6 ${
                  categoryViewTab === "all"
                    ? "grid-cols-1 lg:grid-cols-2"
                    : "grid-cols-1"
                }`}
              >
                {/* Panel de Gastos por Categoría */}
                {(categoryViewTab === "all" || categoryViewTab === "expense") && (
                  <div className="space-y-3 min-w-0">
                    <div className="flex items-center justify-between pb-1">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#F43F5E]" />
                        <h4 className="text-xs font-heading font-bold uppercase tracking-wider text-slate-900 dark:text-[#F8FAFC]">
                          Gastos por Categoría
                        </h4>
                      </div>
                      <span className="text-xs font-heading font-bold text-[#F43F5E]">
                        Total: -{formatMoneyCOP(filteredExpense)}
                      </span>
                    </div>

                    {categorySummariesExpense.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-[#94A3B8] italic py-3 text-center bg-slate-50 dark:bg-white/[0.02] rounded-xl border border-slate-200 dark:border-white/[0.04]">
                        Sin gastos registrados en el filtro
                      </p>
                    ) : (
                      <div
                        className={
                          categoryViewTab === "all"
                            ? "space-y-2.5"
                            : "grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                        }
                      >
                        {categorySummariesExpense.map((item) => {
                          const isSelected =
                            typeFilter !== "income" &&
                            selectedCategoryNames.some(
                              (n) => n.trim().toLowerCase() === item.name.trim().toLowerCase()
                            );
                          return (
                            <div
                              key={`expense-${item.id}`}
                              onClick={() => handleToggleExpenseCategory(item.name)}
                              className={`p-3 rounded-xl border transition-all cursor-pointer group ${
                                isSelected
                                  ? "bg-[#F43F5E]/10 border-[#F43F5E]/50 shadow-[0_0_15px_rgba(244,63,94,0.18)]"
                                  : "bg-slate-50/70 dark:bg-[#0B0F19]/60 border-slate-200/80 dark:border-white/[0.05] hover:border-[#F43F5E]/30 hover:bg-[#F43F5E]/5"
                              }`}
                              title={
                                isSelected
                                  ? "Haz clic para remover del filtro de gastos"
                                  : "Haz clic para filtrar solo los gastos de esta categoría"
                              }
                            >
                              <div className="flex items-center justify-between gap-2 mb-1.5">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="w-7 h-7 rounded-lg bg-[#F43F5E]/15 border border-[#F43F5E]/25 text-[#F43F5E] flex items-center justify-center flex-shrink-0 group-hover:scale-105 transition-transform">
                                    {renderCategoryIcon(item.icon, "expense")}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-xs font-heading font-bold text-slate-900 dark:text-[#F8FAFC] truncate block group-hover:text-[#F43F5E] transition-colors">
                                        {item.name}
                                      </span>
                                      {isSelected && (
                                        <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-[#F43F5E] text-white">
                                          {typeFilter === "expense" ? "✓ Gasto filtrado" : "✓ Filtrada"}
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[10px] text-slate-500 dark:text-[#94A3B8]">
                                      {item.count} {item.count === 1 ? "movimiento" : "movimientos"}
                                    </span>
                                  </div>
                                </div>

                                <div className="text-right flex-shrink-0">
                                  <span className="text-xs font-heading font-extrabold text-[#F43F5E] block">
                                    -{formatMoneyCOP(item.totalAmount)}
                                  </span>
                                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#94A3B8] bg-slate-200/60 dark:bg-white/[0.06] px-1.5 py-0.5 rounded">
                                    {item.percentage.toFixed(1)}%
                                  </span>
                                </div>
                              </div>

                              {/* Barra de progreso de gastos */}
                              <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-white/[0.06] overflow-hidden mt-1">
                                <div
                                  className="h-full rounded-full bg-[#F43F5E] transition-all duration-500"
                                  style={{ width: `${Math.min(item.percentage, 100)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Panel de Ingresos por Categoría */}
                {(categoryViewTab === "all" || categoryViewTab === "income") && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between pb-1">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#10B981]" />
                        <h4 className="text-xs font-heading font-bold uppercase tracking-wider text-slate-900 dark:text-[#F8FAFC]">
                          Ingresos por Categoría
                        </h4>
                      </div>
                      <span className="text-xs font-heading font-bold text-[#10B981]">
                        Total: +{formatMoneyCOP(filteredIncome)}
                      </span>
                    </div>

                    {categorySummariesIncome.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-[#94A3B8] italic py-3 text-center bg-slate-50 dark:bg-white/[0.02] rounded-xl border border-slate-200 dark:border-white/[0.04]">
                        Sin ingresos registrados en el filtro
                      </p>
                    ) : (
                      <div
                        className={
                          categoryViewTab === "all"
                            ? "space-y-2.5"
                            : "grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                        }
                      >
                        {categorySummariesIncome.map((item) => {
                          const isSelected =
                            typeFilter !== "expense" &&
                            selectedCategoryNames.some(
                              (n) => n.trim().toLowerCase() === item.name.trim().toLowerCase()
                            );
                          return (
                            <div
                              key={`income-${item.id}`}
                              onClick={() => handleToggleIncomeCategory(item.name)}
                              className={`p-3 rounded-xl border transition-all cursor-pointer group ${
                                isSelected
                                  ? "bg-[#10B981]/10 border-[#10B981]/50 shadow-[0_0_15px_rgba(16,185,129,0.18)]"
                                  : "bg-slate-50/70 dark:bg-[#0B0F19]/60 border-slate-200/80 dark:border-white/[0.05] hover:border-[#10B981]/30 hover:bg-[#10B981]/5"
                              }`}
                              title={
                                isSelected
                                  ? "Haz clic para remover del filtro de ingresos"
                                  : "Haz clic para filtrar solo los ingresos de esta categoría"
                              }
                            >
                              <div className="flex items-center justify-between gap-2 mb-1.5">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="w-7 h-7 rounded-lg bg-[#10B981]/15 border border-[#10B981]/25 text-[#10B981] flex items-center justify-center flex-shrink-0 group-hover:scale-105 transition-transform">
                                    {renderCategoryIcon(item.icon, "income")}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-xs font-heading font-bold text-slate-900 dark:text-[#F8FAFC] truncate block group-hover:text-[#10B981] transition-colors">
                                        {item.name}
                                      </span>
                                      {isSelected && (
                                        <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-[#10B981] text-white">
                                          {typeFilter === "income" ? "✓ Ingreso filtrado" : "✓ Filtrada"}
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[10px] text-slate-500 dark:text-[#94A3B8]">
                                      {item.count} {item.count === 1 ? "movimiento" : "movimientos"}
                                    </span>
                                  </div>
                                </div>

                                <div className="text-right flex-shrink-0">
                                  <span className="text-xs font-heading font-extrabold text-[#10B981] block">
                                    +{formatMoneyCOP(item.totalAmount)}
                                  </span>
                                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#94A3B8] bg-slate-200/60 dark:bg-white/[0.06] px-1.5 py-0.5 rounded">
                                    {item.percentage.toFixed(1)}%
                                  </span>
                                </div>
                              </div>

                              {/* Barra de progreso de ingresos */}
                              <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-white/[0.06] overflow-hidden mt-1">
                                <div
                                  className="h-full rounded-full bg-[#10B981] transition-all duration-500"
                                  style={{ width: `${Math.min(item.percentage, 100)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Lista de Transacciones Filtradas */}
      {filteredTransactions.length === 0 ? (
        <div className="surface-card p-12 rounded-2xl border-dashed border-slate-300 dark:border-white/[0.1] text-center relative z-10">
          <Clock className="w-10 h-10 text-slate-400 dark:text-[#94A3B8]/40 mx-auto mb-3" />
          <h3 className="text-base font-heading font-bold text-slate-900 dark:text-[#F8FAFC]">
            No hay transacciones que coincidan con los filtros
          </h3>
          <p className="text-xs text-slate-500 dark:text-[#94A3B8] mt-1">
            Registra tu primer movimiento financiero o ajusta los criterios de búsqueda.
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            {isFilterActive && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleClearFilters}
                className="rounded-xl border-slate-300 dark:border-white/[0.1] bg-slate-100 hover:bg-slate-200 dark:bg-[#131B2E] dark:hover:bg-white/[0.05] text-slate-800 dark:text-[#F8FAFC] text-xs font-semibold shadow-sm"
              >
                Limpiar filtros
              </Button>
            )}
            <Button
              onClick={() => setIsDialogOpen(true)}
              size="sm"
              className="bg-amber-600 hover:bg-amber-700 text-white dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 dark:font-bold rounded-xl text-xs"
            >
              Registrar Movimiento
            </Button>
          </div>
        </div>
      ) : (
        <div className="surface-card rounded-2xl overflow-hidden border border-slate-200 dark:border-white/[0.08] relative z-10">
          <div className="p-4 border-b border-slate-100 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-[#94A3B8]">
            <span className="font-semibold">
              Mostrando {filteredTransactions.length} de {transactions.length} transacciones
            </span>
            <div className="flex flex-wrap items-center gap-3">
              {searchTags.length > 0 && (
                <span className="text-cyan-600 dark:text-cyan-400 font-bold">
                  Búsqueda: {searchTags.map((t) => `"${t}"`).join(" ó ")}
                </span>
              )}
              {selectedAccountIds.length > 0 && (
                <span className="text-[#3B82F6] dark:text-[#60A5FA] font-bold">
                  Cuentas: {selectedAccountIds.map((id) => accountsMap.get(id)?.name || id).join(", ")}
                </span>
              )}
              {selectedCategoryNames.length > 0 && (
                <span className="text-amber-600 dark:text-[#D4AF37] font-bold">
                  Filtrado por: {selectedCategoryNames.join(", ")}
                </span>
              )}
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
            {filteredTransactions.map((tx) => {
              const isIncome = tx.transaction_type === "income";
              const isTransfer = tx.transaction_type === "transfer";
              const account = accountsMap.get(tx.account_id);
              const destinationAccount = tx.destination_account_id
                ? accountsMap.get(tx.destination_account_id)
                : undefined;
              const category = categoriesMap.get(tx.category_id);
              const txCategoriesList =
                tx.categories && tx.categories.length > 0
                  ? tx.categories
                  : tx.category_ids && tx.category_ids.length > 0
                    ? tx.category_ids
                        .map((cid) => categoriesMap.get(cid))
                        .filter((c): c is CategoryRow => Boolean(c))
                    : category
                      ? [category]
                      : [];
              const visibleCategories = txCategoriesList.slice(0, 2);
              const hiddenCategoriesCount = Math.max(0, txCategoriesList.length - visibleCategories.length);
              const isCredit = account?.account_type === "credit_card";

              return (
                <div
                  key={tx.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4 hover:bg-slate-50/60 dark:hover:bg-white/[0.03] transition-colors"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                        isIncome
                          ? "bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/25"
                          : isTransfer
                            ? "bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/25"
                            : "bg-[#F43F5E]/15 text-[#F43F5E] border border-[#F43F5E]/25"
                      }`}
                    >
                      {isIncome ? (
                        <ArrowDownRight className="w-5 h-5" />
                      ) : isTransfer ? (
                        <ArrowLeftRight className="w-5 h-5" />
                      ) : (
                        <ArrowUpRight className="w-5 h-5" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm sm:text-base font-heading font-bold text-slate-900 dark:text-[#F8FAFC] break-words sm:truncate">
                          {tx.description}
                        </h4>
                        {isTransfer && (
                          <span className="px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/25 text-sky-700 dark:text-sky-300 text-[10px] font-bold tracking-wide uppercase flex-shrink-0">
                            TRANSFERENCIA
                          </span>
                        )}
                        {tx.is_reimbursement && (
                          <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold tracking-wide uppercase flex-shrink-0">
                            REEMBOLSABLE
                          </span>
                        )}
                        {/^(Pago Mínimo|Pago Total del Mes|Pago Deuda Total|Abono Personalizado|Abono a tarjeta|Pago extracto)/i.test(
                          tx.description
                        ) && (
                          <Link
                            href="/credit-cards"
                            title="Ver extracto y trazabilidad en Tarjetas de Crédito"
                            className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/25 text-emerald-700 dark:text-[#10B981] text-[10px] font-bold tracking-wide uppercase flex-shrink-0 hover:bg-emerald-500/25 transition-colors"
                          >
                            {/^Pago mínimo/i.test(tx.description)
                              ? "Pago Mínimo TC"
                              : /^Pago deuda total/i.test(tx.description)
                                ? "Deuda Total TC"
                                : /^Abono/i.test(tx.description)
                                  ? "Abono TC"
                                  : "Pago Tarjeta"}
                          </Link>
                        )}
                        {tx.is_installment && tx.installment_count > 1 && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/25 text-amber-700 dark:text-[#D4AF37] text-[10px] font-bold tracking-wide uppercase flex-shrink-0">
                            {tx.installment_count} cuotas
                          </span>
                        )}
                        {tx.is_four_per_thousand_applied && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/25 text-amber-700 dark:text-[#D4AF37] text-[10px] font-bold tracking-wide uppercase flex-shrink-0">
                            4X1000
                          </span>
                        )}
                      </div>

                      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-0.5 sm:gap-2 text-xs text-slate-500 dark:text-[#94A3B8] mt-1 sm:mt-0.5">
                        <span>{tx.transaction_date}</span>
                        <span className="hidden sm:inline">•</span>
                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
                          {visibleCategories.length > 0 ? (
                            <>
                              {visibleCategories.map((cat, idx) => (
                                <span
                                  key={`${tx.id}-${cat.id}`}
                                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium max-w-full break-words ${
                                    idx === 0 && txCategoriesList.length > 1
                                      ? "bg-amber-500/10 text-amber-800 dark:text-[#D4AF37] border border-amber-500/25"
                                      : "bg-slate-100 dark:bg-white/[0.08] text-slate-700 dark:text-[#E2E8F0] border border-slate-200/70 dark:border-white/[0.08]"
                                  }`}
                                >
                                  {cat.name}
                                </span>
                              ))}
                              {hiddenCategoriesCount > 0 && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-200/80 dark:bg-white/[0.12] text-slate-700 dark:text-[#CBD5E1]">
                                  +{hiddenCategoriesCount}
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-slate-700 dark:text-[#F8FAFC] font-medium">
                              Sin categoría
                            </span>
                          )}
                          <span>•</span>
                          <span className="flex items-center gap-1 text-slate-500 dark:text-[#94A3B8] min-w-0 break-words">
                            {isTransfer ? (
                              <ArrowLeftRight className="w-3 h-3 text-sky-600 dark:text-sky-400 flex-shrink-0" />
                            ) : isCredit ? (
                              <CreditCard className="w-3 h-3 flex-shrink-0" />
                            ) : (
                              <Wallet className="w-3 h-3 flex-shrink-0" />
                            )}
                            <span>
                              {isTransfer
                                ? `${account?.name || "Origen"} → ${destinationAccount?.name || "Destino"}`
                                : account?.name || "Cuenta desconocida"}
                            </span>
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3 pt-2.5 sm:pt-0 border-t border-slate-100 dark:border-white/[0.06] sm:border-t-0 flex-shrink-0">
                    <div className="text-left sm:text-right">
                      <div
                        className={`text-base sm:text-lg font-heading font-extrabold tracking-tight ${
                          isIncome
                            ? "text-[#10B981]"
                            : isTransfer
                              ? "text-sky-600 dark:text-sky-400"
                              : "text-slate-900 dark:text-[#F8FAFC]"
                        }`}
                      >
                        {isIncome ? "+" : isTransfer ? "" : "-"}
                        {formatMoneyCOP(tx.amount)}
                      </div>
                      {tx.is_four_per_thousand_applied && tx.four_per_thousand_amount ? (
                        <span className="text-[11px] text-slate-500 dark:text-[#94A3B8] block">
                          Base: {formatMoneyCOP(Math.max(0, tx.amount - tx.four_per_thousand_amount))} · 4x1000: {formatMoneyCOP(tx.four_per_thousand_amount)}
                        </span>
                      ) : tx.is_installment && tx.installment_count > 1 ? (
                        <span className="text-[11px] text-slate-500 dark:text-[#94A3B8] block">
                          Diferido mensual
                        </span>
                      ) : /^(Pago mínimo|Pago total del mes|Pago deuda total|Abono a tarjeta|Pago extracto)/i.test(
                          tx.description
                        ) && tx.notes ? (
                        <span className="text-[11px] text-slate-500 dark:text-[#94A3B8] block truncate max-w-[200px] sm:max-w-[220px]">
                          {tx.notes}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-1 sm:border-l border-slate-200 dark:border-white/[0.08] sm:pl-3">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setViewingTransaction(tx)}
                        title="Ver detalle de transacción"
                        className="h-8 w-8 p-0 text-amber-600 hover:text-amber-700 dark:text-[#D4AF37] dark:hover:text-amber-300 hover:bg-amber-500/10 rounded-lg"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span className="sr-only">Ver detalle</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditingTransaction(tx)}
                        title="Editar transacción"
                        className="h-8 w-8 p-0 text-slate-400 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/[0.05] rounded-lg"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span className="sr-only">Editar</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeletingTransaction(tx)}
                        title="Eliminar transacción"
                        className="h-8 w-8 p-0 text-[#F43F5E] hover:text-rose-600 dark:hover:text-rose-300 hover:bg-[#F43F5E]/10 rounded-lg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="sr-only">Eliminar</span>
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Modal Flotante de Detalles (Solo Lectura) */}
      <TransactionDetailsDialog
        transaction={viewingTransaction}
        account={viewingTransaction ? accountsMap.get(viewingTransaction.account_id) : undefined}
        destinationAccount={
          viewingTransaction?.destination_account_id
            ? accountsMap.get(viewingTransaction.destination_account_id)
            : undefined
        }
        category={viewingTransaction ? categoriesMap.get(viewingTransaction.category_id) : undefined}
        categories={
          viewingTransaction
            ? viewingTransaction.categories && viewingTransaction.categories.length > 0
              ? viewingTransaction.categories
              : viewingTransaction.category_ids && viewingTransaction.category_ids.length > 0
                ? viewingTransaction.category_ids
                    .map((cid) => categoriesMap.get(cid))
                    .filter((c): c is CategoryRow => Boolean(c))
                : categoriesMap.get(viewingTransaction.category_id)
                  ? [categoriesMap.get(viewingTransaction.category_id)!]
                  : []
            : undefined
        }
        onClose={() => setViewingTransaction(null)}
      />

      {/* Modal de Edición de Transacción */}
      <Dialog
        open={Boolean(editingTransaction)}
        onOpenChange={(open) => !open && setEditingTransaction(null)}
      >
        <DialogContent
          centered
          className="bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-white/[0.08] text-slate-900 dark:text-[#F8FAFC] shadow-2xl"
        >
          <DialogHeader className="shrink-0 text-left px-4 pt-5 pb-3.5 pr-12 sm:px-6 border-b border-slate-200/80 dark:border-white/[0.08]">
            <DialogTitle className="text-xl font-heading font-bold text-slate-900 dark:text-[#F8FAFC]">Editar Transacción</DialogTitle>
            <DialogDescription className="text-sm text-slate-600 dark:text-[#CBD5E1]">
              Modifica los detalles del movimiento. Los saldos de las cuentas se recalcularán automáticamente.
            </DialogDescription>
          </DialogHeader>
          {editingTransaction && (
            <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain touch-scroll no-scrollbar modal-focus-subtle px-4 py-4 sm:px-6">
              <TransactionForm
                accounts={accounts}
                categories={categories}
                initialData={editingTransaction}
                onSuccess={handleTransactionUpdated}
                onCancel={() => setEditingTransaction(null)}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Diálogo de Confirmación de Eliminación */}
      <ConfirmDeleteDialog
        open={Boolean(deletingTransaction)}
        onOpenChange={(open) => !open && setDeletingTransaction(null)}
        title="¿Eliminar esta transacción?"
        description={`¿Estás seguro de eliminar "${deletingTransaction?.description}" por ${formatMoneyCOP(
          deletingTransaction?.amount || 0
        )}? El saldo de la cuenta se ajustará automáticamente.`}
        onConfirm={handleConfirmDelete}
        isDeleting={isDeleting}
      />
    </div>
  );
}
