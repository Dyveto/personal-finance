import { createClient } from "@/lib/supabase/server";
import { listAccounts } from "@/features/accounts/actions/account-actions";
import { listTransactions } from "@/features/transactions/actions/transaction-actions";
import { listCategories } from "@/features/categories/actions/category-actions";
import { listAllStatements } from "@/features/credit-cards/actions/statement-actions";
import { getDashboardLayout } from "@/features/dashboard/actions/dashboard-actions";
import { listLoans } from "@/features/loans/actions/loan-actions";
import { listAccountPockets } from "@/features/accounts/actions/pocket-actions";
import { calculateDashboardFinancialMetrics } from "@/lib/finance/loans-and-metrics";
import { addMoney, subtractMoney, roundMoney, compareMoney } from "@/lib/finance/money";
import type {
  MonthlyFlowItem,
  CategoryExpenseItem,
} from "@/features/dashboard/components/FinancialCharts";
import {
  projectPendingInstallments,
  type ProjectedInstallment,
} from "@/lib/finance/projections";
import { WelcomeHubDashboard } from "@/features/dashboard/components/WelcomeHubDashboard";

export default async function DashboardPage() {
  const supabase = createClient();
  // Consumir Server Actions concurrentemente
  const [
    authUserResult,
    accountsResult,
    transactionsResult,
    categoriesResult,
    statementsResult,
    layoutResult,
    loansResult,
    pocketsResult,
  ] = await Promise.all([
    supabase.auth.getUser(),
    listAccounts(),
    listTransactions({ limit: 300 }),
    listCategories(),
    listAllStatements(),
    getDashboardLayout(),
    listLoans(),
    listAccountPockets(),
  ]);

  const userId = authUserResult.data?.user?.id ?? null;
  const accounts = accountsResult.success ? accountsResult.data : [];
  const transactions = transactionsResult.success ? transactionsResult.data : [];
  const categories = categoriesResult.success ? categoriesResult.data : [];
  const statements = statementsResult.success ? statementsResult.data : [];
  const initialLayout = layoutResult.success ? layoutResult.data : null;
  const layoutLoadError =
    !layoutResult.success &&
    !(typeof layoutResult.error === "string" && layoutResult.error.includes("Unauthorized"));
  const loans = loansResult.success ? loansResult.data : [];
  const pockets = pocketsResult.success ? pocketsResult.data : [];
  const allRepayments = loans.flatMap((l) => l.repayments || []);

  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;

  const dashboardMetrics = calculateDashboardFinancialMetrics({
    transactions,
    startDate: monthStart,
    endDate: todayIso,
    loans,
    repayments: allRepayments,
  });

  const authRequired =
    (!accountsResult.success && typeof accountsResult.error === "string" && accountsResult.error.includes("Unauthorized")) ||
    (!transactionsResult.success && typeof transactionsResult.error === "string" && transactionsResult.error.includes("Unauthorized"));

  // Mapas auxiliares
  const accountsMap = new Map(accounts.map((a) => [a.id, a]));
  const categoriesMap = new Map(categories.map((c) => [c.id, c.name]));

  // Cálculos financieros distinguiendo dinero disponible vs deuda en tarjetas
  let availableMoney = "0.00";
  let creditDebt = "0.00";
  let totalCreditLimit = "0.00";

  for (const acc of accounts) {
    const balStr = roundMoney(acc.current_balance);
    if (acc.account_type === "cash" || acc.account_type === "bank") {
      availableMoney = addMoney(availableMoney, balStr);
    } else if (acc.account_type === "credit_card") {
      creditDebt = addMoney(creditDebt, balStr);
      if (acc.credit_limit) {
        totalCreditLimit = addMoney(totalCreditLimit, roundMoney(acc.credit_limit));
      }
    }
  }

  let totalAllocatedInPockets = "0.00";
  let activePocketsCount = 0;
  for (const pocket of pockets) {
    if (!pocket.is_archived) {
      totalAllocatedInPockets = addMoney(totalAllocatedInPockets, roundMoney(pocket.allocated_amount));
      activePocketsCount += 1;
    }
  }
  const rawFreeAvailable = subtractMoney(availableMoney, totalAllocatedInPockets);
  const freeAvailableMoney =
    compareMoney(rawFreeAvailable, "0.00") > 0 ? rawFreeAvailable : "0.00";
  const pocketsSummary = {
    totalAllocated: totalAllocatedInPockets,
    freeAvailable: freeAvailableMoney,
    activePocketsCount,
  };

  // 1. Datos para Gráfico de Flujo Mensual (Ingresos vs. Gastos)
  const monthlyFlowMap = new Map<string, { income: number; expense: number }>();
  for (const tx of transactions) {
    const monthKey = tx.transaction_date.slice(0, 7); // YYYY-MM
    const current = monthlyFlowMap.get(monthKey) || { income: 0, expense: 0 };
    if (tx.is_reimbursement) {
      monthlyFlowMap.set(monthKey, current);
      continue;
    }
    if (tx.transaction_type === "transfer" || tx.is_loan_principal) {
      const gmf =
        tx.is_four_per_thousand_applied && tx.four_per_thousand_amount
          ? Number(tx.four_per_thousand_amount)
          : 0;
      current.expense += gmf;
    } else if (tx.transaction_type === "income") {
      current.income += tx.amount;
    } else {
      current.expense += tx.amount;
    }
    monthlyFlowMap.set(monthKey, current);
  }

  const monthlyData: MonthlyFlowItem[] = Array.from(monthlyFlowMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([month, data]) => ({
      month,
      income: parseFloat(data.income.toFixed(2)),
      expense: parseFloat(data.expense.toFixed(2)),
    }));

  // 2. Datos para Gráfico de Categorías de Gastos
  const categoryExpenseMap = new Map<string, number>();
  for (const tx of transactions) {
    if (tx.transaction_type === "expense" && !tx.is_reimbursement && !tx.is_loan_principal) {
      const catName = categoriesMap.get(tx.category_id) || "Otros Gastos";
      categoryExpenseMap.set(catName, (categoryExpenseMap.get(catName) || 0) + tx.amount);
    }
  }

  const categoryData: CategoryExpenseItem[] = Array.from(categoryExpenseMap.entries())
    .sort(([, a], [, b]) => b - a)
    .slice(0, 6)
    .map(([name, value]) => ({
      name,
      value: parseFloat(value.toFixed(2)),
    }));

  // 3. Proyección de Compras (1 cuota y diferidas) en Tarjetas de Crédito
  const allProjections: ProjectedInstallment[] = [];
  for (const tx of transactions) {
    if (tx.transaction_type === "expense" && !tx.is_reimbursement && !tx.is_loan_principal) {
      const card = accountsMap.get(tx.account_id);
      if (
        card &&
        card.account_type === "credit_card" &&
        card.closing_day &&
        card.payment_due_day
      ) {
        const projected = projectPendingInstallments(tx, {
          id: card.id,
          name: card.name,
          closing_day: card.closing_day,
          payment_due_day: card.payment_due_day,
        });
        allProjections.push(...projected);
      }
    }
  }

  return (
    <WelcomeHubDashboard
      userId={userId}
      accounts={accounts}
      transactions={transactions}
      categories={categories}
      statements={statements}
      initialLayout={initialLayout}
      layoutLoadError={layoutLoadError}
      loans={loans}
      pocketsSummary={pocketsSummary}
      dashboardMetrics={dashboardMetrics}
      authRequired={authRequired}
      availableMoney={availableMoney}
      creditDebt={creditDebt}
      totalCreditLimit={totalCreditLimit}
      monthlyData={monthlyData}
      categoryData={categoryData}
      allProjections={allProjections}
    />
  );
}
