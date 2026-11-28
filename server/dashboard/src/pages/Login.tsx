import { useState } from "react";
import { api, errorText, type User } from "../api";
import { Button, Field } from "../components/ui";
import { DESKTOP_EMBED, backToHome } from "../embed";

export default function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ user: User }>("POST", "/auth/login", { email, password });
      onLogin(r.user);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login__card" onSubmit={submit}>
        <div className="brand brand--login">
          <span className="brand__mark">GZ</span>
          <span className="brand__name">Game Zone</span>
        </div>
        <h1>Sign in</h1>
        <p className="muted">{DESKTOP_EMBED ? "Operator Dashboard — sign in with your operator account." : "Machine operators and administrators."}</p>
        <Field label="Email">
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Password">
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        {error && <div className="state state--error">{error}</div>}
        <Button type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
        <p className="note">Dashboard for virtual-points game machines. No money is handled here.</p>
        {DESKTOP_EMBED && (
          <Button type="button" variant="ghost" onClick={backToHome}>
            Back to Home
          </Button>
        )}
      </form>
    </div>
  );
}
