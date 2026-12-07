import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/chat");
  return (
    <main className="auth-shell">
      <div className="auth-art">
        <div className="auth-brand"><span className="brand-mark">见</span> 长见 LONG VIEW</div>
        <div className="auth-quote">“价格是你付出的。<br />价值是你得到的。”</div>
        <div className="auth-caption">用更长的时间尺度，重新看待眼前的选择。</div>
        <div className="auth-art-footer">AI 巴菲特视角 · 基于公开原则的思考练习</div>
      </div>
      <div className="auth-panel">
        <div className="mobile-brand"><span className="brand-mark">见</span> 长见 LONG VIEW</div>
        <AuthForm mode="login" />
        <p className="auth-switch">还没有账号？ <Link href="/register">创建账号</Link></p>
        <p className="auth-disclaimer">AI 模拟顾问，并非沃伦·巴菲特本人，也不构成投资建议。</p>
      </div>
    </main>
  );
}
