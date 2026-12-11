import { describe, expect, test } from "vitest";
import { dateRangeLong, DEFAULT_LAYOUT, formatDate, resolveText, unknownCertificateTokens, type CertificateData } from "./tokens";

const data: CertificateData = {
  ref_no: "HNCC-CC262-AB12-CD34", name: "Asha Kumari", participant_code: "CC262-0001", roll_no: "", branch: "CSE",
  session: "Java", sessions: "Java, Web", days_attended: 4, total_days: 6, event_name: "CodeCamp 5.0",
  start_date: "2026-12-10", end_date: "2026-12-15", venue: "", issue_date: "2026-12-16",
};

describe("certificate tokens", () => {
  test("formats dates", () => {
    expect(formatDate("2026-12-07")).toBe("7 December 2026");
    expect(formatDate("2026-12-07", "DD MMM YYYY")).toBe("07 Dec 2026");
    expect(formatDate(null)).toBe("");
  });

  test("shortens date ranges", () => {
    expect(dateRangeLong("2026-12-10", "2026-12-15")).toBe("10–15 December 2026");
    expect(dateRangeLong("2026-11-28", "2026-12-02")).toBe("28 November – 2 December 2026");
    expect(dateRangeLong("2026-12-30", "2027-01-02")).toBe("30 December 2026 – 2 January 2027");
    expect(dateRangeLong("2026-12-10", "2026-12-10")).toBe("10 December 2026");
  });

  test("fills tokens with modifiers", () => {
    expect(resolveText("{{name|upper}} · {{issue_date|DD MMM YYYY}} · {{attendance_percent}}", data).text)
      .toBe("ASHA KUMARI · 16 Dec 2026 · 67%");
    expect(resolveText("{{ club_name }}, {{institute}}", data).text).toBe("Hackathon and Coding Club, BIT Sindri");
    expect(resolveText("{{name|title}}", { ...data, name: "o'neil d'souza-rao" }).text).toBe("O'Neil D'Souza-Rao");
  });

  test("reports empty and unknown tokens and tidies separators", () => {
    const result = resolveText("{{name}}, {{roll_no}}, {{nmae}} of {{branch}}", data);
    expect(result.empty).toEqual(["roll_no"]);
    expect(result.unknown).toEqual(["nmae"]);
    expect(result.text).toBe("Asha Kumari, of CSE");
    expect(unknownCertificateTokens("{{name}} {{session}} {{foo}} {{foo}}")).toEqual(["foo"]);
  });

  test("default layout uses only known tokens and stays on the page", () => {
    for (const element of DEFAULT_LAYOUT.elements) {
      expect(unknownCertificateTokens(element.token)).toEqual([]);
      const [x, y, w, h] = element.box;
      expect(x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1).toBe(true);
    }
  });
});
