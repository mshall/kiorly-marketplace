import { describe, expect, it } from "vitest";
import { OPS_MARKET_HEADER, OPS_MARKET_HEADER_LEGACY, withOpsMarketHeaders } from "@/lib/opsMarket";

describe("ops market headers (R-18)", () => {
  it("prefers X-Kiorly-Market when neither header is set", () => {
    expect(withOpsMarketHeaders({ accept: "application/json" })).toEqual({
      accept: "application/json",
      [OPS_MARKET_HEADER]: "EG",
    });
  });

  it("does not overwrite a caller-supplied preferred or legacy header", () => {
    expect(withOpsMarketHeaders({ [OPS_MARKET_HEADER]: "SA" })[OPS_MARKET_HEADER]).toBe("SA");
    expect(withOpsMarketHeaders({ [OPS_MARKET_HEADER_LEGACY]: "AE" })[OPS_MARKET_HEADER_LEGACY]).toBe("AE");
    expect(withOpsMarketHeaders({ [OPS_MARKET_HEADER_LEGACY]: "AE" })[OPS_MARKET_HEADER]).toBeUndefined();
  });
});
