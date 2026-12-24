import React from "react";

interface RouteSkeletonProps {
  cards?: number;
  rows?: number;
}

/**
 * Skeleton sobrio para transiciones de ruta (modo día/noche, sin scroll horizontal).
 */
export function RouteSkeleton({ cards = 4, rows = 5 }: RouteSkeletonProps) {
  return (
    <div
      className="w-full max-w-full space-y-6 animate-pulse overflow-x-hidden"
      aria-busy="true"
      aria-label="Cargando contenido"
    >
      {/* Cabecera */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-2">
          <div className="h-7 w-48 sm:w-64 rounded-xl bg-slate-200 dark:bg-white/[0.08]" />
          <div className="h-4 w-64 sm:w-80 rounded-lg bg-slate-200/70 dark:bg-white/[0.05]" />
        </div>
        <div className="h-9 w-36 rounded-xl bg-slate-200 dark:bg-white/[0.08]" />
      </div>

      {/* Tarjetas resumen */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {Array.from({ length: cards }).map((_, idx) => (
          <div
            key={`sk-card-${idx}`}
            className="p-4 rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] space-y-2.5"
          >
            <div className="h-3.5 w-24 rounded bg-slate-200 dark:bg-white/[0.08]" />
            <div className="h-7 w-32 rounded-lg bg-slate-200 dark:bg-white/[0.1]" />
            <div className="h-3 w-28 rounded bg-slate-200/70 dark:bg-white/[0.05]" />
          </div>
        ))}
      </div>

      {/* Lista / Contenido principal */}
      <div className="rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white dark:bg-[#131B2E] divide-y divide-slate-100 dark:divide-white/[0.06]">
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={`sk-row-${idx}`}
            className="p-4 sm:p-5 flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-10 h-10 rounded-xl bg-slate-200 dark:bg-white/[0.08] flex-shrink-0" />
              <div className="space-y-2 min-w-0 flex-1">
                <div className="h-4 w-40 sm:w-56 max-w-full rounded bg-slate-200 dark:bg-white/[0.08]" />
                <div className="h-3 w-28 sm:w-44 max-w-full rounded bg-slate-200/70 dark:bg-white/[0.05]" />
              </div>
            </div>
            <div className="h-5 w-20 sm:w-24 rounded bg-slate-200 dark:bg-white/[0.08] flex-shrink-0" />
          </div>
        ))}
      </div>
    </div>
  );
}
