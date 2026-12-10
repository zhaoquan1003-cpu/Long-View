import type { Metadata } from "next";
import "./globals.css";
import "./workspace.css";
import "./analysis.css";
import "./valuation.css";
import "./financial-reports.css";

export const metadata: Metadata = {
  title: "长见 · Long View | 巴菲特视角对话与股票分析",
  description: "从长期主义与企业所有者视角思考重要决策。",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
