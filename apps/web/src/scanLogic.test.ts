import { describe, expect, test } from "vitest";
import { Debounce, ScanIds, isFullToken, isOutdated, normaliseToken, tokenFromQr } from "./scanLogic";

const token = "23B5GE8R7K242BZHGGZESWJCJF";

describe("scanner rules", () => {
  test("normalises typed codes like the server", () => {
    expect(normaliseToken("23b5-ge8r 7k24-2bzh-ggze-swjc-jf")).toBe(token);
    expect(normaliseToken("oil")).toBe("011");
    expect(isFullToken("23B5-GE8R-7K24-2BZH-GGZE-SWJC-JF")).toBe(true);
    expect(isFullToken("CC26-0001")).toBe(false);
  });

  test("accepts only this app's pass URLs", () => {
    const origin = "https://events.hnccbits.com";
    expect(tokenFromQr(`https://events.hnccbits.com/p/${token}`, origin)).toBe(token);
    expect(tokenFromQr(`https://events.hnccbits.com/p/${token.toLowerCase()}/`, origin)).toBe(token);
    expect(tokenFromQr(`http://events.hnccbits.com/p/${token}`, origin)).toBeUndefined();
    expect(tokenFromQr(`https://evil.example/p/${token}`, origin)).toBeUndefined();
    expect(tokenFromQr(`https://events.hnccbits.com.evil.example/p/${token}`, origin)).toBeUndefined();
    expect(tokenFromQr(`https://events.hnccbits.com/verify/${token}`, origin)).toBeUndefined();
    expect(tokenFromQr("hello", origin)).toBeUndefined();
    expect(tokenFromQr(`http://localhost:5173/p/${token}`, "http://localhost:5173")).toBe(token);
  });

  test("reuses the scan id only to retry a pass that was not recorded", () => {
    let clock = 0, counter = 0;
    const ids = new ScanIds(() => `id-${++counter}`, () => clock);
    const first = ids.idFor(token);
    expect(ids.idFor(token)).toBe(first);            // no answer yet: retry replays
    clock = 119_000;
    expect(ids.idFor(token)).toBe(first);
    clock = 121_000;
    expect(ids.idFor(token)).not.toBe(first);         // over 2 minutes: new scan
    const answered = ids.idFor("OTHER");
    ids.settled(answered);
    expect(ids.idFor("OTHER")).not.toBe(answered);    // answered: next scan is new
  });

  test("debounces the same token for 3 seconds", () => {
    let clock = 0;
    const debounce = new Debounce(3000, () => clock);
    expect(debounce.accept(token)).toBe(true);
    clock = 2000;
    expect(debounce.accept(token)).toBe(false);
    expect(debounce.accept("OTHER")).toBe(true);
    expect(debounce.accept(token)).toBe(true);
  });

  test("compares client versions", () => {
    expect(isOutdated("0.5.0", "0.5.1")).toBe(true);
    expect(isOutdated("0.5.0", "0.5.0")).toBe(false);
    expect(isOutdated("0.10.0", "0.9.9")).toBe(false);
    expect(isOutdated("0.5.0", null)).toBe(false);
  });
});
