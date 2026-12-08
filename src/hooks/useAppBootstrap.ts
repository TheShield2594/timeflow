import { useState, useEffect, useCallback } from "react";
import type { CurrentUser } from "../types";
import { initCurrentUser } from "../services/userService";

interface BootstrapResult {
  user: CurrentUser | null;
  authError: string | null;
  /** Run sign-in again after a failure, without reloading the page. */
  retry: () => void;
}

export function useAppBootstrap(): BootstrapResult {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Bumped by retry(); the effect re-runs on it. initCurrentUser only caches a
  // success, so a second call really does ask the host again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    initCurrentUser()
      .then((u) => { if (live) setUser(u); })
      .catch((err) => { if (live) setAuthError(err instanceof Error ? err.message : "Sign-in failed"); });
    return () => { live = false; };
  }, [attempt]);

  const retry = useCallback(() => {
    setAuthError(null);
    setAttempt((n) => n + 1);
  }, []);

  return { user, authError, retry };
}
