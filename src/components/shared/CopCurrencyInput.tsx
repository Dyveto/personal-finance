"use client";

import * as React from "react";
import { ChevronUp, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  COP_DEFAULT_STEP,
  formatCopThousands,
  formatCopThousandsDecimal,
  sanitizeCopDecimalInput,
  sanitizeCopIntegerInput,
  stepCopAmount,
} from "@/lib/finance/cop-input";

export interface CopCurrencyInputProps {
  id?: string;
  name?: string;
  /** Cadena sin formato (ej. `"1500000"`, `"1500000,90"` si `allowDecimals`, o `""`). */
  value: string;
  /** Emite la cadena sin formato (ej. `"1500000"` o `"1500000,90"` si `allowDecimals`). */
  onValueChange: (rawDigits: string) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  showStepButtons?: boolean;
  showCurrencyCode?: boolean;
  /** Permite ingresar una única coma `,` como separador decimal (hasta 2 decimales). */
  allowDecimals?: boolean;
  /** Clases opcionales para el input interno (ej. `text-base` en modales móviles). */
  inputClassName?: string;
}

/**
 * Entrada monetaria controlada en Pesos Colombianos (COP):
 * - Formatea en vivo con separadores de miles (`1.500.000`) preservando la posición del cursor.
 * - Por defecto bloquea separadores decimales; con `allowDecimals` permite una sola coma `,` (máx. 2 decimales).
 * - Incrementa/decrementa de 1.000 en 1.000 con ArrowUp/ArrowDown o botones integrados.
 * - Mantiene `font-size >= 16px` en móvil (`text-base md:text-xs`) para prevenir auto-zoom.
 */
export function CopCurrencyInput({
  id,
  name,
  value,
  onValueChange,
  min = 0,
  max,
  step = COP_DEFAULT_STEP,
  placeholder = "0",
  disabled = false,
  required = false,
  className,
  showStepButtons = true,
  showCurrencyCode = true,
  allowDecimals = false,
  inputClassName,
}: CopCurrencyInputProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const pendingCursorTokensRef = React.useRef<number | null>(null);

  const cleanValue = allowDecimals
    ? sanitizeCopDecimalInput(value)
    : sanitizeCopIntegerInput(value);
  const formattedValue = allowDecimals
    ? formatCopThousandsDecimal(cleanValue)
    : formatCopThousands(cleanValue);

  // Restaurar la posición del cursor después de formatear con puntos de miles
  React.useLayoutEffect(() => {
    const targetTokens = pendingCursorTokensRef.current;
    if (targetTokens === null || !inputRef.current) return;
    pendingCursorTokensRef.current = null;

    const el = inputRef.current;
    if (document.activeElement !== el) return;

    const val = el.value;
    if (targetTokens === 0) {
      el.setSelectionRange(0, 0);
      return;
    }

    const tokenRegex = allowDecimals ? /[\d,]/ : /\d/;
    let seenTokens = 0;
    let cursorPos = val.length;
    for (let i = 0; i < val.length; i++) {
      if (tokenRegex.test(val[i])) {
        seenTokens++;
        if (seenTokens === targetTokens) {
          cursorPos = i + 1;
          break;
        }
      }
    }
    el.setSelectionRange(cursorPos, cursorPos);
  }, [formattedValue, allowDecimals]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const selectionEnd = e.target.selectionStart ?? raw.length;

    let normalizedRaw = raw;
    if (allowDecimals && !raw.includes(",")) {
      // Si el teclado móvil (Android/iOS) inserta un punto como separador decimal (ej. "12345." o "12345.67")
      // en lugar de una coma, convertir el último punto cuando tenga 0 a 2 dígitos después
      // y no sea simplemente un separador de miles existente con 3 dígitos.
      const addedChar = raw.length === formattedValue.length + 1;
      const lastDotIdx = raw.lastIndexOf(".");
      if (lastDotIdx !== -1) {
        const afterDot = raw.slice(lastDotIdx + 1);
        const isTrailingDot = afterDot === "";
        const isDecimalDot = /^\d{1,2}$/.test(afterDot) && (addedChar || raw.split(".").length === 2);
        if (isTrailingDot || isDecimalDot) {
          normalizedRaw = `${raw.slice(0, lastDotIdx)},${afterDot}`;
        }
      }
    }

    const beforeCursor = normalizedRaw.slice(0, selectionEnd);
    const tokensBeforeCursor = allowDecimals
      ? beforeCursor.replace(/[^\d,]/g, "").length
      : beforeCursor.replace(/\D/g, "").length;

    const sanitized = allowDecimals
      ? sanitizeCopDecimalInput(normalizedRaw)
      : sanitizeCopIntegerInput(normalizedRaw);
    pendingCursorTokensRef.current = tokensBeforeCursor;
    onValueChange(sanitized);
  };

  const handleStep = (direction: "up" | "down") => {
    if (disabled) return;
    const next = stepCopAmount(cleanValue, direction, {
      step,
      min,
      max,
      allowDecimals,
    });
    onValueChange(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (allowDecimals) {
      if (e.key === "." || e.key === ",") {
        const el = e.currentTarget;
        const start = el.selectionStart ?? 0;
        const end = el.selectionEnd ?? 0;
        const selected = el.value.slice(start, end);

        // Permitir una única coma decimal (salvo si la selección reemplaza la existente)
        if (cleanValue.includes(",") && !selected.includes(",")) {
          e.preventDefault();
          return;
        }

        // Si el teclado móvil o numérico envía '.', insertarlo como ',' decimal
        if (e.key === ".") {
          e.preventDefault();
          const replaced = `${el.value.slice(0, start)},${el.value.slice(end)}`;
          const beforeCursor = replaced.slice(0, start + 1);
          pendingCursorTokensRef.current = beforeCursor.replace(/[^\d,]/g, "").length;
          onValueChange(sanitizeCopDecimalInput(replaced));
        }
        return;
      }
    } else if (e.key === "." || e.key === ",") {
      // Bloquear entrada de separadores decimales / centavos
      e.preventDefault();
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      handleStep("up");
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      handleStep("down");
    }
  };

  return (
    <div
      className={cn(
        "relative flex items-center w-full h-10 rounded-xl border border-slate-200 dark:border-white/[0.1] bg-slate-50 dark:bg-[#0B0F19] focus-within:ring-2 focus-within:ring-amber-500/60 dark:focus-within:ring-[#D4AF37]/60 transition-shadow",
        disabled && "opacity-60 cursor-not-allowed bg-slate-100 dark:bg-slate-800",
        className
      )}
    >
      <span className="pl-3 pr-1.5 text-xs font-bold text-slate-500 dark:text-[#94A3B8] select-none pointer-events-none">
        $
      </span>

      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        inputMode={allowDecimals ? "decimal" : "numeric"}
        autoComplete="off"
        value={formattedValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={disabled}
        required={required}
        aria-label={name || id || "Monto en COP"}
        className={cn(
          "w-full h-full bg-transparent text-base md:text-xs font-heading font-semibold text-slate-900 dark:text-[#F8FAFC] placeholder:text-slate-400 dark:placeholder:text-[#64748B] focus:outline-none min-w-0 pr-1",
          inputClassName
        )}
      />

      {showCurrencyCode && (
        <span className="px-1.5 text-[10px] font-bold tracking-wider text-amber-700 dark:text-[#D4AF37] select-none pointer-events-none flex-shrink-0">
          COP
        </span>
      )}

      {showStepButtons && !disabled && (
        <div className="flex flex-col border-l border-slate-200 dark:border-white/[0.08] h-full flex-shrink-0">
          <button
            type="button"
            tabIndex={-1}
            onClick={() => handleStep("up")}
            title={`Aumentar $${formatCopThousands(String(step))} COP`}
            aria-label={`Aumentar ${step} COP`}
            className="flex-1 px-1.5 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] hover:bg-slate-200/60 dark:hover:bg-white/[0.06] rounded-tr-xl transition-colors"
          >
            <ChevronUp className="w-3 h-3" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={() => handleStep("down")}
            title={`Disminuir $${formatCopThousands(String(step))} COP`}
            aria-label={`Disminuir ${step} COP`}
            className="flex-1 px-1.5 flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-[#94A3B8] dark:hover:text-[#F8FAFC] hover:bg-slate-200/60 dark:hover:bg-white/[0.06] rounded-br-xl border-t border-slate-200 dark:border-white/[0.08] transition-colors"
          >
            <ChevronDown className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
}
