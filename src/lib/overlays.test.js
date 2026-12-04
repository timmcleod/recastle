import { afterEach, expect, test } from "vitest";
import { askConfirm, closeConfirm, closeForm, closeMenu, confirmDialog, contextMenu, formDialog, openForm, openMenu, overlayOpen, updateMenu } from "./overlays.js";

afterEach(() => {
  while (confirmDialog.value) closeConfirm(false);
  document.body.innerHTML = "";
});

test("a question asked while another's showing waits its turn, and each gets its own answer", async () => {
  const first = askConfirm({ title: "First", message: "" });
  const second = askConfirm({ title: "Second", message: "" });
  expect(confirmDialog.value.title).toBe("First");
  closeConfirm(true);
  expect(confirmDialog.value.title).toBe("Second");
  closeConfirm(false);
  expect(confirmDialog.value).toBeNull();
  expect([await first, await second]).toEqual([true, false]);
});

test("a dialog's open while one shows, the window's or a tab's own, but not a hidden tab's", () => {
  expect(overlayOpen()).toBe(false);
  // A tab's own dialog, as New Issue, drawn in its tab.
  document.body.innerHTML = '<div class="workspace" style="display: none;"><div class="backdrop"></div></div>';
  expect(overlayOpen()).toBe(false);
  document.querySelector(".workspace").style.display = "";
  expect(overlayOpen()).toBe(true);
  document.body.innerHTML = "";
  askConfirm({ title: "Sure?", message: "" });
  expect(overlayOpen()).toBe(true);
});

test("quitting's question goes before one showing, which is asked again after", async () => {
  const other = askConfirm({ title: "Discard?", message: "" });
  const quitting = askConfirm({ title: "Quit Recastle?", message: "", first: true });
  expect(confirmDialog.value.title).toBe("Quit Recastle?");
  closeConfirm(false);
  expect(confirmDialog.value.title).toBe("Discard?");
  closeConfirm(true);
  expect([await quitting, await other]).toEqual([false, true]);
});

test("each dialog is numbered afresh, and one opened over another of its kind settles that as canceled", async () => {
  const first = openForm({ title: "Rename", fields: [] });
  const id = formDialog.value.id;
  const second = openForm({ title: "Rename", fields: [] });
  expect(await first).toBeNull();
  expect(formDialog.value.id).not.toBe(id);
  closeForm({ name: "next" });
  expect(await second).toEqual({ name: "next" });
});

test("a menu's items are changed only while it's still the one open", () => {
  const at = { clientX: 10, clientY: 20, preventDefault() {} };
  const menu = openMenu(at, [{ label: "Loading…" }]);
  const now = updateMenu(menu, [{ label: "build" }, null]);
  expect(contextMenu.value).toBe(now);
  expect(contextMenu.value).toMatchObject({ x: 10, y: 20, items: [{ label: "build" }] });
  // Closed, or another opened since, it's left as it is.
  closeMenu();
  expect(updateMenu(now, [{ label: "test" }])).toBeNull();
  const other = openMenu(at, [{ label: "Other" }]);
  expect(updateMenu(now, [{ label: "test" }])).toBeNull();
  expect(contextMenu.value).toBe(other);
  closeMenu();
});
