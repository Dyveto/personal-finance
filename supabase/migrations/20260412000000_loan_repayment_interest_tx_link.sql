-- Migration: Enlace opcional a transacción de interés en loan_repayments para reversión atómica completa
ALTER TABLE public.loan_repayments
  ADD COLUMN IF NOT EXISTS interest_transaction_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL;

NOTIFY pgrst, 'reload schema';
