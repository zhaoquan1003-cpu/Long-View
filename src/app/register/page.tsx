import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";

export default async function RegisterPage() {
  if (await getCurrentUser()) redirect("/chat");
  return (
    <main className="auth-shell">
      <div className="auth-art">
        <div className="auth-brand"><span className="brand-mark">见</span> 长见 LONG VIEW</div>
        <div className="auth-quote">“有人今天坐在树荫下，<br />是因为很久以前种下了树。”</div>
        <div className="auth-caption">建立自己的长期思考空间。</div>
        <div className="auth-art-footer">AI 巴菲特视角 · 基于公开原则的思考练习</div>
      </div>
      <div className="auth-panel">
        <div className="mobile-brand"><span className="brand-mark">见</span> 长见 LONG VIEW</div>
        <AuthForm mode="register" />
        <p className="auth-switch">已有账号？ <Link href="/login">登录</Link></p>
        <p className="auth-disclaimer">AI 模拟顾问，并非沃伦·巴菲特本人，也不构成投资建议。</p>
      </div>
    </main>
  );
}
