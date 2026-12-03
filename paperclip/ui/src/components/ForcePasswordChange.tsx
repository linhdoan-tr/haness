import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { authApi } from "@/api/auth";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { PaperclipLockup } from "@/components/PaperclipLockup";
import { ThemeToggle } from "@/components/ThemeToggle";

const MIN_PASSWORD_LENGTH = 8;

/**
 * Full-screen gate shown when the signed-in account still has
 * `mustChangePassword` set (the seeded first-run admin). The app stays blocked
 * until the password is changed; the server clears the flag automatically on a
 * successful change, so `onChanged` just refreshes the session.
 */
export function ForcePasswordChange({ onChanged }: { onChanged: () => void }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const errorId = "force-password-error";

  const mutation = useMutation({
    mutationFn: () => authApi.changePassword({ currentPassword, newPassword }),
    onSuccess: () => {
      setError(null);
      onChanged();
    },
    onError: (err) => setError(describeError(err).body),
  });

  const validate = (): string | null => {
    if (!currentPassword) return "Enter your current password.";
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return `New password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
    }
    if (newPassword === currentPassword) return "Choose a password different from the current one.";
    if (newPassword !== confirmPassword) return "The new passwords do not match.";
    return null;
  };

  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background">
      <div className="absolute top-4 right-4 z-10">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md px-8 py-12">
        <div className="mb-8">
          <PaperclipLockup className="h-5 w-auto" />
        </div>
        <h1 className="text-xl font-semibold">Set a new password</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          This account is using a default password. Choose a new one to continue.
        </p>

        <form
          className="mt-6 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (mutation.isPending) return;
            const problem = validate();
            if (problem) {
              setError(problem);
              return;
            }
            setError(null);
            mutation.mutate();
          }}
        >
          <div>
            <label htmlFor="current-password" className="text-xs text-muted-foreground mb-1 block">
              Current password
            </label>
            <input
              id="current-password"
              name="current-password"
              type="password"
              className="w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50"
              value={currentPassword}
              onChange={(event) => { setCurrentPassword(event.target.value); if (error) setError(null); }}
              autoComplete="current-password"
              required
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              autoFocus
            />
          </div>
          <div>
            <label htmlFor="new-password" className="text-xs text-muted-foreground mb-1 block">
              New password
            </label>
            <input
              id="new-password"
              name="new-password"
              type="password"
              className="w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50"
              value={newPassword}
              onChange={(event) => { setNewPassword(event.target.value); if (error) setError(null); }}
              autoComplete="new-password"
              required
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </div>
          <div>
            <label htmlFor="confirm-password" className="text-xs text-muted-foreground mb-1 block">
              Confirm new password
            </label>
            <input
              id="confirm-password"
              name="confirm-password"
              type="password"
              className="w-full rounded-md border border-border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50"
              value={confirmPassword}
              onChange={(event) => { setConfirmPassword(event.target.value); if (error) setError(null); }}
              autoComplete="new-password"
              required
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </div>
          {error && (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={mutation.isPending} className="w-full">
            {mutation.isPending ? "Saving…" : "Save new password"}
          </Button>
        </form>
      </div>
    </div>
  );
}
