-- ==============================================================================
-- MIGRATION: 20260408000000_installment_history_and_card_interest.sql
-- DESCRIPTION: Soporte idempotente para:
--              1. Compras diferidas ya iniciadas (cuotas previas pagadas e
--                 importe histórico descontado sin inflar deuda ni gastos).
--              2. Configuración de intereses por tarjeta (modo y tasa declarada)
--                 e intereses/seguros facturados por corte en extractos.
--              3. Enlace 1:1 trazable pago <-> payment_transaction_id y RPC
--                 recalculate_account_balance actualizada.
-- ==============================================================================

-- 1. Soporte para compras diferidas ya iniciadas en public.transactions
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS paid_installments_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS historical_paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_already_started BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_already_started_rules;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_already_started_rules CHECK (
    paid_installments_count >= 0
    AND paid_installments_count <= installment_count
    AND historical_paid_amount >= 0
    AND historical_paid_amount <= amount
  );

-- 2. Configuración de intereses en tarjetas de crédito (public.accounts)
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS interest_mode TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS declared_interest_rate NUMERIC(5,2) DEFAULT NULL;

ALTER TABLE public.accounts
  DROP CONSTRAINT IF EXISTS accounts_interest_rules;

ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_interest_rules CHECK (
    (
      account_type = 'credit_card'
      AND (interest_mode IS NULL OR interest_mode IN ('none', 'fixed_rate', 'variable_ea', 'manual_per_statement'))
      AND (declared_interest_rate IS NULL OR (declared_interest_rate >= 0 AND declared_interest_rate <= 200))
    )
    OR
    (
      account_type IN ('cash', 'bank')
      AND interest_mode IS NULL
      AND declared_interest_rate IS NULL
    )
  );

-- 3. Intereses y seguros facturados por corte en public.credit_card_statements
ALTER TABLE public.credit_card_statements
  ADD COLUMN IF NOT EXISTS interest_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS insurance_amount NUMERIC(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.credit_card_statements
  DROP CONSTRAINT IF EXISTS statements_interest_insurance_non_negative;

ALTER TABLE public.credit_card_statements
  ADD CONSTRAINT statements_interest_insurance_non_negative CHECK (
    interest_amount >= 0 AND insurance_amount >= 0
  );

-- Garantizar relación 1:1 trazable entre pago de extracto y transacción de débito
CREATE UNIQUE INDEX IF NOT EXISTS statements_unique_payment_tx_idx
  ON public.credit_card_statements(payment_transaction_id)
  WHERE payment_transaction_id IS NOT NULL;

-- 4. Actualizar recalculate_account_balance para descontar historical_paid_amount en tarjetas
CREATE OR REPLACE FUNCTION public.recalculate_account_balance(target_account_id UUID)
RETURNS NUMERIC(12,2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_type TEXT;
  v_initial_balance NUMERIC(12,2);
  v_new_balance NUMERIC(12,2);
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT account_type, initial_balance
    INTO v_account_type, v_initial_balance
    FROM public.accounts
    WHERE id = target_account_id AND user_id = auth.uid();
  ELSE
    SELECT account_type, initial_balance
    INTO v_account_type, v_initial_balance
    FROM public.accounts
    WHERE id = target_account_id;
  END IF;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_account_type IN ('cash', 'bank') THEN
    SELECT ROUND(
      v_initial_balance + COALESCE(
        SUM(
          CASE
            WHEN transaction_type = 'income' THEN amount
            WHEN transaction_type = 'expense' THEN -amount
            ELSE 0
          END
        ),
        0
      ),
      2
    )
    INTO v_new_balance
    FROM public.transactions
    WHERE account_id = target_account_id;

  ELSIF v_account_type = 'credit_card' THEN
    SELECT ROUND(
      GREATEST(
        0,
        v_initial_balance
        + COALESCE(
            SUM(GREATEST(0, amount - COALESCE(historical_paid_amount, 0)))
              FILTER (WHERE transaction_type = 'expense'),
            0
          )
        - COALESCE(
            (
              SELECT SUM(COALESCE(paid_amount, total_amount))
              FROM public.credit_card_statements
              WHERE account_id = target_account_id
                AND is_paid = TRUE
            ),
            0
          )
      ),
      2
    )
    INTO v_new_balance
    FROM public.transactions
    WHERE account_id = target_account_id;

  ELSE
    RETURN NULL;
  END IF;

  UPDATE public.accounts
  SET current_balance = v_new_balance,
      updated_at = NOW()
  WHERE id = target_account_id;

  RETURN v_new_balance;
END;
$$;

NOTIFY pgrst, 'reload schema';
