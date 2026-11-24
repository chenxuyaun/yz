import { useState } from "react";
import { BrandMark } from "../components/BrandMark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authAuthenticate, authForgot, authReset, inTauri } from "../lib/api";

/**
 * 登录页：左玉色面板（极淡制图网格），右侧表单。
 * 真接口走 Rust 命令（`auth_*`），令牌落在 Windows 凭据管理器。
 */
export function LoginPage({ onDone }: { onDone: (email: string) => void }) {
  const [mode, setMode] = useState<"login" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(action: () => Promise<{ email: string } | null>, okText?: string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      if (!result) {
        setMessage({ ok: false, text: "这是浏览器预览，登录需要桌面版" });
        return;
      }
      if (okText) setMessage({ ok: true, text: okText });
      onDone(result.email);
    } catch (cause) {
      setMessage({ ok: false, text: String(cause) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col lg:flex-row">
      <section className="relative hidden w-[46%] flex-col justify-center border-r border-hairline bg-canvas px-16 lg:flex">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.05]"
          style={{
            backgroundImage:
              "linear-gradient(to right, #4A3A4C 1px, transparent 1px), linear-gradient(to bottom, #4A3A4C 1px, transparent 1px)",
            backgroundSize: "32px 32px",
          }}
        />
        <div className="relative">
          <BrandMark size={46} />
          <h1 className="mt-5 text-[44px] font-semibold leading-none tracking-tight text-fg">
            云章
          </h1>
          <div className="mt-4 h-[3px] w-10 rounded-full bg-brand" />
          <p className="mt-5 text-[15px] text-fg-muted">图像工坊</p>
          <p className="mt-2 text-[13px] text-fg-muted/80">描述 · 生成 · 归档</p>
        </div>
        <div className="absolute bottom-8 left-16 text-[11px] text-fg-muted/70">标注 0.1.0</div>
      </section>

      <section className="flex flex-1 items-center justify-center bg-page px-6 py-10">
        <div className="w-[340px]">
          <h2 className="text-[26px] font-semibold tracking-tight text-fg">
            {mode === "login" ? "登录" : "重设密码"}
          </h2>
          <p className="mt-1.5 text-[12px] text-fg-muted">
            {mode === "login" ? "用云章账号继续" : "邮箱收验证码，重设后直接进入"}
          </p>

          <div className="mt-7 space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-[11px] text-fg-muted">邮箱</span>
              <Input
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                className="h-[42px] px-3.5 text-[13px]"
              />
            </label>

            {mode === "login" ? (
              <>
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] text-fg-muted">密码</span>
                    <Button
                      variant="link"
                      onClick={() => {
                        setMode("forgot");
                        setMessage(null);
                      }}
                      className="h-auto p-0 text-[11px] font-normal text-fg-muted hover:text-brand"
                    >
                      忘记密码？
                    </Button>
                  </div>
                  <Input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="至少 8 位"
                    className="h-[42px] px-3.5 text-[13px]"
                  />
                </div>
                <Button
                  disabled={busy || !email || !password}
                  onClick={() => run(() => authAuthenticate("login", email, password))}
                  className="h-[44px] w-full text-[13px] font-medium"
                >
                  {busy ? "正在登录…" : "登录"}
                </Button>
                <div className="text-[11px] text-fg-muted">
                  <span>还没有账号？</span>
                  <Button
                    variant="link"
                    disabled={busy || !email || !password}
                    onClick={() => run(() => authAuthenticate("register", email, password))}
                    className="ml-1 h-auto p-0 text-[11px] font-normal text-fg-muted hover:text-brand"
                  >
                    注册一个
                  </Button>
                </div>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !email}
                  onClick={async () => {
                    setBusy(true);
                    setMessage(null);
                    try {
                      await authForgot(email);
                      setMessage({
                        ok: true,
                        text: "如果这个邮箱已注册，验证码已发出（10 分钟内有效）",
                      });
                    } catch (cause) {
                      setMessage({ ok: false, text: String(cause) });
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  发送验证码
                </Button>
                <label className="block">
                  <span className="mb-1.5 block text-[11px] text-fg-muted">验证码</span>
                  <Input
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="6 位数字"
                    className="h-[42px] px-3.5 text-[13px]"
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[11px] text-fg-muted">新密码</span>
                  <Input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="至少 8 位"
                    className="h-[42px] px-3.5 text-[13px]"
                  />
                </label>
                <Button
                  disabled={busy || !email || !code || !password}
                  onClick={() => run(() => authReset(email, code, password))}
                  className="h-[44px] w-full text-[13px] font-medium"
                >
                  {busy ? "正在提交…" : "重置密码并进入"}
                </Button>
                <Button
                  variant="link"
                  onClick={() => {
                    setMode("login");
                    setMessage(null);
                  }}
                  className="h-auto p-0 text-[11px] font-normal text-fg-muted hover:text-brand"
                >
                  返回登录
                </Button>
              </>
            )}

            {message && (
              <div
                className={`text-[11px] ${message.ok ? "text-fg-muted" : "text-destructive"}`}
              >
                {message.text}
              </div>
            )}
            {!inTauri && (
              <div className="text-[11px] text-fg-muted/70">浏览器预览：登录仅作样式演示</div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
