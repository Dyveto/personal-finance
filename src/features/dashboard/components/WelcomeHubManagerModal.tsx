"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  ChevronUp,
  ChevronDown,
  Layers,
  RotateCcw,
  Check,
  Wallet,
  BarChart3,
  CalendarClock,
  CreditCard,
  Clock,
  CalendarDays,
  Trophy,
  PiggyBank,
  Eye,
  EyeOff,
} from "lucide-react";

export interface WidgetMeta {
  id: string;
  name: string;
  description: string;
  icon:
    | "wallet"
    | "bar-chart"
    | "calendar"
    | "credit-card"
    | "clock"
    | "metrics"
    | "trophy"
    | "piggy-bank";
}

export const WIDGET_METADATA: Record<string, WidgetMeta> = {
  kpi_summary: {
    id: "kpi_summary",
    name: "Métricas Principales (KPIs)",
    description: "Dinero disponible, deuda total en tarjetas y cupo crediticio consolidado",
    icon: "wallet",
  },
  period_metrics: {
    id: "period_metrics",
    name: "Métricas del Período y Préstamos",
    description: "Te quedó, Te deben (préstamos) y gastos reembolsables",
    icon: "metrics",
  },
  period_records: {
    id: "period_records",
    name: "Récords del Período",
    description: "Gasto más grande, día más caro, días sin gastar y gasto promedio",
    icon: "trophy",
  },
  pockets_summary: {
    id: "pockets_summary",
    name: "Bolsillos en Cuentas",
    description: "Resumen de dinero apartado y disponible libre sin duplicar patrimonio",
    icon: "piggy-bank",
  },
  financial_charts: {
    id: "financial_charts",
    name: "Gráficos Financieros Interactivos",
    description: "Flujo de ingresos vs. gastos con filtros temporales y porcentaje por categorías",
    icon: "bar-chart",
  },
  installment_projections: {
    id: "installment_projections",
    name: "Proyecciones y Extractos",
    description: "Cuotas diferidas a futuro y control de pagos mensuales de tarjetas",
    icon: "calendar",
  },
  active_accounts: {
    id: "active_accounts",
    name: "Cuentas y Tarjetas Activas",
    description: "Saldos bancarios, efectivo y límites de crédito por entidad",
    icon: "credit-card",
  },
  recent_transactions: {
    id: "recent_transactions",
    name: "Transacciones Recientes",
    description: "Historial de los últimos movimientos de ingresos, gastos y cuotas",
    icon: "clock",
  },
};

function renderWidgetIcon(icon: WidgetMeta["icon"]) {
  switch (icon) {
    case "wallet":
      return <Wallet className="w-4 h-4 text-[#10B981]" />;
    case "metrics":
      return <CalendarDays className="w-4 h-4 text-sky-600 dark:text-sky-400" />;
    case "trophy":
      return <Trophy className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />;
    case "piggy-bank":
      return <PiggyBank className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />;
    case "bar-chart":
      return <BarChart3 className="w-4 h-4 text-amber-600 dark:text-[#D4AF37]" />;
    case "calendar":
      return <CalendarClock className="w-4 h-4 text-[#EC4899]" />;
    case "credit-card":
      return <CreditCard className="w-4 h-4 text-[#F43F5E]" />;
    case "clock":
      return <Clock className="w-4 h-4 text-[#06B6D4]" />;
  }
}

interface WelcomeHubManagerModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  widgetOrder: string[];
  visibleWidgets: string[];
  onMoveWidget: (id: string, direction: "up" | "down") => void;
  onToggleVisibility: (id: string) => void;
  onShowAll: () => void;
  onResetDefaults: () => void;
}

export function WelcomeHubManagerModal({
  open,
  onOpenChange,
  widgetOrder,
  visibleWidgets,
  onMoveWidget,
  onToggleVisibility,
  onShowAll,
  onResetDefaults,
}: WelcomeHubManagerModalProps) {
  const visibleSet = new Set(visibleWidgets);
  const hiddenIds = widgetOrder.filter((id) => !visibleSet.has(id));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="left-0 right-0 translate-x-0 mx-3 sm:left-[50%] sm:right-auto sm:translate-x-[-50%] sm:mx-auto w-auto max-w-[calc(100vw-max(1.5rem,env(safe-area-inset-left))-max(1.5rem,env(safe-area-inset-right)))] sm:w-full sm:max-w-xl max-h-[calc(100dvh-max(1.5rem,env(safe-area-inset-top))-max(1.5rem,env(safe-area-inset-bottom)))] overflow-y-auto overflow-x-hidden touch-scroll box-border bg-white dark:bg-[#131B2E] border-slate-200 dark:border-white/[0.08] text-slate-900 dark:text-[#F8FAFC] rounded-2xl shadow-2xl p-4 sm:p-6">
        <DialogHeader className="text-left pr-7 min-w-0">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-[#D4AF37] flex-shrink-0">
              <Layers className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-base sm:text-lg font-heading font-bold text-slate-900 dark:text-[#F8FAFC] break-words leading-snug">
                Gestionar Secciones del Dashboard
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-500 dark:text-[#94A3B8] mt-0.5 break-words">
                Personaliza qué secciones ver y en qué orden según tus prioridades financieras.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Lista de Secciones Ordenadas */}
        <div className="divide-y divide-slate-100 dark:divide-white/[0.06] my-2 w-full max-w-full min-w-0 overflow-x-hidden">
          {widgetOrder.map((id, index) => {
            const meta = WIDGET_METADATA[id] || {
              id,
              name: id,
              description: "Sección modular del dashboard",
              icon: "wallet",
            };
            const isVisible = visibleSet.has(id);
            const isFirst = index === 0;
            const isLast = index === widgetOrder.length - 1;

            return (
              <div
                key={id}
                className="py-3 px-2 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 w-full max-w-full min-w-0 transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.02]"
              >
                <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
                  <span className="w-6 h-6 rounded-full bg-slate-100 dark:bg-white/[0.08] text-slate-600 dark:text-[#94A3B8] text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5 sm:mt-0">
                    {index + 1}
                  </span>

                  <div className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-white/[0.05] border border-slate-200 dark:border-white/[0.08] flex items-center justify-center flex-shrink-0">
                    {renderWidgetIcon(meta.icon)}
                  </div>

                  <div className="min-w-0 flex-1">
                    <h4 className="text-sm font-heading font-semibold text-slate-900 dark:text-[#F8FAFC] break-words leading-snug">
                      {meta.name}
                    </h4>
                    <p className="text-xs text-slate-500 dark:text-[#94A3B8] break-words leading-snug mt-0.5">
                      {meta.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 flex-shrink-0 pl-8 sm:pl-0">
                  {/* Flechas de ordenamiento */}
                  <div className="flex items-center">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={isFirst}
                      onClick={() => onMoveWidget(id, "up")}
                      className="h-8 w-8 text-slate-400 hover:text-amber-600 dark:hover:text-[#D4AF37] disabled:opacity-20"
                      title="Subir posición"
                      aria-label={`Subir ${meta.name}`}
                    >
                      <ChevronUp className="w-4 h-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={isLast}
                      onClick={() => onMoveWidget(id, "down")}
                      className="h-8 w-8 text-slate-400 hover:text-amber-600 dark:hover:text-[#D4AF37] disabled:opacity-20"
                      title="Bajar posición"
                      aria-label={`Bajar ${meta.name}`}
                    >
                      <ChevronDown className="w-4 h-4" />
                    </Button>
                  </div>

                  {/* Switch de visibilidad */}
                  <div className="flex items-center gap-2 pl-2 border-l border-slate-200 dark:border-white/[0.08]">
                    <Switch
                      checked={isVisible}
                      onCheckedChange={() => onToggleVisibility(id)}
                      title={isVisible ? "Visible en Dashboard" : "Oculto en Dashboard"}
                      aria-label={isVisible ? `Ocultar ${meta.name}` : `Mostrar ${meta.name}`}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Sección explícita de Ocultos */}
        {hiddenIds.length > 0 && (
          <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 space-y-2 w-full max-w-full min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-[#D4AF37]">
              <EyeOff className="w-3.5 h-3.5 flex-shrink-0" />
              <span>Secciones ocultas ({hiddenIds.length})</span>
            </div>
            <div className="flex flex-wrap gap-2 min-w-0">
              {hiddenIds.map((id) => {
                const meta = WIDGET_METADATA[id];
                return (
                  <button
                    key={`hidden-${id}`}
                    type="button"
                    onClick={() => onToggleVisibility(id)}
                    className="inline-flex items-center gap-1.5 max-w-full px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-[#0B0F19] border border-amber-500/30 text-slate-800 dark:text-[#F8FAFC] hover:border-amber-500 transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5 text-amber-600 dark:text-[#D4AF37] flex-shrink-0" />
                    <span className="truncate">{meta?.name ?? id}</span>
                    <span className="text-[11px] font-semibold text-amber-700 dark:text-[#D4AF37] flex-shrink-0">
                      Mostrar
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <DialogFooter className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-white/[0.08] w-full max-w-full min-w-0">
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 w-full sm:w-auto">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onShowAll}
              className="w-full sm:w-auto text-xs font-semibold rounded-xl border-slate-300 dark:border-white/[0.08] bg-slate-100 dark:bg-white/[0.05] text-slate-800 dark:text-[#F8FAFC] hover:bg-slate-200 dark:hover:bg-white/[0.1]"
            >
              Mostrar todas
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onResetDefaults}
              className="w-full sm:w-auto text-xs font-semibold rounded-xl border-slate-300 dark:border-white/[0.08] bg-slate-100 dark:bg-white/[0.05] text-slate-800 dark:text-[#F8FAFC] hover:bg-slate-200 dark:hover:bg-white/[0.1]"
            >
              <RotateCcw className="w-3.5 h-3.5 mr-1 flex-shrink-0" />
              <span>Restablecer</span>
            </Button>
          </div>

          <Button
            type="button"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="w-full sm:w-auto rounded-xl bg-amber-600 hover:bg-amber-700 text-white dark:bg-[#D4AF37] dark:hover:bg-[#C5A059] dark:text-slate-950 dark:font-bold text-xs font-semibold shadow-[0_0_15px_rgba(217,119,6,0.3)] flex items-center justify-center gap-1.5"
          >
            <Check className="w-4 h-4" />
            <span>Listo</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
