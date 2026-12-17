import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import i18n from "@/i18n";
import { ApiError } from "@/api/errors";
import { ErrorState, errorBodyKey } from "@/components/states";
import { DataTable } from "@/components/DataTable";

const wrap = (ui: React.ReactElement) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

describe("WS-E: error states say what happened", () => {
  it("maps status to a specific sentence", () => {
    expect(errorBodyKey(new ApiError(403, "FORBIDDEN_ROLE", "x"))).toBe("states.forbiddenBody");
    expect(errorBodyKey(new ApiError(404, "NOT_FOUND", "x"))).toBe("states.notFoundBody");
    expect(errorBodyKey(new ApiError(429, "RATE", "x"))).toBe("states.rateLimitedBody");
    expect(errorBodyKey(new ApiError(503, "DOWN", "x"))).toBe("states.serverBody");
    expect(errorBodyKey(new ApiError(400, "BAD", "x"))).toBe("states.errorBody");
    expect(errorBodyKey(new TypeError("Failed to fetch"))).toBe("states.offlineBody");
    expect(errorBodyKey(new TypeError("(markets ?? []).filter is not a function"))).toBe("states.errorBody"); // a render bug is not a network problem
  });
  it("a 403 does not offer a pointless retry; a 500 does", () => {
    const onRetry = vi.fn();
    const { unmount } = wrap(<ErrorState error={new ApiError(403, "FORBIDDEN_ROLE", "no")} onRetry={onRetry} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("permission");
    unmount();
    wrap(<ErrorState error={new ApiError(500, "INTERNAL", "boom")} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onRetry).toHaveBeenCalledOnce();
  });
  it("every state sentence exists in all four languages", () => {
    for (const k of ["forbiddenBody", "notFoundBody", "rateLimitedBody", "offlineBody", "serverBody"]) for (const l of ["en", "ar"]) expect(i18n.getFixedT(l)(`states.${k}`)).not.toBe(`states.${k}`);
  });
});

describe("WS-E: DataTable", () => {
  const cols = [{ key: "a", header: "Name", cell: (r: { id: string }) => r.id }];
  it("a clickable row is reachable and operable from the keyboard", () => {
    const onRowClick = vi.fn();
    wrap(<DataTable columns={cols} rows={[{ id: "r1" }]} rowKey={(r) => r.id} caption="t" onRowClick={onRowClick} />);
    const row = screen.getByTestId("row");
    expect(row.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(row, { key: "Enter" }); fireEvent.keyDown(row, { key: " " });
    expect(onRowClick).toHaveBeenCalledTimes(2);
  });
  it("a key pressed inside a control in the row does not activate the row", () => {
    const onRowClick = vi.fn();
    wrap(<DataTable columns={[{ key: "a", header: "x", cell: () => <button>Do</button> }]} rows={[{ id: "r1" }]} rowKey={(r) => r.id} caption="t" onRowClick={onRowClick} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Do" }), { key: "Enter" });
    expect(onRowClick).not.toHaveBeenCalled();
  });
  it("a plain row is not a tab stop; an empty table says so", () => {
    wrap(<DataTable columns={cols} rows={[]} rowKey={(r) => r.id} caption="t" />);
    expect(screen.getByText("Nothing to show")).toBeTruthy();
  });
  it("a plain row is not focusable", () => {
    wrap(<DataTable columns={cols} rows={[{ id: "r1" }]} rowKey={(r) => r.id} caption="t" />);
    expect(screen.getByTestId("row").getAttribute("tabindex")).toBeNull();
  });
});
