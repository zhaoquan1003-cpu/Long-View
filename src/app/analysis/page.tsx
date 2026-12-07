import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { StockAnalysisApp } from "@/components/stock-analysis-app";
import { getCurrentUser } from "@/lib/auth";

export const metadata: Metadata = {
  title: "股票分析 · 长见 Long View",
  description: "输入股票名称，按价值投资框架生成一份有结论的研究报告。",
};

export default async function AnalysisPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <StockAnalysisApp user={{ id: user.id, email: user.email, role: user.role }} />;
}
