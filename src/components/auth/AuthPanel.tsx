"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import {
  forgotPasswordAction,
  passwordLoginAction,
  setPasswordAction,
} from "@/app/actions/authAction";
import { initialAuthActionState } from "@/lib/auth/action-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const authInputClassName =
  "h-11 border-slate-300 bg-white text-base text-slate-950 placeholder:text-slate-400 focus:ring-slate-900 focus-visible:ring-slate-900 md:h-10 md:text-sm";

function SubmitButton({
  idleLabel,
  pendingLabel,
}: {
  idleLabel: string;
  pendingLabel: string;
}) {
  const { pending } = useFormStatus();

  return (
    <Button type="submit" className="min-h-11 w-full" disabled={pending}>
      {pending ? pendingLabel : idleLabel}
    </Button>
  );
}

function Message({
  status,
  message,
}: {
  status: "idle" | "success" | "error";
  message: string | null;
}) {
  if (!message) return null;

  return (
    <p
      className={`rounded-md border px-3 py-2 text-sm ${
        status === "error"
          ? "border-destructive/30 bg-destructive/10 text-destructive"
          : "border-emerald-200 bg-emerald-50 text-emerald-800"
      }`}
    >
      {message}
    </p>
  );
}

export function AuthPanel({
  loginMessage = null,
}: {
  loginMessage?: string | null;
}) {
  const [passwordLoginState, passwordLoginFormAction] = useActionState(
    passwordLoginAction,
    initialAuthActionState,
  );
  const [forgotPasswordState, forgotPasswordFormAction] = useActionState(
    forgotPasswordAction,
    initialAuthActionState,
  );
  const [setPasswordState, setPasswordFormAction] = useActionState(
    setPasswordAction,
    initialAuthActionState,
  );
  const passwordSetup = passwordLoginState.passwordSetup;

  return (
    <section className="auth-panel rounded-lg border border-white/60 bg-white/95 p-4 text-slate-950 shadow-2xl backdrop-blur sm:p-6 md:p-8">
      <div className="space-y-4 sm:space-y-5">
        <div className="space-y-1.5 sm:space-y-2">
          <p className="text-xs font-medium uppercase tracking-[0.2em] text-slate-500 sm:text-sm sm:tracking-[0.28em]">
            Secure Access
          </p>
          <h2 className="text-2xl font-semibold tracking-tight text-slate-950 sm:text-3xl">
            Sign in
          </h2>
          <p className="text-sm leading-6 text-slate-600">
            Use your assigned email and password. First-time Rank-and-File
            employees use their lowercase last name followed by their employee
            number without leading zeroes.
          </p>
        </div>

        {passwordSetup ? (
          <div className="space-y-4">
            <div>
              <h3 className="text-lg font-semibold text-slate-950">
                Set permanent password
              </h3>
              <p className="text-sm text-slate-600">
                Choose a permanent password with at least {passwordSetup.minimumLength} characters.
              </p>
            </div>
            <form action={setPasswordFormAction} className="space-y-4">
              <input type="hidden" name="email" value={passwordSetup.email} />
              <input type="hidden" name="setupToken" value={passwordSetup.token} />
              <div className="space-y-2">
                <Label htmlFor="new-password">Permanent password</Label>
                <Input
                  id="new-password"
                  name="password"
                  type="password"
                  className={authInputClassName}
                  placeholder={`At least ${passwordSetup.minimumLength} characters`}
                  minLength={passwordSetup.minimumLength}
                  required
                />
                {setPasswordState.fieldErrors?.password?.[0] ? (
                  <p className="text-sm text-destructive">
                    {setPasswordState.fieldErrors.password[0]}
                  </p>
                ) : null}
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm password</Label>
                <Input
                  id="confirm-password"
                  name="confirmPassword"
                  type="password"
                  className={authInputClassName}
                  placeholder="Repeat the password"
                  minLength={passwordSetup.minimumLength}
                  required
                />
                {setPasswordState.fieldErrors?.confirmPassword?.[0] ? (
                  <p className="text-sm text-destructive">
                    {setPasswordState.fieldErrors.confirmPassword[0]}
                  </p>
                ) : null}
              </div>
              <Message
                status={setPasswordState.status}
                message={setPasswordState.message}
              />
              <SubmitButton
                idleLabel="Save password and continue"
                pendingLabel="Saving password..."
              />
            </form>
          </div>
        ) : (
          <div className="space-y-5">
            <form action={passwordLoginFormAction} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="login-email">Email</Label>
                <Input
                  id="login-email"
                  name="email"
                  type="email"
                  className={authInputClassName}
                  placeholder="name@company.com"
                  required
                />
                {passwordLoginState.fieldErrors?.email?.[0] ? (
                  <p className="text-sm text-destructive">
                    {passwordLoginState.fieldErrors.email[0]}
                  </p>
                ) : null}
              </div>
              <div className="space-y-2">
                <Label htmlFor="login-password">Password</Label>
                <Input
                  id="login-password"
                  name="password"
                  type="password"
                  className={authInputClassName}
                  placeholder="Enter your password"
                  required
                />
              </div>
              <Message
                status={loginMessage ? "error" : passwordLoginState.status}
                message={loginMessage ?? passwordLoginState.message}
              />
              <SubmitButton idleLabel="Login" pendingLabel="Signing in..." />
            </form>

            <form
              action={forgotPasswordFormAction}
              className="space-y-3 border-t pt-4"
            >
              <div className="space-y-2">
                <Label htmlFor="forgot-email">Forgot password</Label>
                <Input
                  id="forgot-email"
                  name="email"
                  type="email"
                  className={authInputClassName}
                  placeholder="name@company.com"
                  required
                />
              </div>
              <Message
                status={forgotPasswordState.status}
                message={forgotPasswordState.message}
              />
              <SubmitButton
                idleLabel="Request reset"
                pendingLabel="Requesting..."
              />
            </form>
          </div>
        )}
      </div>
    </section>
  );
}
