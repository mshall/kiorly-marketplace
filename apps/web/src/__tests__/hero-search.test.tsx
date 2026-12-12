import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import "@/i18n";
import { HeroSearch } from "@/components/landing/HeroSearch";

const Where = () => { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; };
const mount = () => render(<MemoryRouter><Routes><Route path="/" element={<HeroSearch />} /><Route path="*" element={<Where />} /></Routes></MemoryRouter>);

describe("hero care search", () => {
  it("hands the words and the area to the results page", () => {
    mount();
    fireEvent.change(screen.getByTestId("hero-search-input"), { target: { value: " skin " } });
    const area = screen.getByTestId("hero-search-area") as HTMLSelectElement;
    const value = area.options[1]!.value;
    fireEvent.change(area, { target: { value } });
    fireEvent.click(screen.getByTestId("hero-find-care"));
    // an understood word ("skin") becomes a visible, editable specialty filter instead of free text; the area is carried as chosen
    expect(screen.getByTestId("where").textContent).toBe(`/search?${new URLSearchParams({ area: value, specialty: "dermatology" })}`);
  });
  it("keeps words it does not understand as the plain text query", () => {
    mount();
    fireEvent.change(screen.getByTestId("hero-search-input"), { target: { value: "Dr Mahmoud Samir" } });
    fireEvent.click(screen.getByTestId("hero-find-care"));
    const where = screen.getByTestId("where").textContent!; // typed words are held in the tab, not placed in the URL
    expect(where).toMatch(/^\/search\?qk=\w+$/); expect(where).not.toContain("Mahmoud");
  });
  it("opens the plain search when nothing is typed", () => {
    mount();
    fireEvent.click(screen.getByTestId("hero-find-care"));
    expect(screen.getByTestId("where").textContent).toBe("/search");
  });
});
