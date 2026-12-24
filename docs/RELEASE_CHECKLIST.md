# Checklist de Publicación Semanal (`develop` → `main`)

> **Regla operativa:** Todo desarrollo activo, pruebas y auditorías ocurren exclusivamente en `develop`. Ningún cambio se promueve a `main` sin completar todos los puntos de este checklist y sin aprobación explícita del propietario del repositorio.

## 1. Higiene del Repositorio y Secretos
- [ ] Verificar rama activa (`develop`) y árbol limpio (`git status` sin archivos temporales ni backups).
- [ ] Confirmar que ningún archivo `.env*` o credencial real esté trackeado por Git.
- [ ] Confirmar mediante escaneo en `src/` que `SUPABASE_SERVICE_ROLE_KEY` y `createAdminClient` existan únicamente en `src/lib/supabase/admin.ts` y jamás en código cliente o Server Actions públicas.

## 2. Gates Obligatorios (Código de salida `0`)
Ejecutar en orden antes del Pull Request (`develop` → `main`):
1. `npx tsc --noEmit` — `0` errores de TypeScript (`strict: true`, cero `any`, cero `@ts-ignore`).
2. `npm run lint` — `0` errores de ESLint.
3. `npm run test:run` — 100% de suites y pruebas unitarias Vitest aprobadas.
4. `npm run build` — Limpieza previa de `.next` y compilación de producción Next.js exitosa.

## 3. Verificación de Base de Datos, Migraciones y RLS
- [ ] Confirmar paridad entre `supabase/migrations/` y `database/migrations/`.
- [ ] Verificar que todas las migraciones nuevas sean **idempotentes** (`IF NOT EXISTS`, `DROP POLICY IF EXISTS`, `DO $$ ... END $$;`).
- [ ] Confirmar que cada tabla privada (`accounts`, `categories`, `transactions`, `transaction_categories`, `credit_card_statements`, `user_preferences`, `loans`, `loan_repayments`, `account_pockets`) tenga **RLS habilitado** con políticas `SELECT`, `INSERT`, `UPDATE`, `DELETE` basadas en `(SELECT auth.uid()) = user_id` y `WITH CHECK`.
- [ ] Confirmar que las funciones `SECURITY DEFINER` fijen `SET search_path = ''` y validen `auth.uid()`.
- [ ] Aplicar en Supabase SQL Editor / `supabase db push` las migraciones del lote actual:
  - `20260409000000_transaction_categories_pivot.sql` (Múltiples categorías)
  - `20260410000000_transfer_transaction_type.sql` (Transferencias entre cuentas)
  - `20260411000000_loans_reimbursements_and_pockets.sql` (Préstamos, devoluciones y bolsillos)
  - `20260412000000_loan_repayment_interest_tx_link.sql` (Enlace de intereses para reversión de abonos)

## 4. Integridad Financiera (`COP`, `NUMERIC(12,2)`, `America/Bogota`)
- [ ] Verificar precisión decimal (`Decimal.js`, `NUMERIC(12,2)`) y `COP` sin centavos en inputs de UI (`CopCurrencyInput`, pasos de `1.000`, `font-size >= 16px` en móvil).
- [ ] Verificar cálculo de `4×1000` (`0.4%`) en gastos, pagos de tarjeta, transferencias y desembolsos desde cuentas gravadas, y `0.00` en cuentas exentas.
- [ ] Verificar reversión atómica en pagos de tarjeta, edición/eliminación de transferencias, y reversión de abonos/préstamos.
- [ ] Verificar ausencia de doble conteo en KPIs del Dashboard (transferencias, devoluciones `is_reimbursement` y capital de préstamos `is_loan_principal` excluidos de ingresos/gastos reales; bolsillos no inflan el patrimonio).
