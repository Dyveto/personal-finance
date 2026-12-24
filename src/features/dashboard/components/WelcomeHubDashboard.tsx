"use client";

import React, { useState, useEffect, useCallback, useTransition } from "react";
import Link from "next/link";
import {
  SlidersHorizontal,
  PlusCircle,
  AlertCircle,
  Save,
  Eye,
  EyeOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  AccountRow,
  TransactionRow,
  CategoryRow,
  CreditCardStatementRow,
} from "@/types/database.types";
import {
  DEFAULT_DASHBOARD_WIDGET_ORDER,
  DashboardLayoutSchema,
  reconcileDashboardLayout,
  type DashboardLayoutConfig,
} from "@/lib/validations/finance";

const LAYOUT_CACHE_PREFIX = "pfs_dashboard_layout_v2_";

function getLayoutCacheKey(userId: string | null | undefined): string | null {
  return userId ? `${LAYOUT_CACHE_PREFIX}${userId}` : null;
}

function readCachedLayout(cacheKey: string | null): DashboardLayoutConfig | null {
  if (!cacheKey || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(cacheKey);
    if (!raw) return null;
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = DashboardLayoutSchema.safeParse(parsedJson);
    if (!parsed.success) return null;
    return reconcileDashboardLayout(parsed.data);
  } catch {
    return null;
  }
}

function writeCachedLayout(cacheKey: string | null, layout: DashboardLayoutConfig): void {
  if (!cacheKey || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(cacheKey, JSON.stringify(layout));
  } catch {
    // Silencioso si localStorage está bloqueado o lleno (Safari modo privado)
  }
}
import { saveDashboardLayout } from "@/features/dashboard/actions/dashboard-actions";
import {
  FinancialCharts,
  type MonthlyFlowItem,
  type CategoryExpenseItem,
} from "@/features/dashboard/components/FinancialCharts";
import { InstallmentProjectionsCard } from "@/features/dashboard/components/InstallmentProjectionsCard";
import type { ProjectedInstallment } from "@/lib/finance/projections";
import { DashboardKpiWidget } from "@/features/dashboard/components/widgets/DashboardKpiWidget";
import { DashboardMetricsSummary } from "@/features/dashboard/components/widgets/DashboardMetricsSummary";
import { LoansDialog } from "@/features/loans/components/LoansDialog";
import type { LoanWithSummary } from "@/features/loans/actions/loan-actions";
import type { DashboardFinancialMetrics } from "@/lib/finance/loans-and-metrics";
import { DashboardActiveAccounts } from "@/features/dashboard/components/widgets/DashboardActiveAccounts";
import { DashboardRecentTransactions } from "@/features/dashboard/components/widgets/DashboardRecentTransactions";
import { WidgetWrapper } from "@/features/dashboard/components/widgets/WidgetWrapper";
import { WelcomeHubBanner } from "@/features/dashboard/components/WelcomeHubBanner";
import {
  WelcomeHubManagerModal,
  WIDGET_METADATA,
} from "@/features/dashboard/components/WelcomeHubManagerModal";

interface WelcomeHubDashboardProps {
  userId?: string | null;
  accounts: AccountRow[];
  transactions: TransactionRow[];
  categories: CategoryRow[];
  statements: CreditCardStatementRow[];
  initialLayout?: DashboardLayoutConfig | null;
  layoutLoadError?: boolean;
  loans?: LoanWithSummary[];
  pocketsSummary?: {
    totalAllocated: string;
    freeAvailable: string;
    activePocketsCount: number;
  };
  dashboardMetrics?: DashboardFinancialMetrics;
  authRequired?: boolean;
  availableMoney: string;
  creditDebt: string;
  totalCreditLimit: string;
  monthlyData: MonthlyFlowItem[];
  categoryData: CategoryExpenseItem[];
  allProjections: ProjectedInstallment[];
}

export function WelcomeHubDashboard({
  userId = null,
  accounts,
  transactions,
  categories,
  statements,
  initialLayout,
  layoutLoadError = false,
  loans = [],
  pocketsSummary,
  dashboardMetrics,
  authRequired,
  availableMoney,
  creditDebt,
  totalCreditLimit,
  monthlyData,
  categoryData,
  allProjections,
}: WelcomeHubDashboardProps) {
  const [isLoansOpen, setIsLoansOpen] = useState(false);
  const cacheKey = getLayoutCacheKey(userId);

  // Reconciliación inicial estricta (regla anti-reaparición de secciones ocultas)
  const reconciledInitial = reconcileDashboardLayout(initialLayout);

  // Estado del layout
  const [widgetOrder, setWidgetOrder] = useState<string[]>(reconciledInitial.widget_order);
  const [visibleWidgets, setVisibleWidgets] = useState<string[]>(reconciledInitial.visible_widgets);
  const [hiddenWidgets, setHiddenWidgets] = useState<string[]>(reconciledInitial.hidden_widgets);
  const [collapsedWidgets, setCollapsedWidgets] = useState<string[]>(
    reconciledInitial.collapsed_widgets
  );

  // Snapshot de estado guardado para rollback ante cancelación
  const [savedSnapshot, setSavedSnapshot] = useState<DashboardLayoutConfig>(reconciledInitial);
  const [lastPendingLayout, setLastPendingLayout] = useState<DashboardLayoutConfig | null>(null);

  // Estados de interfaz y feedback
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [isManagerModalOpen, setIsManagerModalOpen] = useState<boolean>(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Sincronizar caché local por user_id para evitar parpadeo y proteger ante fallos de lectura DB
  useEffect(() => {
    if (!cacheKey) return;

    if (layoutLoadError || !initialLayout) {
      const cached = readCachedLayout(cacheKey);
      if (cached) {
        setWidgetOrder(cached.widget_order);
        setVisibleWidgets(cached.visible_widgets);
        setHiddenWidgets(cached.hidden_widgets);
        setCollapsedWidgets(cached.collapsed_widgets);
        setSavedSnapshot(cached);
      } else if (layoutLoadError) {
        setErrorMessage(
          "No se pudieron cargar tus preferencias guardadas desde la nube. Intenta recargar en unos segundos."
        );
      }
      return;
    }

    const synced = reconcileDashboardLayout(initialLayout);
    writeCachedLayout(cacheKey, synced);
  }, [cacheKey, initialLayout, layoutLoadError]);

  // Drag and drop states
  const [draggedWidgetId, setDraggedWidgetId] = useState<string | null>(null);
  const [dragOverWidgetId, setDragOverWidgetId] = useState<string | null>(null);

  const [isPending, startTransition] = useTransition();

  const paymentAccounts = accounts.filter(
    (a) => a.account_type === "cash" || a.account_type === "bank"
  );
  const creditCards = accounts.filter(
    (a) => a.account_type === "credit_card"
  );

  // Persistir inmediatamente en caché local + Supabase sin revertir la UI si falla el upsert
  const persistLayout = useCallback(
    (nextLayout: DashboardLayoutConfig, exitEditing = false) => {
      const normalized = reconcileDashboardLayout(nextLayout);
      setWidgetOrder(normalized.widget_order);
      setVisibleWidgets(normalized.visible_widgets);
      setHiddenWidgets(normalized.hidden_widgets);
      setCollapsedWidgets(normalized.collapsed_widgets);
      writeCachedLayout(cacheKey, normalized);
      setErrorMessage(null);
      setLastPendingLayout(normalized);

      if (authRequired) return;

      startTransition(async () => {
        try {
          const result = await saveDashboardLayout(normalized);
          if (result && typeof result === "object" && "success" in result && result.success) {
            setSavedSnapshot(result.data);
            writeCachedLayout(cacheKey, result.data);
            setLastPendingLayout(null);
            if (exitEditing) {
              setSaveFeedback("¡Diseño del Dashboard guardado exitosamente!");
              setIsEditing(false);
              setTimeout(() => {
                setSaveFeedback(null);
              }, 4000);
            }
          } else {
            const msg =
              result && typeof result === "object" && "error" in result && typeof result.error === "string"
                ? result.error
                : "No se pudo sincronizar la personalización con la nube. Tus cambios siguen visibles en este dispositivo.";
            setErrorMessage(msg);
          }
        } catch {
          setErrorMessage(
            "Sin conexión para guardar en la nube. Tus cambios siguen guardados en este dispositivo."
          );
        }
      });
    },
    [authRequired, cacheKey]
  );

  // Reordenar mediante flechas (guardado inmediato)
  const handleMoveWidget = (id: string, direction: "up" | "down") => {
    const index = widgetOrder.indexOf(id);
    if (index === -1) return;
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= widgetOrder.length) return;

    const newOrder = [...widgetOrder];
    const temp = newOrder[index];
    newOrder[index] = newOrder[targetIndex];
    newOrder[targetIndex] = temp;

    persistLayout({
      widget_order: newOrder,
      visible_widgets: visibleWidgets,
      hidden_widgets: hiddenWidgets,
      collapsed_widgets: collapsedWidgets,
    });
  };

  // Reordenar mediante Drag and Drop HTML5 nativo
  const handleDragStart = (id: string) => {
    setDraggedWidgetId(id);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, id: string) => {
    e.preventDefault();
    if (draggedWidgetId && draggedWidgetId !== id) {
      setDragOverWidgetId(id);
    }
  };

  const handleDragLeave = (id: string) => {
    if (dragOverWidgetId === id) {
      setDragOverWidgetId(null);
    }
  };

  const handleDrop = (targetId: string) => {
    if (!draggedWidgetId || draggedWidgetId === targetId) {
      setDraggedWidgetId(null);
      setDragOverWidgetId(null);
      return;
    }

    const fromIndex = widgetOrder.indexOf(draggedWidgetId);
    const toIndex = widgetOrder.indexOf(targetId);
    if (fromIndex !== -1 && toIndex !== -1) {
      const updated = [...widgetOrder];
      const [movedItem] = updated.splice(fromIndex, 1);
      updated.splice(toIndex, 0, movedItem);
      persistLayout({
        widget_order: updated,
        visible_widgets: visibleWidgets,
        hidden_widgets: hiddenWidgets,
        collapsed_widgets: collapsedWidgets,
      });
    }

    setDraggedWidgetId(null);
    setDragOverWidgetId(null);
  };

  const handleDragEnd = () => {
    setDraggedWidgetId(null);
    setDragOverWidgetId(null);
  };

  // Alternar visibilidad de un widget (guardado inmediato con regla anti-reaparición)
  const handleToggleVisibility = (id: string) => {
    const isCurrentlyVisible = visibleWidgets.includes(id);
    const nextVisible = isCurrentlyVisible
      ? visibleWidgets.filter((item) => item !== id)
      : Array.from(new Set([...visibleWidgets, id]));
    const nextHidden = isCurrentlyVisible
      ? Array.from(new Set([...hiddenWidgets, id]))
      : hiddenWidgets.filter((item) => item !== id);

    persistLayout({
      widget_order: widgetOrder,
      visible_widgets: nextVisible,
      hidden_widgets: nextHidden,
      collapsed_widgets: collapsedWidgets,
    });
  };

  // Mostrar todos los widgets (guardado inmediato)
  const handleShowAll = () => {
    persistLayout({
      widget_order: widgetOrder,
      visible_widgets: [...widgetOrder],
      hidden_widgets: [],
      collapsed_widgets: collapsedWidgets,
    });
  };

  // Restablecer valores predeterminados (guardado inmediato)
  const handleResetToDefaults = () => {
    persistLayout({
      widget_order: [...DEFAULT_DASHBOARD_WIDGET_ORDER],
      visible_widgets: [...DEFAULT_DASHBOARD_WIDGET_ORDER],
      hidden_widgets: [],
      collapsed_widgets: [],
    });
  };

  // Cancelar edición y revertir al último snapshot confirmado en DB
  const handleCancel = () => {
    setWidgetOrder(savedSnapshot.widget_order);
    setVisibleWidgets(savedSnapshot.visible_widgets);
    setHiddenWidgets(savedSnapshot.hidden_widgets);
    setCollapsedWidgets(savedSnapshot.collapsed_widgets);
    writeCachedLayout(cacheKey, savedSnapshot);
    setLastPendingLayout(null);
    setIsEditing(false);
    setErrorMessage(null);
  };

  // Guardar configuración y cerrar modo edición
  const handleSave = () => {
    persistLayout(
      {
        widget_order: widgetOrder,
        visible_widgets: visibleWidgets,
        hidden_widgets: hiddenWidgets,
        collapsed_widgets: collapsedWidgets,
      },
      true
    );
  };

  // Renderizar componente específico según ID
  const renderWidgetContent = (id: string) => {
    switch (id) {
      case "kpi_summary":
        return (
          <DashboardKpiWidget
            availableMoney={availableMoney}
            creditDebt={creditDebt}
            totalCreditLimit={totalCreditLimit}
          />
        );
      case "period_metrics":
        return dashboardMetrics ? (
          <DashboardMetricsSummary
            metrics={dashboardMetrics}
            pocketsSummary={pocketsSummary}
            onOpenLoans={() => setIsLoansOpen(true)}
            section="metrics"
          />
        ) : null;
      case "period_records":
        return dashboardMetrics ? (
          <DashboardMetricsSummary
            metrics={dashboardMetrics}
            pocketsSummary={pocketsSummary}
            section="records"
          />
        ) : null;
      case "pockets_summary":
        return dashboardMetrics && pocketsSummary ? (
          <DashboardMetricsSummary
            metrics={dashboardMetrics}
            pocketsSummary={pocketsSummary}
            section="pockets"
          />
        ) : null;
      case "financial_charts":
        return (
          <FinancialCharts
            monthlyData={monthlyData}
            categoryData={categoryData}
            transactions={transactions}
            categories={categories}
          />
        );
      case "installment_projections":
        return (
          <InstallmentProjectionsCard
            projections={allProjections}
            paymentAccounts={paymentAccounts}
            statements={statements}
            creditCards={creditCards}
          />
        );
      case "active_accounts":
        return <DashboardActiveAccounts accounts={accounts} />;
      case "recent_transactions":
        return <DashboardRecentTransactions transactions={transactions} />;
      default:
        return null;
    }
  };

  const availableWidgetOrder = widgetOrder.filter((id) => {
    if ((id === "period_metrics" || id === "period_records") && !dashboardMetrics) {
      return false;
    }
    if (id === "pockets_summary" && (!dashboardMetrics || !pocketsSummary)) {
      return false;
    }
    return true;
  });
  const hiddenWidgetIds = availableWidgetOrder.filter(
    (id) => !visibleWidgets.includes(id)
  );
  const visibleCount = availableWidgetOrder.length - hiddenWidgetIds.length;
  const totalCount = availableWidgetOrder.length;

  return (
    <div className="space-y-8 relative w-full max-w-full min-w-0 overflow-x-clip pb-[calc(6rem+env(safe-area-inset-bottom))]">
      {/* Cabecera del Dashboard con disparador de Modo Edición */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl md:text-3xl font-heading font-bold text-slate-900 dark:text-[#F8FAFC] tracking-tight">
            Resumen Financiero
          </h2>
          <p className="text-sm text-slate-500 dark:text-[#94A3B8] mt-1">
            Control de cuentas, tarjetas de crédito, proyecciones y Welcome Hub modular.
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2.5">
          {/* Botón Personalizar Dashboard */}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (isEditing) {
                handleCancel();
              } else {
                setIsEditing(true);
              }
            }}
            className={cn(
              "border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] text-slate-800 dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-[#1a233a] rounded-xl transition-all flex items-center gap-1.5",
              isEditing && "border-amber-500 dark:border-[#D4AF37] text-amber-700 dark:text-[#D4AF37] bg-amber-500/10 shadow-[0_0_15px_rgba(217,119,6,0.2)]"
            )}
          >
            <SlidersHorizontal className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />
            <span>{isEditing ? "Salir de Edición" : "Personalizar Dashboard"}</span>
          </Button>

          <Link href="/transactions">
            <Button className="bg-amber-600 hover:bg-amber-700 text-white dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 dark:font-bold shadow-[0_0_15px_rgba(217,119,6,0.3)] dark:shadow-[0_0_15px_rgba(212,175,55,0.3)] rounded-xl flex items-center gap-1.5 transition-all">
              <PlusCircle className="w-4 h-4" />
              <span>Nueva Transacción</span>
            </Button>
          </Link>

          <Link href="/accounts">
            <Button
              variant="outline"
              className="border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] text-slate-800 dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-[#1a233a] rounded-xl transition-all"
            >
              Gestionar Cuentas
            </Button>
          </Link>
        </div>
      </div>

      {/* Alerta de sesión no iniciada (si corresponde) */}
      {authRequired && (
        <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-500 dark:text-amber-400 mt-0.5 flex-shrink-0" />
          <div className="text-sm">
            <p className="font-semibold text-amber-900 dark:text-amber-200">
              Modo Invitado / Sesión requerida
            </p>
            <p className="text-amber-800 dark:text-amber-300/90 mt-0.5">
              Inicia sesión con Supabase Auth para guardar tu diseño del Dashboard en la nube y acceder a tus cuentas reales.
            </p>
          </div>
        </div>
      )}

      {/* Banner de feedback de error recuperable (sin revertir silenciosamente la UI) */}
      {errorMessage && (
        <div className="p-4 rounded-xl border border-[#F43F5E]/40 bg-[#F43F5E]/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-[#F43F5E]">
          <span className="min-w-0 break-words">{errorMessage}</span>
          <div className="flex items-center gap-2 flex-shrink-0">
            {lastPendingLayout && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isPending}
                onClick={() => persistLayout(lastPendingLayout)}
                className="text-xs border-[#F43F5E]/40 text-[#F43F5E] hover:bg-[#F43F5E]/10 rounded-xl"
              >
                Reintentar
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setErrorMessage(null)}
              className="text-xs text-[#F43F5E] hover:bg-[#F43F5E]/10 rounded-xl"
            >
              Cerrar
            </Button>
          </div>
        </div>
      )}

      {/* Banner de Modo Edición PS5 Welcome Hub */}
      {isEditing && (
        <WelcomeHubBanner
          visibleCount={visibleCount}
          totalCount={totalCount}
          isSaving={isPending}
          saveFeedback={saveFeedback}
          onOpenManager={() => setIsManagerModalOpen(true)}
          onReset={handleResetToDefaults}
          onCancel={handleCancel}
          onSave={handleSave}
        />
      )}

      {/* Sección visible de Ocultos en modo Editar para restaurar bloques fácilmente */}
      {isEditing && hiddenWidgetIds.length > 0 && (
        <section
          aria-label="Secciones ocultas del Dashboard"
          className="p-4 rounded-2xl border border-amber-500/35 bg-amber-500/[0.08] space-y-3 min-w-0"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-sm font-heading font-bold text-amber-800 dark:text-[#D4AF37]">
              <EyeOff className="w-4 h-4 flex-shrink-0" />
              <span>Ocultos ({hiddenWidgetIds.length})</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleShowAll}
              className="h-8 px-3 rounded-xl text-xs font-semibold border-amber-500/40 bg-white dark:bg-[#0B0F19] text-amber-800 dark:text-[#D4AF37] hover:bg-amber-500/10"
            >
              Mostrar todos
            </Button>
          </div>
          <div className="flex flex-wrap gap-2 min-w-0">
            {hiddenWidgetIds.map((id) => {
              const meta = WIDGET_METADATA[id];
              return (
                <button
                  key={`edit-hidden-${id}`}
                  type="button"
                  onClick={() => handleToggleVisibility(id)}
                  className="inline-flex items-center gap-2 max-w-full px-3 py-2 rounded-xl text-xs font-medium bg-white dark:bg-[#131B2E] border border-amber-500/30 text-slate-800 dark:text-[#F8FAFC] hover:border-amber-500 transition-colors"
                >
                  <Eye className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37] flex-shrink-0" />
                  <span className="truncate">{meta?.name ?? id}</span>
                  <span className="font-semibold text-amber-700 dark:text-[#D4AF37] flex-shrink-0">
                    Restaurar
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <LoansDialog
        open={isLoansOpen}
        onClose={() => setIsLoansOpen(false)}
        accounts={accounts}
        initialLoans={loans}
      />

      {/* Secciones Reordenables del Dashboard */}
      <div className="space-y-6">
        {availableWidgetOrder.map((id, index) => {
          const meta = WIDGET_METADATA[id] || {
            id,
            name: id,
            description: "",
            icon: "wallet",
          };
          const isVisible = visibleWidgets.includes(id);
          const isFirst = index === 0;
          const isLast = index === availableWidgetOrder.length - 1;
          const isDragging = draggedWidgetId === id;
          const isDragOver = dragOverWidgetId === id;

          return (
            <WidgetWrapper
              key={id}
              id={id}
              title={meta.name}
              position={index + 1}
              isFirst={isFirst}
              isLast={isLast}
              isVisible={isVisible}
              isEditing={isEditing}
              isDragging={isDragging}
              isDragOver={isDragOver}
              onMoveUp={() => handleMoveWidget(id, "up")}
              onMoveDown={() => handleMoveWidget(id, "down")}
              onToggleVisibility={() => handleToggleVisibility(id)}
              onDragStart={() => handleDragStart(id)}
              onDragOver={(e) => handleDragOver(e, id)}
              onDragLeave={() => handleDragLeave(id)}
              onDrop={() => handleDrop(id)}
              onDragEnd={handleDragEnd}
            >
              {renderWidgetContent(id)}
            </WidgetWrapper>
          );
        })}
      </div>

      {/* Botón Flotante Dinámico en la esquina inferior derecha */}
      <div className="fixed bottom-[max(1.5rem,env(safe-area-inset-bottom))] right-[max(1.5rem,env(safe-area-inset-right))] z-40">
        {isEditing ? (
          <Button
            type="button"
            disabled={isPending}
            onClick={handleSave}
            className="rounded-full px-5 py-3 bg-amber-600 hover:bg-amber-700 text-white dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 font-bold text-xs shadow-[0_0_25px_rgba(217,119,6,0.5)] flex items-center gap-2 transition-all hover:scale-105 active:scale-95"
          >
            {isPending ? (
              <span className="flex items-center gap-1.5">
                <span className="w-3.5 h-3.5 rounded-full border-2 border-white/30 border-t-white animate-spin" />
                Guardando...
              </span>
            ) : (
              <>
                <Save className="w-4 h-4" />
                <span>Guardar Diseño</span>
              </>
            )}
          </Button>
        ) : (
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="bg-white/90 dark:bg-[#131B2E]/90 hover:bg-slate-50 dark:hover:bg-[#1A233D] text-slate-800 dark:text-[#F8FAFC] border border-slate-200 dark:border-amber-500/50 shadow-[0_0_20px_rgba(217,119,6,0.25)] rounded-full px-4 py-2.5 flex items-center gap-2 backdrop-blur-md transition-all group hover:scale-105"
            title="Personalizar orden y visibilidad del Dashboard"
          >
            <SlidersHorizontal className="w-4 h-4 text-amber-600 dark:text-[#D4AF37] group-hover:rotate-45 transition-transform" />
            <span className="text-xs font-heading font-semibold">Personalizar</span>
          </button>
        )}
      </div>

      {/* Modal de Administración de Widgets */}
      <WelcomeHubManagerModal
        open={isManagerModalOpen}
        onOpenChange={setIsManagerModalOpen}
        widgetOrder={widgetOrder}
        visibleWidgets={visibleWidgets}
        onMoveWidget={handleMoveWidget}
        onToggleVisibility={handleToggleVisibility}
        onShowAll={handleShowAll}
        onResetDefaults={handleResetToDefaults}
      />
    </div>
  );
}
