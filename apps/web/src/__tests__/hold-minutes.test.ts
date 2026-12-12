import { describe, expect, it } from "vitest";
import { formatMinutes } from "@/hooks/useHoldMinutes";

describe("hold length phrase", () => {
  it("English", () => { expect(formatMinutes(5, "en")).toBe("5 minutes"); expect(formatMinutes(1, "en")).toBe("1 minute"); });
  it("Arabic number agreement", () => {
    expect(formatMinutes(2, "ar")).toBe("دقيقتين");
    expect(formatMinutes(5, "ar")).toBe("5 دقائق");
    expect(formatMinutes(10, "ar")).toBe("10 دقائق");
    expect(formatMinutes(11, "ar")).toBe("11 دقيقة");
  });
});
