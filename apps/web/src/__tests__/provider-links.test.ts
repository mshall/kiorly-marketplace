import { describe, expect, it } from "vitest";
import { channelFromSearch, isPublicShareLink, providerBookingUrl } from "@/lib/provider-links";

describe("provider-led links carry a channel and nothing else", () => {
  it("builds a plain public profile address with the channel", () => {
    expect(providerBookingUrl("https://site.example/", "ar", "EG", "mona-fahmy", "qr")).toBe("https://site.example/ar/eg/doctor/mona-fahmy?ch=qr");
  });
  it("refuses a slug or channel that could carry free text, a name or an identifier", () => {
    expect(() => providerBookingUrl("https://site.example", "en", "eg", "Mona Fahmy")).toThrow();
    expect(() => providerBookingUrl("https://site.example", "en", "eg", "a/../b")).toThrow();
    expect(() => providerBookingUrl("https://site.example", "en", "eg", "dr-x", "paid" as never)).toThrow();
    expect(() => providerBookingUrl("http://site.example", "en", "eg", "dr-x")).toThrow();
  });
  it("reads only an allowlisted channel from the address", () => {
    expect(channelFromSearch("?ch=qr")).toBe("qr");
    expect(channelFromSearch("?ch=widget&x=1")).toBe("widget");
    expect(channelFromSearch("?ch=paid")).toBe("organic");
    expect(channelFromSearch("?ch=0100%2012345")).toBe("organic");
    expect(channelFromSearch("")).toBe("organic");
  });
  it("accepts a public share link and rejects tokens, results, contacts and extra parameters", () => {
    expect(isPublicShareLink("https://site.example/en/eg/doctor/dr-x?ch=qr")).toBe(true);
    expect(isPublicShareLink("https://site.example/en/eg/doctor/dr-x")).toBe(true);
    for (const bad of ["https://site.example/en/eg/doctor/dr-x?ch=qr&phone=0100", "https://site.example/en/eg/doctor/dr-x?token=abc", "https://u:p@site.example/en/eg/doctor/dr-x", "https://site.example/en/eg/doctor/dr-x#result", "http://site.example/en/eg/doctor/dr-x", "https://site.example/results/9f8e7d6c5b4a"]) expect(isPublicShareLink(bad), bad).toBe(false);
  });
});
