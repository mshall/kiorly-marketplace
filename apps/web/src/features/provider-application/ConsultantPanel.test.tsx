import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConsultantPanel } from "./ConsultantPanel";

/** W348: the assistant is offered but never used until the applicant agrees; an uncertain answer points to a person. Synthetic data, mocked hooks. */
const ask = vi.fn();
let data: Record<string, unknown>;
vi.mock("./api", () => ({
  useConsultant: () => ({ q: { isLoading: false, data }, ask: { data: undefined, mutate: ask, isPending: false } }),
  useDecideProposal: () => ({ mutate: vi.fn() }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

beforeEach(() => { ask.mockReset(); data = { source: "CHECKLIST", aiAvailable: true, consentRequired: true, checklist: [], proposals: [] }; });

describe("ConsultantPanel consent", () => {
  it("shows the ask form when the assistant is available, and sends nothing without the consent box", () => {
    render(<ConsultantPanel draftId="d1" version={1} onGo={() => {}} />);
    const send = screen.getByRole("button", { name: "apply.consultant.send" });
    fireEvent.change(screen.getByLabelText("apply.consultant.ask"), { target: { value: "city: Giza" } });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByTestId("consultant-consent"));
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(ask).toHaveBeenCalledWith({ message: "city: Giza", aiConsent: true }, expect.anything());
  });

  it("does not offer the form when the assistant is off (flag OFF), or to a Kiorly assistant reading along", () => {
    data = { source: "CHECKLIST", checklist: [], proposals: [] };
    const { unmount } = render(<ConsultantPanel draftId="d1" version={1} onGo={() => {}} />);
    expect(screen.queryByTestId("consultant-consent")).toBeNull();
    unmount();
    data = { source: "CHECKLIST", aiAvailable: true, consentRequired: true, checklist: [], proposals: [] };
    render(<ConsultantPanel draftId="d1" version={1} assistId="a1" onGo={() => {}} />);
    expect(screen.queryByTestId("consultant-consent")).toBeNull();
  });

  it("an uncertain answer shows the human-review pointer and no suggestion", () => {
    data = { source: "AI", humanReviewSuggested: true, reply: { key: "consultant.reply.unsure" }, checklist: [], proposals: [] };
    render(<ConsultantPanel draftId="d1" version={1} onGo={() => {}} />);
    expect(screen.getByTestId("human-review")).toBeInTheDocument();
    expect(screen.queryByTestId("proposal")).toBeNull();
  });
});
