"use client";

import * as React from "react";
import { ChevronUp, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  COP_DEFAULT_STEP,
  formatCopThousands,
  sanitizeCopIntegerInput,
  stepCopAmount,
} from "@/lib/finance/cop-input";

export interface CopCurrencyInputProps {
  id?: string;
  name?: string;
  /** Cadena de dígitos enteros sin formato (ej. `"1500000"` o `""`). */
  value: string;
  /** Emite la cadena de dígitos enteros sin formato (ej. `"1500000"`). */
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
}

/**
 * Entrada monetaria controlada en Pesos Colombianos (COP) sin centavos:
 * - Formatea en vivo con separadores de miles (`1.500.000`) preservando la posición del cursor.
 * - Bloquea separadores decimales (`.` / `,` como centavos).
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
}: CopCurrencyInputProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const pendingCursorDigitsRef = React.useRef<number | null>(null);

  const cleanDigits = sanitizeCopIntegerInput(value);
  const formattedValue = formatCopThousands(cleanDigits);

  // Restaurar la posición del cursor después de formatear con puntos de miles
  React.useLayoutEffect(() => {
    const targetDigits = pendingCursorDigitsRef.current;
    if (targetDigits === null || !inputRef.current) return;
    pendingCursorDigitsRef.current = null;

    const el = inputRef.current;
    if (document.activeElement !== el) return;

    const val = el.value;
    if (targetDigits === 0) {
      el.setSelectionRange(0, 0);
      return;
    }

    let seenDigits = 0;
    let cursorPos = val.length;
    for (let i = 0; i < val.length; i++) {
      if (/\d/.test(val[i])) {
        seenDigits++;
        if (seenDigits === targetDigits) {
          cursorPos = i + 1;
          break;
        }
      }
    }
    el.setSelectionRange(cursorPos, cursorPos);
  }, [formattedValue]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const selectionEnd = e.target.selectionStart ?? raw.length;
    const digitsBeforeCursor = raw.slice(0, selectionEnd).replace(/\D/g, "").length;

    const sanitized = sanitizeCopIntegerInput(raw);
    pendingCursorDigitsRef.current = digitsBeforeCursor;
    onValueChange(sanitized);
  };

  const handleStep = (direction: "up" | "down") => {
    if (disabled) return;
    const next = stepCopAmount(cleanDigits, direction, { step, min, max });
    onValueChange(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "." || e.key === ",") {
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
        inputMode="numeric"
        autoComplete="off"
        value={formattedValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={disabled}
        required={required}
        aria-label={name || id || "Monto en COP"}
        className="w-full h-full bg-transparent text-base md:text-xs font-heading font-semibold text-slate-900 dark:text-[#F8FAFC] placeholder:text-slate-400 dark:placeholder:text-[#64748B] focus:outline-none min-w-0 pr-1"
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
