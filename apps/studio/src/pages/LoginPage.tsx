import { useEffect, useState, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound, Lock, Mail, Moon, Sun } from "lucide-react";
import loginHero from "../assets/login-hero.jpg";
import yuncaiLogo from "../assets/yuncai-logo.jpg";
import { authAuthenticate, authForgot, authReset, inTauri } from "../lib/api";
import {
  getAccentPreset,
  loadSavedAccentId,
  loadSavedThemeMode,
  persistYuncaiTheme,
  YUNCAI_ACCENT_PRESETS,
  type YuncaiAccentId,
  type YuncaiThemeMode,
} from "../lib/theme-presets";

type AuthMode = "login" | "register" | "forgot";

/**
 * 1:1 还原用户定稿设计图：
 * - 外层柔和冷灰白底 + 居中大圆角悬浮双栏卡
 * - 左侧全出血阳光工作室摄影图（右侧平滑圆角）+ 左上角独立新 Logo + 左下角极简标语
 * - 右侧左对齐标题 + 全圆角胶囊切换 + 浅灰无边框感图标输入框 + 实色主按钮 + 底部找回密码
 */
export function LoginPage({ onDone }: { onDone: (email: string) => void }) {
  const [themeMode, setThemeMode] = useState<YuncaiThemeMode>(() => loadSavedThemeMode());
  const [accentId, setAccentId] = useState<YuncaiAccentId>(() => loadSavedAccentId());

  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const isDark = themeMode === "dark";
  const accent = getAccentPreset(accentId);

  useEffect(() => {
    persistYuncaiTheme(themeMode, accentId);
  }, [themeMode, accentId]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  function switchMode(next: AuthMode) {
    setMode(next);
    setMessage(null);
  }

  async function runAuth(action: () => Promise<{ email: string } | null>, okText?: string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      if (!result) {
        setMessage({ ok: false, text: "当前为浏览器预览模式，真实登录需要在桌面版运行" });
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

  async function handleSendCode() {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setMessage({ ok: false, text: "请先输入注册邮箱" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await authForgot(cleanEmail);
      setCooldown(60);
      setMessage({
        ok: true,
        text: "如果该邮箱已注册，6 位验证码已发送（10 分钟内有效）",
      });
    } catch (cause) {
      setMessage({ ok: false, text: String(cause) });
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setMessage({ ok: false, text: "请输入邮箱地址" });
      return;
    }
    if (mode === "login") {
      if (!password) {
        setMessage({ ok: false, text: "请输入密码" });
        return;
      }
      void runAuth(() => authAuthenticate("login", cleanEmail, password));
      return;
    }
    if (mode === "register") {
      if (password.length < 8) {
        setMessage({ ok: false, text: "密码至少需要 8 位字符" });
        return;
      }
      if (password !== confirmPassword) {
        setMessage({ ok: false, text: "两次输入的密码不一致" });
        return;
      }
      void runAuth(() => authAuthenticate("register", cleanEmail, password), "注册成功，正在进入…");
      return;
    }
    if (!code.trim()) {
      setMessage({ ok: false, text: "请输入 6 位验证码" });
      return;
    }
    if (password.length < 8) {
      setMessage({ ok: false, text: "新密码至少需要 8 位字符" });
      return;
    }
    void runAuth(() => authReset(cleanEmail, code.trim(), password), "密码已重设，正在进入…");
  }

  const primaryBg = isDark
    ? accent.solidDark
    : accentId === "mono"
      ? "#1F2124"
      : accent.solidLight;
  const primaryFg = isDark ? accent.fgOnDark : accent.fgOnLight;

  const outerBg = isDark ? "bg-[#0C0E13] text-[#F3F4F6]" : "bg-[#F2F4F8] text-[#111318]";
  const shellBg = isDark
    ? "bg-[#141720] shadow-[0_28px_80px_rgba(0,0,0,0.55)] ring-1 ring-white/8"
    : "bg-[#FFFFFF] shadow-[0_24px_68px_rgba(15,23,42,0.10)] ring-1 ring-black/[0.04]";
  const mutedText = isDark ? "text-[#8C93A4]" : "text-[#7A8291]";
  const segTrack = isDark ? "bg-[#1D212D]" : "bg-[#F1F2F6]";
  const segActive = isDark
    ? "bg-[#2A3040] text-white shadow-sm"
    : "bg-white text-[#111318] shadow-[0_2px_8px_rgba(15,23,42,0.08)]";
  const inputBg = isDark
    ? "bg-[#1C202B] text-[#F3F4F6] placeholder:text-[#656C7E] focus:bg-[#181C26] focus:ring-1 focus:ring-white/20"
    : "bg-[#F1F2F6] text-[#111318] placeholder:text-[#8E95A5] focus:bg-white focus:ring-1 focus:ring-[#111318]/20";

  return (
    <div
      className={`flex min-h-screen w-full items-center justify-center p-3 transition-colors duration-200 sm:p-6 md:p-8 ${outerBg}`}
      style={{ fontFamily: '"Inter", "Noto Sans SC", "PingFang SC", "Segoe UI", sans-serif' }}
    >
      <div className={`grid w-full max-w-[960px] overflow-hidden rounded-[24px] min-[520px]:min-h-[480px] min-[520px]:grid-cols-[48%_52%] md:min-h-[550px] ${shellBg}`}>
        {/* 左侧：全出血阳光彩窗工作室大图（右侧带圆角收边，还原设计图） */}
        <div className="relative hidden overflow-hidden rounded-r-[22px] bg-[#16181E] min-[520px]:block">
          <img
            src={loginHero}
            alt="云章创作空间"
            className="h-full w-full object-cover object-[35%_center]"
          />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/55 via-black/20 to-transparent" />

          {/* 左上角独立悬浮新 Logo */}
          <img
            src={yuncaiLogo}
            alt="云章 Logo"
            className="absolute left-5 top-5 h-11 w-11 rounded-[13px] object-cover shadow-[0_10px_24px_rgba(0,0,0,0.3)] ring-1 ring-white/15 md:left-6 md:top-6 md:h-12 md:w-12 md:rounded-[14px]"
          />

          {/* 左下角极简标语 */}
          <div className="absolute bottom-5 left-5 flex items-center gap-2 text-[12px] font-medium tracking-[0.06em] text-white/95 drop-shadow-sm md:left-6 md:text-[13px]">
            <span>创作</span>
            <span className="opacity-70">·</span>
            <span>探索</span>
            <span className="opacity-70">·</span>
            <span>灵感</span>
          </div>
        </div>

        {/* 右侧：干净通透登录注册区 */}
        <div className="relative flex flex-col justify-between px-6 py-6 sm:px-8 sm:py-7 md:px-12 md:py-8">
          {/* 右上角低调主题色圆点 + 明暗切换 */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 min-[520px]:invisible">
              <img src={yuncaiLogo} alt="云章" className="h-8 w-8 rounded-xl object-cover" />
              <span className="text-[15px] font-semibold">云章</span>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5" title="切换主题色">
                {YUNCAI_ACCENT_PRESETS.map((preset) => {
                  const active = preset.id === accentId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setAccentId(preset.id)}
                      title={preset.name}
                      aria-label={`主题色：${preset.name}`}
                      className={`h-3 w-3 rounded-full transition-transform ${
                        active ? "scale-115" : "opacity-55 hover:scale-105 hover:opacity-100"
                      }`}
                      style={{
                        backgroundColor: preset.swatch,
                        boxShadow: active
                          ? `0 0 0 2px ${isDark ? "#141720" : "#FFFFFF"}, 0 0 0 3.5px ${preset.swatch}`
                          : undefined,
                      }}
                    />
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setThemeMode((prev) => (prev === "dark" ? "light" : "dark"))}
                aria-label={isDark ? "切换浅色模式" : "切换深色模式"}
                title={isDark ? "切换浅色模式" : "切换深色模式"}
                className={`ml-1 grid h-7 w-7 place-items-center rounded-full transition-colors ${
                  isDark
                    ? "bg-white/5 text-slate-300 hover:bg-white/10"
                    : "bg-[#F1F2F6] text-slate-600 hover:bg-[#E5E7EB]"
                }`}
              >
                {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          {/* 表单主体 */}
          <div className="mx-auto my-auto w-full max-w-[360px] py-6">
            <h1 className="text-[30px] font-bold leading-tight tracking-tight">
              {mode === "login"
                ? "欢迎回来"
                : mode === "register"
                  ? "创建账号"
                  : "重设密码"}
            </h1>
            <p className={`mt-2 text-[13px] ${mutedText}`}>
              {mode === "login"
                ? "登录云章，继续你的创作旅程"
                : mode === "register"
                  ? "使用邮箱注册，开启你的创作旅程"
                  : "输入注册邮箱，通过验证码重设登录密码"}
            </p>

            {/* 全圆角胶囊切换 */}
            {mode !== "forgot" && (
              <div className={`mt-6 grid grid-cols-2 rounded-full p-1 text-[13px] font-medium ${segTrack}`}>
                <button
                  type="button"
                  onClick={() => switchMode("login")}
                  className={`rounded-full py-2 transition-all ${mode === "login" ? segActive : mutedText}`}
                >
                  登录
                </button>
                <button
                  type="button"
                  onClick={() => switchMode("register")}
                  className={`rounded-full py-2 transition-all ${mode === "register" ? segActive : mutedText}`}
                >
                  注册
                </button>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
              {/* 邮箱 */}
              <div className="relative">
                <Mail className={`pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                <input
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="邮箱地址"
                  className={`h-11 w-full rounded-[12px] pl-10 pr-4 text-[13px] outline-none transition-all ${inputBg}`}
                />
              </div>

              {/* 找回密码验证码行 */}
              {mode === "forgot" && (
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <KeyRound className={`pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                    <input
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="6 位数字验证码"
                      className={`h-11 w-full rounded-[12px] pl-10 pr-3 text-[13px] outline-none transition-all ${inputBg}`}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy || !email.trim() || cooldown > 0}
                    onClick={() => { void handleSendCode(); }}
                    className={`h-11 shrink-0 rounded-[12px] px-3.5 text-[12px] font-medium transition-colors disabled:opacity-45 ${
                      isDark
                        ? "bg-[#222736] text-slate-200 hover:bg-[#2B3144]"
                        : "bg-[#EAECEF] text-[#374151] hover:bg-[#DFE3E8]"
                    }`}
                  >
                    {cooldown > 0 ? `${cooldown}s` : "发送验证码"}
                  </button>
                </div>
              )}

              {/* 密码 */}
              <div className="relative">
                <Lock className={`pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                <input
                  type={showPassword ? "text" : "password"}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === "forgot" ? "设置新密码（至少 8 位）" : "密码"}
                  className={`h-11 w-full rounded-[12px] pl-10 pr-10 text-[13px] outline-none transition-all ${inputBg}`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  className={`absolute right-3 top-1/2 -translate-y-1/2 p-1 ${mutedText}`}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>

              {/* 注册模式：确认密码 */}
              {mode === "register" && (
                <div className="relative">
                  <Lock className={`pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 ${mutedText}`} />
                  <input
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="确认密码"
                    className={`h-11 w-full rounded-[12px] pl-10 pr-4 text-[13px] outline-none transition-all ${inputBg}`}
                  />
                </div>
              )}

              {message && (
                <p
                  className={`rounded-[10px] px-3 py-2 text-[12px] leading-relaxed ${
                    message.ok
                      ? isDark ? "bg-emerald-500/10 text-emerald-300" : "bg-emerald-50 text-emerald-700"
                      : isDark ? "bg-rose-500/10 text-rose-300" : "bg-rose-50 text-rose-600"
                  }`}
                >
                  {message.text}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="mt-2 h-11 w-full rounded-[12px] text-[14px] font-medium transition-opacity hover:opacity-90 active:scale-[0.99] disabled:opacity-50"
                style={{ backgroundColor: primaryBg, color: primaryFg }}
              >
                {busy
                  ? "处理中…"
                  : mode === "login"
                    ? "登录"
                    : mode === "register"
                      ? "注册"
                      : "重设密码并进入"}
              </button>
            </form>

            {/* 底部居中链接（还原设计图底部 Forgot your password? 位置） */}
            <div className="mt-5 text-center">
              {mode === "login" ? (
                <button
                  type="button"
                  onClick={() => switchMode("forgot")}
                  className={`text-[12px] transition-colors hover:underline ${mutedText}`}
                >
                  忘记密码？
                </button>
              ) : mode === "forgot" ? (
                <button
                  type="button"
                  onClick={() => switchMode("login")}
                  className={`text-[12px] transition-colors hover:underline ${mutedText}`}
                >
                  返回登录
                </button>
              ) : (
                <span className={`text-[11px] ${mutedText}`}>
                  {inTauri ? "注册后自动登录，凭据加密存于本机" : "浏览器预览模式"}
                </span>
              )}
            </div>
          </div>

          <div className="h-2" />
        </div>
      </div>
    </div>
  );
}
