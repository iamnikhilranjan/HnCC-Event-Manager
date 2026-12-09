import { describe, expect, test } from "vitest";
import { prefixFor, slugFor } from "./eventCodes";

describe("event codes from the name", () => {
  test("short code from initials and the year", () => {
    expect(prefixFor("Code Camp 2K26", [])).toBe("CC26");
    expect(prefixFor("CodeCamp 2026", [])).toBe("CC26");
    expect(prefixFor("BIT Code", [])).toBe("BC");
    expect(prefixFor("Hackathon", [])).toBe("HAC");
    expect(prefixFor("!!", [])).toBe("EV");
  });

  test("short code skips codes already used, including archived events", () => {
    expect(prefixFor("CodeCamp 2026", ["cc26"])).toBe("CC262");
    expect(prefixFor("CodeCamp 2026", ["CC26", "CC262"])).toBe("CC263");
    expect(prefixFor("CodeCamp 2026", ["CC26"])).toMatch(/^[A-Z0-9]{2,6}$/);
  });

  test("URL name from the name, unique", () => {
    expect(slugFor("CodeCamp 2026", [])).toBe("codecamp-2026");
    expect(slugFor("Code Camp 2K26!", [])).toBe("code-camp-2k26");
    expect(slugFor("CodeCamp 2026", ["codecamp-2026"])).toBe("codecamp-2026-2");
    expect(slugFor("***", [])).toBe("event");
  });
});
