"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react";
import { ApiError, readableError, requestJson } from "./chat-session";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isRegister = mode === "register";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const credentials = { email, password };
      try {
        await requestJson(`/api/auth/${isRegister ? "register" : "login"}`, "POST", credentials, true);
      } catch (reason) {
        if (!isRegister || !(reason instanceof ApiError) || reason.status !== 409) throw reason;
        await requestJson("/api/auth/login", "POST", credentials, true);
      }
      router.push("/chat");
      router.refresh();
    } catch (caught) {
      setError(readableError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-form-wrap">
      <div className="eyebrow">CHANGJIAN · LONG VIEW</div>
      <h1>{isRegister ? "开始一场" : "欢迎回来"}<br />{isRegister && <em>更长远的思考。</em>}</h1>
      <p className="auth-intro">{isRegister ? "创建你的私人思考空间。" : "登录，继续从长期主义的角度思考。"}</p>
      <form className="auth-form" onSubmit={submit}>
        <label htmlFor="email">邮箱地址</label>
        <div className="input-wrap"><Mail size={17} /><input id="email" type="email" autoComplete="email" placeholder="name@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} /></div>
        <label htmlFor="password">密码</label>
        <div className="input-wrap"><LockKeyhole size={17} /><input id="password" type={showPassword ? "text" : "password"} autoComplete={isRegister ? "new-password" : "current-password"} placeholder="至少 10 个字符" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={10} maxLength={128} /><button className="icon-button" type="button" aria-label={showPassword ? "隐藏密码" : "显示密码"} onClick={() => setShowPassword((value) => !value)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>
        {error && <div className="form-error">{error}</div>}
        <button className="primary-button auth-submit" type="submit" disabled={busy}>{busy ? "请稍候…" : isRegister ? "创建账号" : "登录"}<ArrowRight size={17} /></button>
      </form>
    </div>
  );
}
