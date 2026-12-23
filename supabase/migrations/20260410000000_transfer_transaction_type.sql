-- Migration: Soporte para tipo de transacción 'transfer' (transferencia entre cuentas)
-- Incluye destination_account_id, CHECKs de integridad, FK compuesta de ownership,
-- extensión de recalculate_account_balance, trigger de saldos y update_transaction_atomic.

-- 1. Agregar columna destination_account_id a public.transactions
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS destination_account_id UUID;

-- 2. Actualizar CHECK constraint de transaction_type para incluir 'transfer'
DO $$
DECLARE
  v_constraint_name TEXT;
BEGIN
  FOR v_constraint_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.transactions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%transaction_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS %I', v_constraint_name);
  END LOOP;

  ALTER TABLE public.transactions
    ADD CONSTRAINT transactions_transaction_type_check
    CHECK (transaction_type IN ('income', 'expense', 'transfer'));
END $$;

-- 3. Agregar FKs de destino + ownership por user_id y CHECK de consistencia de transferencias
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'transactions_destination_account_fk'
      AND conrelid = 'public.transactions'::regclass
  ) THEN
    ALTER TABLE public.transactions
      ADD CONSTRAINT transactions_destination_account_fk
      FOREIGN KEY (destination_account_id)
      REFERENCES public.accounts(id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'transactions_destination_account_owner'
      AND conrelid = 'public.transactions'::regclass
  ) THEN
    ALTER TABLE public.transactions
      ADD CONSTRAINT transactions_destination_account_owner
      FOREIGN KEY (user_id, destination_account_id)
      REFERENCES public.accounts(user_id, id);
  END IF;
END $$;

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_transfer_destination_check;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_transfer_destination_check
  CHECK (
    (transaction_type <> 'transfer' AND destination_account_id IS NULL)
    OR
    (transaction_type = 'transfer' AND destination_account_id IS NOT NULL AND destination_account_id <> account_id)
  );

CREATE INDEX IF NOT EXISTS transactions_destination_account_idx
  ON public.transactions(destination_account_id)
  WHERE destination_account_id IS NOT NULL;

-- 4. Extender recalculate_account_balance para soportar transferencias (origen: -monto-gmf, destino: +monto)
CREATE OR REPLACE FUNCTION public.recalculate_account_balance(target_account_id UUID)
RETURNS NUMERIC(12,2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_type TEXT;
  v_initial_balance NUMERIC(12,2);
  v_incoming_transfers NUMERIC(12,2) := 0;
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

  SELECT COALESCE(
    SUM(GREATEST(0, amount - COALESCE(four_per_thousand_amount, 0))),
    0
  )
  INTO v_incoming_transfers
  FROM public.transactions
  WHERE destination_account_id = target_account_id
    AND transaction_type = 'transfer';

  IF v_account_type IN ('cash', 'bank') THEN
    SELECT ROUND(
      v_initial_balance
      + COALESCE(
          SUM(
            CASE
              WHEN transaction_type = 'income' THEN amount
              WHEN transaction_type IN ('expense', 'transfer') THEN -amount
              ELSE 0
            END
          ),
          0
        )
      + v_incoming_transfers,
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
        - v_incoming_transfers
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

-- 5. Extender trigger de transacciones para recalcular también destination_account_id
CREATE OR REPLACE FUNCTION public.trg_sync_account_balance_on_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.recalculate_account_balance(NEW.account_id);
    IF NEW.destination_account_id IS NOT NULL THEN
      PERFORM public.recalculate_account_balance(NEW.destination_account_id);
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.recalculate_account_balance(OLD.account_id);
    IF OLD.destination_account_id IS NOT NULL THEN
      PERFORM public.recalculate_account_balance(OLD.destination_account_id);
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.account_id <> NEW.account_id
       OR OLD.destination_account_id IS DISTINCT FROM NEW.destination_account_id
       OR OLD.amount <> NEW.amount
       OR OLD.four_per_thousand_amount IS DISTINCT FROM NEW.four_per_thousand_amount
       OR OLD.transaction_type <> NEW.transaction_type
       OR OLD.is_paid <> NEW.is_paid THEN
      PERFORM public.recalculate_account_balance(OLD.account_id);
      IF NEW.account_id <> OLD.account_id THEN
        PERFORM public.recalculate_account_balance(NEW.account_id);
      END IF;
      IF OLD.destination_account_id IS NOT NULL THEN
        PERFORM public.recalculate_account_balance(OLD.destination_account_id);
      END IF;
      IF NEW.destination_account_id IS NOT NULL
         AND NEW.destination_account_id IS DISTINCT FROM OLD.destination_account_id THEN
        PERFORM public.recalculate_account_balance(NEW.destination_account_id);
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$$;

-- 6. Extender update_transaction_atomic para soportar transferencias con validación estricta de RLS/ownership
CREATE OR REPLACE FUNCTION public.update_transaction_atomic(
  p_transaction_id UUID,
  p_account_id UUID,
  p_category_id UUID,
  p_description TEXT,
  p_amount NUMERIC(12,2),
  p_transaction_type TEXT,
  p_transaction_date DATE,
  p_installment_count INTEGER,
  p_is_installment BOOLEAN,
  p_is_paid BOOLEAN,
  p_four_per_thousand_amount NUMERIC(12,2),
  p_is_four_per_thousand_applied BOOLEAN,
  p_notes TEXT,
  p_destination_account_id UUID DEFAULT NULL
)
RETURNS public.transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_existing_tx public.transactions%ROWTYPE;
  v_target_account RECORD;
  v_dest_account RECORD;
  v_updated_tx public.transactions%ROWTYPE;
  v_effective_dest_id UUID := CASE WHEN p_transaction_type = 'transfer' THEN p_destination_account_id ELSE NULL END;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: User is not authenticated';
  END IF;

  SELECT *
  INTO v_existing_tx
  FROM public.transactions
  WHERE id = p_transaction_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found or access denied';
  END IF;

  SELECT id, account_type, is_active
  INTO v_target_account
  FROM public.accounts
  WHERE id = p_account_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target account not found or access denied';
  END IF;

  IF NOT v_target_account.is_active THEN
    RAISE EXCEPTION 'Target account is inactive';
  END IF;

  IF v_target_account.account_type = 'credit_card' AND p_transaction_type IN ('income', 'transfer') THEN
    RAISE EXCEPTION 'Income or outgoing transfer transactions cannot originate from a credit card';
  END IF;

  IF p_transaction_type = 'transfer' THEN
    IF v_effective_dest_id IS NULL OR v_effective_dest_id = p_account_id THEN
      RAISE EXCEPTION 'Transfer requires a valid destination account distinct from origin';
    END IF;

    SELECT id, account_type, is_active
    INTO v_dest_account
    FROM public.accounts
    WHERE id = v_effective_dest_id
      AND user_id = v_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Destination account not found or access denied';
    END IF;

    IF NOT v_dest_account.is_active THEN
      RAISE EXCEPTION 'Destination account is inactive';
    END IF;
  END IF;

  IF v_existing_tx.account_id <> p_account_id THEN
    PERFORM 1
    FROM public.accounts
    WHERE id = v_existing_tx.account_id
      AND user_id = v_user_id
    FOR UPDATE;
  END IF;

  IF v_existing_tx.destination_account_id IS NOT NULL
     AND v_existing_tx.destination_account_id IS DISTINCT FROM v_effective_dest_id THEN
    PERFORM 1
    FROM public.accounts
    WHERE id = v_existing_tx.destination_account_id
      AND user_id = v_user_id
    FOR UPDATE;
  END IF;

  UPDATE public.transactions
  SET
    account_id = p_account_id,
    destination_account_id = v_effective_dest_id,
    category_id = p_category_id,
    description = p_description,
    amount = p_amount,
    transaction_type = p_transaction_type,
    transaction_date = p_transaction_date,
    installment_count = p_installment_count,
    is_installment = p_is_installment,
    is_paid = p_is_paid,
    four_per_thousand_amount = p_four_per_thousand_amount,
    is_four_per_thousand_applied = p_is_four_per_thousand_applied,
    notes = p_notes,
    updated_at = NOW()
  WHERE id = p_transaction_id
    AND user_id = v_user_id
  RETURNING * INTO v_updated_tx;

  RETURN v_updated_tx;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_transaction_atomic(
  UUID,
  UUID,
  UUID,
  TEXT,
  NUMERIC,
  TEXT,
  DATE,
  INTEGER,
  BOOLEAN,
  BOOLEAN,
  NUMERIC,
  BOOLEAN,
  TEXT,
  UUID
) TO authenticated;

NOTIFY pgrst, 'reload schema';
