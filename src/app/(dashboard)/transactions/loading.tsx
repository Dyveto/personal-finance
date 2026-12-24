import { RouteSkeleton } from "@/components/shared/RouteSkeleton";

export default function TransactionsLoading() {
  return <RouteSkeleton cards={3} rows={6} />;
}
