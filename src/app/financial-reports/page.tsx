import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { FinancialReportWorkbench } from "@/components/financial-report-workbench";
import { getCurrentUser } from "@/lib/auth";
import "../financial-reports.css";

export const metadata: Metadata = {
  title: "财报排雷 · 长见 Long View",
  description: "围绕上市公司年报中的报表、附注和跨年变化开展证据化研究。",
};

export default async function FinancialReportsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <FinancialReportWorkbench user={{ id: user.id, email: user.email, role: user.role }} />;
}
