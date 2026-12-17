import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useUnsavedGuard } from "@/hooks/useUnsavedGuard";

const fire = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
describe("WS-E: unsaved changes guard", () => {
  it("blocks leaving only while the form is dirty, and cleans up", () => {
    const { rerender, unmount } = renderHook(({ d }) => useUnsavedGuard(d), { initialProps: { d: false } });
    expect(fire()).toBe(false);
    rerender({ d: true }); expect(fire()).toBe(true);
    rerender({ d: false }); expect(fire()).toBe(false);
    rerender({ d: true }); unmount(); expect(fire()).toBe(false);
  });
});
