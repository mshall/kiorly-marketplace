import { createAppGrowthV3, APP_ORIGIN_EVENTS, type Deps } from "@/lib/appGrowthV3";

const make = (o: Partial<Deps> & { consent?: Deps["consent"] } = {}) => {
  const sent: unknown[][] = []; let n = 0;
  const d: Deps = { consent: async () => "granted", send: async (b) => { sent.push(JSON.parse(b).events); }, now: () => Date.UTC(2026, 11, 18, 10), newId: () => `id${++n}`.padEnd(8, "0"), market: () => "EG", synthetic: () => true, installationRef: async () => "inst_abc", deviceRef: async () => "dev_abc", ...o };
  return { g: createAppGrowthV3(d), sent };
};

describe("V3 g5 app growth emitter", () => {
  it("only emits the app-origin dictionary types", async () => {
    const { g } = make(); expect(await g.emit("booking.marketplace_confirmed" as never)).toBe(false); expect(g.pending()).toBe(0);
    for (const t of APP_ORIGIN_EVENTS) expect(t).not.toMatch(/^(web|store|booking|provider|cohort)\./);
  });
  it("sends nothing while undecided, flushes after granted, and empties the queue when denied", async () => {
    let c: "granted" | "denied" | null = null; const { g, sent } = make({ consent: async () => c });
    await g.emit("app.session"); await g.flush(); expect(sent).toHaveLength(0); expect(g.pending()).toBe(1);
    c = "granted"; await g.flush(); expect(sent).toHaveLength(1); expect(g.pending()).toBe(0);
    c = null; await g.emit("app.session"); c = "denied"; await g.flush(); expect(g.pending()).toBe(0); expect(sent).toHaveLength(1);
    expect(await g.emit("app.session")).toBe(false);
  });
  it("sends the closed envelope with consent GRANTED, subject self and no client claim about identity", async () => {
    const { g, sent } = make(); await g.emit("app.session"); await g.emit("app.meaningful_use", { action: "VIEW_PASSPORT" }); await g.flush();
    const [a, b] = sent[0] as { subject: { kind: string; id: string }; consent: string; staff: boolean; channel: string; props: Record<string, string>; eventId: string }[];
    expect(a).toMatchObject({ consent: "GRANTED", staff: false, channel: "MOBILE", subject: { kind: "ACCOUNT", id: "self" }, props: { personRef: "self", installationRef: "inst_abc", deviceRef: "dev_abc" } });
    expect(b!.props).toEqual({ action: "VIEW_PASSPORT", personRef: "self" }); expect(a!.eventId).not.toBe(b!.eventId);
  });
  it.each([[{ action: "VIEW_PASSPORT", diagnosis: "x" }], [{ action: "free text about my knee" }], [{ query: "dentist" }]])("refuses free-form or unknown properties %j", async (props) => {
    const { g } = make(); expect(await g.emit("app.meaningful_use", props as never)).toBe(false); expect(g.pending()).toBe(0);
  });
  it("a first open without a route carries no visitor; with a route it must carry one; contact data is refused", async () => {
    const { g } = make();
    expect(await g.emit("app.first_open", { store: "PLAY", attribution: "UNAVAILABLE" })).toBe(true);
    expect(await g.emit("app.first_open", { store: "PLAY", attribution: "UNAVAILABLE", visitorRef: "vis_1" })).toBe(false);
    expect(await g.emit("app.first_open", { store: "PLAY", attribution: "DETERMINISTIC_LINK" })).toBe(false);
    expect(await g.emit("app.first_open", { store: "PLAY", attribution: "DETERMINISTIC_LINK", visitorRef: "vis_1" })).toBe(true);
    expect(await g.emit("app.first_open", { store: "PLAY", attribution: "DETERMINISTIC_LINK", visitorRef: "a@b.co" })).toBe(false);
  });
  it("never throws, keeps events when the network fails, and bounds the queue", async () => {
    let fail = true; const { g, sent } = make({ send: async (b) => { if (fail) throw new Error("offline"); sent2.push(b); } }); const sent2: string[] = [];
    await g.emit("app.session"); await expect(g.flush()).resolves.toBeUndefined(); expect(g.pending()).toBe(1);
    fail = false; await g.flush(); expect(g.pending()).toBe(0); expect(sent2).toHaveLength(1); expect(sent).toHaveLength(0);
    const q = make({ consent: async () => null }); for (let i = 0; i < 80; i++) await q.g.emit("teaser.impression", { surface: "HOME_CARD" }); expect(q.g.pending()).toBe(50);
  });
});
