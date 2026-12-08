import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useAppBootstrap } from "./useAppBootstrap";
import * as userService from "../services/userService";
import type { CurrentUser } from "../types";

vi.mock("../services/userService", () => ({ initCurrentUser: vi.fn() }));

const user: CurrentUser = { id: "u1", email: "u@example.com", displayName: "U", environmentId: "env-1" };

beforeEach(() => vi.clearAllMocks());

describe("useAppBootstrap", () => {
  it("reports a sign-in failure, and retry asks the host again without a reload (#210)", async () => {
    vi.mocked(userService.initCurrentUser)
      .mockRejectedValueOnce(new Error("host not ready"))
      .mockResolvedValueOnce(user);

    const { result } = renderHook(() => useAppBootstrap());
    await waitFor(() => expect(result.current.authError).toBe("host not ready"));
    expect(result.current.user).toBeNull();

    act(() => result.current.retry());
    // The error clears at once, so the screen goes back to "Signing in…".
    expect(result.current.authError).toBeNull();

    await waitFor(() => expect(result.current.user).toEqual(user));
    expect(userService.initCurrentUser).toHaveBeenCalledTimes(2);
  });
});
