-- Migration: Préstamos por cobrar (loans / loan_repayments), devoluciones no-ingreso y Bolsillos (account_pockets)
-- Todos los montos usan NUMERIC(12,2), RLS estricto por user_id y validación de integridad.

-- 1. Marcas en transactions para excluir devoluciones y capital de préstamo de ingresos/gastos reales
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS is_reimbursement BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_loan_principal BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS transactions_reimbursement_idx
  ON public.transactions(user_id, is_reimbursement)
  WHERE is_reimbursement = TRUE;

CREATE INDEX IF NOT EXISTS transactions_loan_principal_idx
  ON public.transactions(user_id, is_loan_principal)
  WHERE is_loan_principal = TRUE;

-- 2. Tabla de préstamos por cobrar (public.loans)
CREATE TABLE IF NOT EXISTS public.loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL,
  borrower_name TEXT NOT NULL CHECK (char_length(trim(borrower_name)) >= 1),
  principal_amount NUMERIC(12,2) NOT NULL CHECK (principal_amount > 0),
  interest_rate NUMERIC(7,4) NOT NULL DEFAULT 0 CHECK (interest_rate >= 0 AND interest_rate <= 200),
  interest_mode TEXT NOT NULL DEFAULT 'none' CHECK (interest_mode IN ('none', 'simple', 'fixed')),
  total_installments INTEGER NOT NULL DEFAULT 1 CHECK (total_installments >= 1),
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'partially_paid', 'paid', 'defaulted', 'cancelled')),
  disbursement_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT loans_unique_owner_id UNIQUE (user_id, id),
  CONSTRAINT loans_account_owner
    FOREIGN KEY (user_id, account_id)
    REFERENCES public.accounts(user_id, id)
);

CREATE INDEX IF NOT EXISTS loans_user_status_idx
  ON public.loans(user_id, status);

CREATE INDEX IF NOT EXISTS loans_account_idx
  ON public.loans(account_id);

DROP TRIGGER IF EXISTS loans_updated_at ON public.loans;
CREATE TRIGGER loans_updated_at
  BEFORE UPDATE ON public.loans
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- 3. Tabla de cobros/abonos de préstamos (public.loan_repayments)
CREATE TABLE IF NOT EXISTS public.loan_repayments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  loan_id UUID NOT NULL,
  account_id UUID NOT NULL,
  principal_paid NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (principal_paid >= 0),
  interest_paid NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (interest_paid >= 0),
  total_paid NUMERIC(12,2) NOT NULL CHECK (total_paid > 0),
  payment_date DATE NOT NULL,
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT loan_repayments_amounts_check
    CHECK (total_paid = principal_paid + interest_paid),

  CONSTRAINT loan_repayments_loan_owner
    FOREIGN KEY (user_id, loan_id)
    REFERENCES public.loans(user_id, id)
    ON DELETE CASCADE,

  CONSTRAINT loan_repayments_account_owner
    FOREIGN KEY (user_id, account_id)
    REFERENCES public.accounts(user_id, id)
);

CREATE INDEX IF NOT EXISTS loan_repayments_loan_idx
  ON public.loan_repayments(loan_id, payment_date DESC);

CREATE INDEX IF NOT EXISTS loan_repayments_user_idx
  ON public.loan_repayments(user_id);

-- 4. Tabla de bolsillos por cuenta (public.account_pockets)
CREATE TABLE IF NOT EXISTS public.account_pockets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 1),
  target_amount NUMERIC(12,2) CHECK (target_amount IS NULL OR target_amount > 0),
  allocated_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0),
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT account_pockets_account_owner
    FOREIGN KEY (user_id, account_id)
    REFERENCES public.accounts(user_id, id)
    ON DELETE CASCADE,

  CONSTRAINT account_pockets_unique_name
    UNIQUE (user_id, account_id, name)
);

CREATE INDEX IF NOT EXISTS account_pockets_account_idx
  ON public.account_pockets(account_id)
  WHERE is_archived = FALSE;

CREATE INDEX IF NOT EXISTS account_pockets_user_idx
  ON public.account_pockets(user_id);

DROP TRIGGER IF EXISTS account_pockets_updated_at ON public.account_pockets;
CREATE TRIGGER account_pockets_updated_at
  BEFORE UPDATE ON public.account_pockets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Trigger de validación para evitar asignar en bolsillos más dinero del saldo de la cuenta
CREATE OR REPLACE FUNCTION public.validate_account_pocket_allocation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_type TEXT;
  v_account_balance NUMERIC(12,2);
  v_other_pockets_sum NUMERIC(12,2) := 0;
  v_new_total NUMERIC(12,2);
BEGIN
  IF NEW.is_archived THEN
    RETURN NEW;
  END IF;

  SELECT account_type, current_balance
  INTO v_account_type, v_account_balance
  FROM public.accounts
  WHERE id = NEW.account_id
    AND user_id = NEW.user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not found or access denied';
  END IF;

  IF v_account_type = 'credit_card' THEN
    RAISE EXCEPTION 'Credit card accounts cannot have savings pockets';
  END IF;

  SELECT COALESCE(SUM(allocated_amount), 0)
  INTO v_other_pockets_sum
  FROM public.account_pockets
  WHERE account_id = NEW.account_id
    AND user_id = NEW.user_id
    AND is_archived = FALSE
    AND id <> NEW.id;

  v_new_total := v_other_pockets_sum + NEW.allocated_amount;

  IF v_new_total > v_account_balance THEN
    RAISE EXCEPTION 'Total allocated in pockets (%) exceeds account balance (%)', v_new_total, v_account_balance;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_account_pocket_allocation ON public.account_pockets;
CREATE TRIGGER trg_validate_account_pocket_allocation
  BEFORE INSERT OR UPDATE OF allocated_amount, is_archived, account_id ON public.account_pockets
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_account_pocket_allocation();

-- 5. Habilitar RLS estricto en loans, loan_repayments y account_pockets
ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loan_repayments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_pockets ENABLE ROW LEVEL SECURITY;

-- Políticas RLS para public.loans
DROP POLICY IF EXISTS "loans_select_own" ON public.loans;
CREATE POLICY "loans_select_own" ON public.loans
  FOR SELECT USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "loans_insert_own" ON public.loans;
CREATE POLICY "loans_insert_own" ON public.loans
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "loans_update_own" ON public.loans;
CREATE POLICY "loans_update_own" ON public.loans
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "loans_delete_own" ON public.loans;
CREATE POLICY "loans_delete_own" ON public.loans
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Políticas RLS para public.loan_repayments
DROP POLICY IF EXISTS "loan_repayments_select_own" ON public.loan_repayments;
CREATE POLICY "loan_repayments_select_own" ON public.loan_repayments
  FOR SELECT USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "loan_repayments_insert_own" ON public.loan_repayments;
CREATE POLICY "loan_repayments_insert_own" ON public.loan_repayments
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "loan_repayments_update_own" ON public.loan_repayments;
CREATE POLICY "loan_repayments_update_own" ON public.loan_repayments
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "loan_repayments_delete_own" ON public.loan_repayments;
CREATE POLICY "loan_repayments_delete_own" ON public.loan_repayments
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

-- Políticas RLS para public.account_pockets
DROP POLICY IF EXISTS "account_pockets_select_own" ON public.account_pockets;
CREATE POLICY "account_pockets_select_own" ON public.account_pockets
  FOR SELECT USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "account_pockets_insert_own" ON public.account_pockets;
CREATE POLICY "account_pockets_insert_own" ON public.account_pockets
  FOR INSERT WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "account_pockets_update_own" ON public.account_pockets;
CREATE POLICY "account_pockets_update_own" ON public.account_pockets
  FOR UPDATE USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "account_pockets_delete_own" ON public.account_pockets;
CREATE POLICY "account_pockets_delete_own" ON public.account_pockets
  FOR DELETE USING ((SELECT auth.uid()) = user_id);

NOTIFY pgrst, 'reload schema';
