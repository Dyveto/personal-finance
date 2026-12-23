/**
 * Utilidades puras para entradas monetarias en Pesos Colombianos (COP) sin centavos.
 * - Formateo en vivo con separadores de miles estilo `es-CO` (puntos cada 3 dígitos).
 * - Bloqueo estricto de centavos / separadores decimales en la entrada.
 * - Incrementos/decrementos deterministas de 1.000 en 1.000 COP.
 */

export const COP_DEFAULT_STEP = 1000;

/**
 * Normaliza un valor inicial numérico o string (por ejemplo desde BD `1500000.00` o `1500000`)
 * a una cadena de dígitos enteros sin centavos (ej. `"1500000"`).
 */
export function normalizeCopInitialValue(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "";
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return "";
    return String(Math.round(value));
  }

  const trimmed = value.trim();
  if (!trimmed) return "";

  // Si viene en formato canónico de BD con decimal (.00 o .xx), tomar parte entera redondeada
  if (/^\d+\.\d{1,2}$/.test(trimmed)) {
    return String(Math.round(Number(trimmed)));
  }

  return sanitizeCopIntegerInput(trimmed);
}

/**
 * Limpia cualquier carácter no numérico de la entrada del usuario,
 * rechazando/ignorando separadores de centavos (`.` o `,`).
 */
export function sanitizeCopIntegerInput(raw: string): string {
  if (!raw) return "";
  const digitsOnly = raw.replace(/\D/g, "");
  if (!digitsOnly) return "";

  // Evitar múltiples ceros iniciales ("000" -> "0", "0500" -> "500")
  const stripped = digitsOnly.replace(/^0+(?=\d)/, "");
  return stripped;
}

/**
 * Formatea una cadena de dígitos enteros con puntos de miles estilo colombiano (`es-CO`).
 * Ej: `"1500000"` -> `"1.500.000"`, `""` -> `""`.
 */
export function formatCopThousands(digits: string): string {
  if (!digits) return "";
  const clean = sanitizeCopIntegerInput(digits);
  if (!clean) return "";
  return clean.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Calcula el nuevo valor tras incrementar o decrementar en pasos de `1.000` (o `step`),
 * respetando los límites `min` y `max`.
 */
export function stepCopAmount(
  currentDigits: string,
  direction: "up" | "down",
  options?: {
    step?: number;
    min?: number;
    max?: number;
  }
): string {
  const step = options?.step ?? COP_DEFAULT_STEP;
  const min = options?.min ?? 0;
  const max = options?.max;

  const clean = sanitizeCopIntegerInput(currentDigits);
  const current = clean ? parseInt(clean, 10) : 0;

  let next = direction === "up" ? current + step : current - step;
  if (next < min) {
    next = min;
  }
  if (max !== undefined && Number.isFinite(max) && next > max) {
    next = Math.floor(max);
  }

  return String(Math.max(0, next));
}
