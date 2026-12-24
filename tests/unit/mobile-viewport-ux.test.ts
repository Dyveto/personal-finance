import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { viewport } from "@/app/layout";

describe("Mobile Viewport, UX & Touch Framing Verification", () => {
  it("enforces accessible mobile viewport without blocking manual user zoom", () => {
    expect(viewport.width).toBe("device-width");
    expect(viewport.initialScale).toBe(1);
    expect(viewport.maximumScale).toBeUndefined();
    expect(viewport.userScalable).toBeUndefined();
    expect(viewport.viewportFit).toBe("cover");
  });

  it("ensures SelectTrigger uses >= 16px (text-base) on mobile to prevent auto-zoom", () => {
    const selectPath = path.resolve(__dirname, "../../src/components/ui/select.tsx");
    const selectContent = fs.readFileSync(selectPath, "utf-8");

    expect(selectContent).toContain("text-base md:text-sm");
  });

  it("configures strict overflow-x and overscroll rules in globals.css", () => {
    const globalsCssPath = path.resolve(__dirname, "../../src/app/globals.css");
    const globalsContent = fs.readFileSync(globalsCssPath, "utf-8");

    expect(globalsContent).toMatch(/overflow-x:\s*(clip|hidden);/);
    expect(globalsContent).toContain("overscroll-behavior-x: none;");
    expect(globalsContent).toMatch(/max-width:\s*(100%|100vw);/);
  });

  it("configures user-select restriction with mandatory editable exception in globals.css", () => {
    const globalsCssPath = path.resolve(__dirname, "../../src/app/globals.css");
    const globalsContent = fs.readFileSync(globalsCssPath, "utf-8");

    // UI text selection disabled by default
    expect(globalsContent).toContain("user-select: none;");
    expect(globalsContent).toContain("-webkit-user-select: none;");
    expect(globalsContent).toContain("-webkit-touch-callout: none;");

    // Editable elements explicitly allowed
    expect(globalsContent).toContain("user-select: text !important;");
    expect(globalsContent).toContain("-webkit-user-select: text !important;");
    expect(globalsContent).toContain("input,");
    expect(globalsContent).toContain("textarea,");
    expect(globalsContent).toContain('[contenteditable="true"]');
  });

  it("enforces minimum 16px font-size on mobile inputs to prevent iOS Safari auto-zoom", () => {
    const globalsCssPath = path.resolve(__dirname, "../../src/app/globals.css");
    const globalsContent = fs.readFileSync(globalsCssPath, "utf-8");

    expect(globalsContent).toMatch(/@media\s+screen\s+and\s+\(max-width:\s*768px\)/);
    expect(globalsContent).toContain("font-size: 16px !important;");
  });

  it("ensures DashboardShell main area blocks horizontal viewport leakage", () => {
    const shellPath = path.resolve(__dirname, "../../src/components/layout/DashboardShell.tsx");
    const shellContent = fs.readFileSync(shellPath, "utf-8");

    expect(shellContent).toMatch(/overflow-x-(clip|hidden)/);
    expect(shellContent).toContain("max-w-full");
    expect(shellContent).toContain("min-w-0");
  });

  it("ensures DialogContent bounds mobile dimensions and cleans up residual body/html locks", () => {
    const dialogPath = path.resolve(__dirname, "../../src/components/ui/dialog.tsx");
    const dialogContent = fs.readFileSync(dialogPath, "utf-8");

    expect(dialogContent).toContain("100dvh");
    expect(dialogContent).toContain("safe-area-inset-top");
    expect(dialogContent).toContain("safe-area-inset-bottom");
    expect(dialogContent).toContain("overflow-x-hidden");
    expect(dialogContent).toContain('aria-label="Cerrar ventana"');
    expect(dialogContent).toContain('document.body.style.pointerEvents === "none"');
    expect(dialogContent).toContain('document.body.style.overflow === "hidden"');
    expect(dialogContent).toContain('document.documentElement.style.pointerEvents === "none"');
    expect(dialogContent).toContain('document.documentElement.style.overflow === "hidden"');
  });

  it("ensures AccountForm uses bounded flex layout with scrollable body and fixed footer", () => {
    const formPath = path.resolve(
      __dirname,
      "../../src/features/accounts/components/AccountForm.tsx"
    );
    const formContent = fs.readFileSync(formPath, "utf-8");

    expect(formContent).toContain("flex flex-col flex-1 min-h-0 overflow-hidden");
    expect(formContent).toContain("flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y");
    expect(formContent).toContain("shrink-0 flex items-center justify-end");
    expect(formContent).toContain("text-base md:text-xs");
  });

  it("ensures account and credit card edit modals stay bounded and clear edit state on close", () => {
    const accountsPath = path.resolve(
      __dirname,
      "../../src/features/accounts/components/AccountsClientView.tsx"
    );
    const cardsPath = path.resolve(
      __dirname,
      "../../src/features/credit-cards/components/CreditCardsClientView.tsx"
    );
    const accountsContent = fs.readFileSync(accountsPath, "utf-8");
    const cardsContent = fs.readFileSync(cardsPath, "utf-8");

    for (const content of [accountsContent, cardsContent]) {
      expect(content).toContain("max-h-[92dvh]");
      expect(content).toContain("w-[calc(100vw-1.5rem)]");
      expect(content).toContain("flex flex-col gap-0 overflow-hidden p-0");
      expect(content).toContain("shrink-0 px-5 pt-5 pb-3 pr-12");
    }

    expect(accountsContent).toContain("if (!open) setEditingAccount(null)");
    expect(accountsContent).toContain("onCancel={() => setEditingAccount(null)}");
    expect(cardsContent).toContain("!open && setEditingCard(null)");
    expect(cardsContent).toContain("onCancel={() => setEditingCard(null)}");
  });
});
