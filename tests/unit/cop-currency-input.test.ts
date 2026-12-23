import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import {
  COP_DEFAULT_STEP,
  formatCopThousands,
  normalizeCopInitialValue,
  sanitizeCopIntegerInput,
  stepCopAmount,
} from "@/lib/finance/cop-input";
import {
  IntegerCopMoneySchema,
  NonNegativeIntegerCopMoneySchema,
} from "@/lib/validations/finance";

describe("COP Currency Input & Thousands Formatting (No Cents, Step 1.000)", () => {
  describe("Live formatting & decimal/cent blocking", () => {
    it("formats integer digit strings with es-CO dot thousands separators", () => {
      expect(formatCopThousands("0")).toBe("0");
      expect(formatCopThousands("500")).toBe("500");
      expect(formatCopThousands("1500")).toBe("1.500");
      expect(formatCopThousands("1500000")).toBe("1.500.000");
      expect(formatCopThousands("12345678")).toBe("12.345.678");
      expect(formatCopThousands("")).toBe("");
    });

    it("strips non-digit characters and blocks cent separators (. / ,)", () => {
      expect(sanitizeCopIntegerInput("1.500.000")).toBe("1500000");
      expect(sanitizeCopIntegerInput("$ 250.000")).toBe("250000");
      expect(sanitizeCopIntegerInput("000500")).toBe("500");
      expect(sanitizeCopIntegerInput("000")).toBe("0");
      expect(sanitizeCopIntegerInput("abc")).toBe("");
    });

    it("normalizes DB numeric/decimal initial values to integer COP strings without cents", () => {
      expect(normalizeCopInitialValue(1500000)).toBe("1500000");
      expect(normalizeCopInitialValue("1500000.00")).toBe("1500000");
      expect(normalizeCopInitialValue("12000.00")).toBe("12000");
      expect(normalizeCopInitialValue(0)).toBe("0");
      expect(normalizeCopInitialValue(null)).toBe("");
      expect(normalizeCopInitialValue("")).toBe("");
    });
  });

  describe("1.000 COP stepping (ArrowUp / ArrowDown & step buttons)", () => {
    it("uses 1000 as the default step", () => {
      expect(COP_DEFAULT_STEP).toBe(1000);
    });

    it("increments and decrements strictly by 1.000 COP", () => {
      expect(stepCopAmount("", "up")).toBe("1000");
      expect(stepCopAmount("1500", "up")).toBe("2500");
      expect(stepCopAmount("2500", "down")).toBe("1500");
      expect(stepCopAmount("500", "down", { min: 0 })).toBe("0");
    });

    it("respects min and max bounds when stepping", () => {
      expect(stepCopAmount("1000", "down", { min: 1000 })).toBe("1000");
      expect(stepCopAmount("49500", "up", { max: 50000 })).toBe("50000");
      expect(stepCopAmount("50000", "up", { max: 50000 })).toBe("50000");
    });
  });

  describe("Strict Zod integer COP schemas", () => {
    it("accepts integer COP amounts and formatted thousands without cents", () => {
      expect(IntegerCopMoneySchema.safeParse(1500000).success).toBe(true);
      expect(IntegerCopMoneySchema.safeParse("1.500.000").success).toBe(true);
      expect(NonNegativeIntegerCopMoneySchema.safeParse(0).success).toBe(true);
    });

    it("rejects cents/decimal values and invalid amounts", () => {
      expect(IntegerCopMoneySchema.safeParse(1500.5).success).toBe(false);
      expect(IntegerCopMoneySchema.safeParse("1500,50").success).toBe(false);
      expect(IntegerCopMoneySchema.safeParse(0).success).toBe(false);
      expect(IntegerCopMoneySchema.safeParse(-1000).success).toBe(false);
      expect(NonNegativeIntegerCopMoneySchema.safeParse(100.25).success).toBe(false);
    });
  });

  describe("CopCurrencyInput component contract", () => {
    it("uses numeric inputMode, >=16px mobile font-size, blocks '.' and ',', and steps by 1.000", () => {
      const compPath = path.resolve(__dirname, "../../src/components/shared/CopCurrencyInput.tsx");
      const content = fs.readFileSync(compPath, "utf-8");

      expect(content).toContain('inputMode="numeric"');
      expect(content).toContain("text-base md:text-xs");
      expect(content).toContain('e.key === "." || e.key === ","');
      expect(content).toContain('e.key === "ArrowUp"');
      expect(content).toContain('e.key === "ArrowDown"');
      expect(content).toContain("COP");
    });
  });
});
