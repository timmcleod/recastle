import { expect, test, vi } from "vitest";
import { notificationPermission } from "./notificationPermission.js";

test("allowed, it's asked once, and the one that asked says so", async () => {
  const ask = vi.fn(async () => true);
  const may = notificationPermission(ask);
  expect(await may()).toBe("asked");
  expect(await may()).toBe("allowed");
  expect(ask).toHaveBeenCalledTimes(1);
});

test("a no is asked again the next time, as notifications may have been turned on since", async () => {
  const ask = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce("unbundled").mockResolvedValueOnce(true);
  const may = notificationPermission(ask);
  expect(await may()).toBeNull();
  expect(await may()).toBeNull();
  expect(await may()).toBe("asked");
  expect(ask).toHaveBeenCalledTimes(3);
});

test("while the user's still to answer, the others are let go, not kept to show all at once", async () => {
  let answer;
  const ask = vi.fn(() => new Promise((resolve) => (answer = resolve)));
  const may = notificationPermission(ask);
  const first = may();
  expect(await may()).toBeNull();
  expect(await may()).toBeNull();
  answer(true);
  expect(await first).toBe("asked");
  expect(ask).toHaveBeenCalledTimes(1);
});
