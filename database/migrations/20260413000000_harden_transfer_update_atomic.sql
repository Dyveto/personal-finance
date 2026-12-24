-- Migration: Blindaje de atomicidad, orden determinista de bloqueos FOR UPDATE
-- y recálculo deduplicado en update_transaction_atomic / trg_sync_account_balance_on_transaction
-- para transferencias entre cuentas (NUMERIC(12,2), cero doble conteo, cero deriva de centavos).

-- 1. Reforzar recalculate_account_balance con redondeo explícito NUMERIC(12,2) en ambos lados
CREATE OR REPLACE FUNCTION public.recalculate_account_balance(target_account_id UUID)
RETURNS NUMERIC(12,2)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_type TEXT;
  v_initial_balance NUMERIC(12,2);
  v_incoming_transfers NUMERIC(12,2) := 0.00;
  v_new_balance NUMERIC(12,2);
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT account_type, ROUND(COALESCE(initial_balance, 0), 2)
    INTO v_account_type, v_initial_balance
    FROM public.accounts
    WHERE id = target_account_id AND user_id = auth.uid();
  ELSE
    SELECT account_type, ROUND(COALESCE(initial_balance, 0), 2)
    INTO v_account_type, v_initial_balance
    FROM public.accounts
    WHERE id = target_account_id;
  END IF;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Transferencias entrantes: se acredita el monto base neto (amount - four_per_thousand_amount),
  -- ya que el 4x1000 se descuenta únicamente en la cuenta origen.
  SELECT ROUND(
    COALESCE(
      SUM(GREATEST(0, ROUND(amount, 2) - ROUND(COALESCE(four_per_thousand_amount, 0), 2))),
      0
    ),
    2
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
              WHEN transaction_type = 'income' THEN ROUND(amount, 2)
              WHEN transaction_type IN ('expense', 'transfer') THEN -ROUND(amount, 2)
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
            SUM(GREATEST(0, ROUND(amount, 2) - ROUND(COALESCE(historical_paid_amount, 0), 2)))
              FILTER (WHERE transaction_type = 'expense'),
            0
          )
        - COALESCE(
            (
              SELECT SUM(ROUND(COALESCE(paid_amount, total_amount), 2))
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

-- 2. Trigger de transacciones con lista deduplicada y ordenada de cuentas afectadas
--    (evita recalcular dos veces la misma cuenta cuando se intercambian origen y destino).
CREATE OR REPLACE FUNCTION public.trg_sync_account_balance_on_transaction()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_id UUID;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR v_account_id IN
      SELECT DISTINCT acc_id
      FROM unnest(ARRAY[NEW.account_id, NEW.destination_account_id]) AS acc_id
      WHERE acc_id IS NOT NULL
      ORDER BY acc_id
    LOOP
      PERFORM public.recalculate_account_balance(v_account_id);
    END LOOP;
    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN
    FOR v_account_id IN
      SELECT DISTINCT acc_id
      FROM unnest(ARRAY[OLD.account_id, OLD.destination_account_id]) AS acc_id
      WHERE acc_id IS NOT NULL
      ORDER BY acc_id
    LOOP
      PERFORM public.recalculate_account_balance(v_account_id);
    END LOOP;
    RETURN OLD;

  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.account_id <> NEW.account_id
       OR OLD.destination_account_id IS DISTINCT FROM NEW.destination_account_id
       OR OLD.amount <> NEW.amount
       OR OLD.four_per_thousand_amount IS DISTINCT FROM NEW.four_per_thousand_amount
       OR OLD.transaction_type <> NEW.transaction_type
       OR OLD.is_paid <> NEW.is_paid THEN
      FOR v_account_id IN
        SELECT DISTINCT acc_id
        FROM unnest(ARRAY[
          OLD.account_id,
          OLD.destination_account_id,
          NEW.account_id,
          NEW.destination_account_id
        ]) AS acc_id
        WHERE acc_id IS NOT NULL
        ORDER BY acc_id
      LOOP
        PERFORM public.recalculate_account_balance(v_account_id);
      END LOOP;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_sync_balance ON public.transactions;
CREATE TRIGGER trg_transactions_sync_balance
AFTER INSERT OR UPDATE OR DELETE ON public.transactions
FOR EACH ROW
EXECUTE FUNCTION public.trg_sync_account_balance_on_transaction();

-- 3. Blindar update_transaction_atomic para transferencias:
--    - Bloqueo FOR UPDATE en orden determinista (ORDER BY id) sobre TODAS las cuentas previas y nuevas.
--    - Validación estricta de auth.uid(), ownership, montos NUMERIC(12,2) y reglas de 4x1000.
--    - Reversión exacta del estado previo (old_source con old_gmf, old_dest con old_amount - old_gmf),
--      aplicación del nuevo estado (new_source con new_gmf, new_dest con new_amount - new_gmf)
--      y recálculo deduplicado de todas las cuentas afectadas sin doble conteo ni deriva de centavos.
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
  v_new_amount NUMERIC(12,2);
  v_new_gmf NUMERIC(12,2);
  v_old_amount NUMERIC(12,2);
  v_old_gmf NUMERIC(12,2);
  v_old_dest_credit NUMERIC(12,2);
  v_new_dest_credit NUMERIC(12,2);
  v_account_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: User is not authenticated';
  END IF;

  IF p_transaction_type NOT IN ('income', 'expense', 'transfer') THEN
    RAISE EXCEPTION 'Invalid transaction type: %', p_transaction_type;
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Transaction amount must be greater than zero';
  END IF;

  v_new_amount := ROUND(p_amount, 2);
  v_new_gmf := CASE
    WHEN COALESCE(p_is_four_per_thousand_applied, FALSE)
      THEN ROUND(COALESCE(p_four_per_thousand_amount, 0), 2)
    ELSE 0.00
  END;

  IF v_new_gmf < 0 THEN
    RAISE EXCEPTION 'Four per thousand amount cannot be negative';
  END IF;

  IF p_transaction_type = 'transfer' THEN
    IF v_effective_dest_id IS NULL OR v_effective_dest_id = p_account_id THEN
      RAISE EXCEPTION 'Transfer requires a valid destination account distinct from origin';
    END IF;
    IF v_new_gmf >= v_new_amount THEN
      RAISE EXCEPTION 'Transfer four per thousand amount must be strictly less than total amount';
    END IF;
  END IF;

  -- Bloquear la transacción existente validando ownership
  SELECT *
  INTO v_existing_tx
  FROM public.transactions
  WHERE id = p_transaction_id
    AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found or access denied';
  END IF;

  v_old_amount := ROUND(v_existing_tx.amount, 2);
  v_old_gmf := ROUND(COALESCE(v_existing_tx.four_per_thousand_amount, 0), 2);
  v_old_dest_credit := CASE
    WHEN v_existing_tx.transaction_type = 'transfer'
      THEN GREATEST(0, ROUND(v_old_amount - v_old_gmf, 2))
    ELSE 0.00
  END;
  v_new_dest_credit := CASE
    WHEN p_transaction_type = 'transfer'
      THEN GREATEST(0, ROUND(v_new_amount - v_new_gmf, 2))
    ELSE 0.00
  END;

  -- Bloquear TODAS las cuentas involucradas (old_source, old_dest, new_source, new_dest)
  -- en orden determinista por UUID para prevenir deadlocks en intercambios concurrentes (A->B vs B->A).
  PERFORM 1
  FROM public.accounts
  WHERE user_id = v_user_id
    AND id IN (
      v_existing_tx.account_id,
      v_existing_tx.destination_account_id,
      p_account_id,
      v_effective_dest_id
    )
  ORDER BY id
  FOR UPDATE;

  -- Validar cuenta origen destino del update
  SELECT id, account_type, is_active
  INTO v_target_account
  FROM public.accounts
  WHERE id = p_account_id
    AND user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target account not found or access denied';
  END IF;

  IF NOT v_target_account.is_active THEN
    RAISE EXCEPTION 'Target account is inactive';
  END IF;

  IF v_target_account.account_type = 'credit_card' AND p_transaction_type IN ('income', 'transfer') THEN
    RAISE EXCEPTION 'Income or outgoing transfer transactions cannot originate from a credit card';
  END IF;

  -- Validar cuenta destino cuando el nuevo tipo es transferencia
  IF p_transaction_type = 'transfer' THEN
    SELECT id, account_type, is_active
    INTO v_dest_account
    FROM public.accounts
    WHERE id = v_effective_dest_id
      AND user_id = v_user_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Destination account not found or access denied';
    END IF;

    IF NOT v_dest_account.is_active THEN
      RAISE EXCEPTION 'Destination account is inactive';
    END IF;

    IF v_new_dest_credit <= 0 THEN
      RAISE EXCEPTION 'Transfer destination credit must be greater than zero';
    END IF;
  END IF;

  -- Verificación explícita de consistencia de reversión previa (solo lectura de auditoría en memoria)
  IF v_existing_tx.transaction_type = 'transfer' AND v_existing_tx.destination_account_id IS NOT NULL THEN
    IF v_old_amount <> ROUND(v_old_dest_credit + v_old_gmf, 2) THEN
      RAISE EXCEPTION 'Inconsistent previous transfer breakdown detected';
    END IF;
  END IF;

  -- Actualización atómica del registro (reemplaza el efecto previo por el nuevo en una sola fila)
  UPDATE public.transactions
  SET
    account_id = p_account_id,
    destination_account_id = v_effective_dest_id,
    category_id = p_category_id,
    description = p_description,
    amount = v_new_amount,
    transaction_type = p_transaction_type,
    transaction_date = p_transaction_date,
    installment_count = p_installment_count,
    is_installment = p_is_installment,
    is_paid = p_is_paid,
    four_per_thousand_amount = v_new_gmf,
    is_four_per_thousand_applied = COALESCE(p_is_four_per_thousand_applied, FALSE),
    notes = p_notes,
    updated_at = NOW()
  WHERE id = p_transaction_id
    AND user_id = v_user_id
  RETURNING * INTO v_updated_tx;

  -- Garantía explícita de recálculo exacto en TODAS las cuentas afectadas (old_source, old_dest, new_source, new_dest),
  -- idempotente y sin doble conteo porque recalculate_account_balance reconstruye desde initial_balance + movimientos.
  FOR v_account_id IN
    SELECT DISTINCT acc_id
    FROM unnest(ARRAY[
      v_existing_tx.account_id,
      v_existing_tx.destination_account_id,
      p_account_id,
      v_effective_dest_id
    ]) AS acc_id
    WHERE acc_id IS NOT NULL
    ORDER BY acc_id
  LOOP
    PERFORM public.recalculate_account_balance(v_account_id);
  END LOOP;

  RETURN v_updated_tx;
END;
$$;

GRANT EXECUTE ON FUNCTION public.recalculate_account_balance(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_account_balance(UUID) TO service_role;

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
