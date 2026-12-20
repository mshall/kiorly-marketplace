import { describe, expect, it } from "vitest";
import { OPS_MARKET_HEADER, withOpsMarketHeaders } from "@/lib/opsMarket";

describe("ops market headers (R-18)", () => {
  it("sends X-Kiorly-Market when it is not set", () => {
    expect(withOpsMarketHeaders({ accept: "application/json" })).toEqual({
      accept: "application/json",
      [OPS_MARKET_HEADER]: "EG",
    });
  });

  it("does not overwrite a caller-supplied header (any letter case)", () => {
    expect(withOpsMarketHeaders({ [OPS_MARKET_HEADER]: "SA" })[OPS_MARKET_HEADER]).toBe("SA");
    const lower = withOpsMarketHeaders({ [OPS_MARKET_HEADER.toLowerCase()]: "AE" });
    expect(lower[OPS_MARKET_HEADER.toLowerCase()]).toBe("AE");
    expect(lower[OPS_MARKET_HEADER]).toBeUndefined();
  });
});
