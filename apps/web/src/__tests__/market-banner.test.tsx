import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@/i18n";
import { MarketNotLiveBanner } from "@/components/MarketSelector";

/** Non-home path so MarketNotLiveBanner is not suppressed for guest landing (T01). */
const wrap = (ui: React.ReactElement) => render(<MemoryRouter initialEntries={["/discover"]}>{ui}</MemoryRouter>);

const markets = vi.hoisted(() => ({ value: {} as { data?: { code: string; live: boolean }[]; isError?: boolean } }));
vi.mock("@/api/services", () => ({ useMarkets: () => markets.value }));

describe("market not live strip", () => {
  beforeEach(() => localStorage.clear());

  it("holds its space while the list loads, then shows in place", () => {
    markets.value = {};
    const view = wrap(<MarketNotLiveBanner />);
    expect(screen.getByTestId("market-pending")).toHaveClass("invisible");
    expect(screen.queryByRole("status")).toBeNull();
    markets.value = { data: [{ code: "EG", live: false }] };
    view.rerender(<MemoryRouter initialEntries={["/discover"]}><MarketNotLiveBanner /></MemoryRouter>);
    expect(screen.getByTestId("market-not-live")).not.toHaveClass("invisible");
  });

  it("holds no space once the market was seen live, or when the list cannot be read", () => {
    markets.value = { data: [{ code: "EG", live: true }] };
    wrap(<MarketNotLiveBanner />).unmount();
    markets.value = {};
    expect(wrap(<MarketNotLiveBanner />).container).toBeEmptyDOMElement();
    localStorage.clear();
    markets.value = { isError: true };
    expect(wrap(<MarketNotLiveBanner />).container).toBeEmptyDOMElement();
  });
});
