import { describe, expect, test } from "vitest";
import {
  buildPassMessage, dateRange, formatPassCode, renderTemplate, unknownTokens, type PassEmailData,
  ANNOUNCEMENT_TOKENS, announcementFooter, buildTextMessage, renderAnnouncement,
} from "../../../packages/shared/passEmail";

const data: PassEmailData = {
  name: "Asha Rao", participantCode: "HN-0042", sessions: ["Day 1", "Day 2"], extra: { tshirt: "M" },
  eventName: "Hack Night", venue: "Main Hall", startDate: "2027-01-14", endDate: "2027-01-15",
  dailyTime: "9:00 AM", passLink: "https://events.example.test/p/ABCD",
};

function decodeParts(message: string) {
  return [...message.matchAll(/Content-Transfer-Encoding: base64\r\n(?:.*\r\n)*?\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/g)]
    .map(([, body]) => Buffer.from(body.replace(/\r\n/g, ""), "base64"));
}

describe("pass email", () => {
  test("finds unknown tokens", () => {
    expect(unknownTokens("Hi {{ name }} {{extra.tshirt}} {{extra.diet}} {{nope}}", ["tshirt"]))
      .toEqual(["extra.diet", "nope"]);
  });

  test("renders tokens and leaves unknown ones visible", () => {
    expect(renderTemplate("{{name}} · {{sessions}} · {{date_range}} · {{extra.tshirt}} · {{extra.none}} · {{x}}", data))
      .toBe("Asha Rao · Day 1, Day 2 · 14–15 January 2027 · M ·  · {{x}}");
  });

  test("drops lines whose placeholders are all empty", () => {
    const sparse = { ...data, sessions: [], venue: null };
    expect(renderTemplate("Hi {{name}},\n\nSessions: {{sessions}}\nVenue: {{venue}}\nDates: {{date_range}}\nNo tokens here", sparse))
      .toBe("Hi Asha Rao,\n\nDates: 14–15 January 2027\nNo tokens here");
    expect(renderTemplate("Where: {{venue}} on {{date_range}}", sparse)).toBe("Where:  on 14–15 January 2027");
  });

  test("formats date ranges", () => {
    expect(dateRange("2027-01-14", null)).toBe("14 January 2027");
    expect(dateRange("2027-01-31", "2027-02-01")).toBe("31 January–1 February 2027");
    expect(dateRange(null, null)).toBe("");
  });

  test("groups pass codes", () => {
    expect(formatPassCode("7K3MQ9XD4HTR2WZP8N")).toBe("7K3M-Q9XD-4HTR-2WZP-8N");
  });

  test("builds a multipart message with inline QR and attachment", () => {
    const qrPng = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const message = buildPassMessage({
      from: { name: "HnCC Events", email: "events@example.test" }, replyTo: "help@example.test",
      to: "asha@example.test", subject: "Your pass — Hack Night", body: "Hello <Asha>\n\nSee you.",
      code: "7K3M-Q9XD", passLink: data.passLink, qrPng, boundary: "b1",
      headers: { "X-SES-CONFIGURATION-SET": "hncc" },
    });
    expect(message).toContain('From: "HnCC Events" <events@example.test>');
    expect(message).toContain("Reply-To: help@example.test");
    expect(message).toMatch(/Subject: =\?UTF-8\?B\?.+\?=/);
    expect(message).toContain("X-SES-CONFIGURATION-SET: hncc");
    expect(message).toContain("Content-ID: <qr-b1@hncc>");
    expect(message).toContain('Content-Disposition: attachment; filename="pass.png"');
    const [text, html, inline, attachment] = decodeParts(message);
    expect(text.toString()).toContain("type this code: 7K3M-Q9XD");
    expect(text.toString()).toContain("You received this because you registered");
    expect(text.toString()).toContain("https://events.example.test/about");
    expect(html.toString()).toContain("Questions, or to stop these emails: hnccbits@gmail.com");
    expect(text.toString()).toContain("A newer email replaces this pass");
    expect(html.toString()).toContain("Hello &lt;Asha&gt;");
    expect(html.toString()).toContain('src="cid:qr-b1@hncc"');
    expect([...inline]).toEqual([...qrPng]);
    expect([...attachment]).toEqual([...qrPng]);
  });

  test("rejects header injection", () => {
    expect(() => buildPassMessage({
      from: { name: null, email: "a@example.test" }, to: "b@example.test\r\nBcc: x@example.test",
      subject: "s", body: "b", code: "c", passLink: "l", qrPng: new Uint8Array(),
    })).toThrow();
  });
});

describe("qr png", () => {
  test("encodes a crisp greyscale PNG", async () => {
    const { qrMatrixPng } = await import("../../../packages/shared/qrPng");
    const { inflateSync } = await import("node:zlib");
    const png = await qrMatrixPng([1, 0, 0, 1], 2, 80, 1);
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(png.buffer);
    expect(view.getUint32(16)).toBe(80); // 4 modules × 20 px
    const idatLength = view.getUint32(33);
    const raw = inflateSync(png.subarray(41, 41 + idatLength));
    const pixel = (x: number, y: number) => raw[y * 81 + 1 + x];
    expect([pixel(5, 5), pixel(25, 25), pixel(45, 25), pixel(45, 45)]).toEqual([255, 0, 255, 0]);
  });
});

describe("announcements", () => {
  const data = {
    name: "Asha Rao", participantCode: "CC26-0001", sessions: ["C++", "Python"], extra: {},
    eventName: "CodeCamp 5.0", venue: null, startDate: "2026-12-10", endDate: "2026-12-15", dailyTime: null,
    attendance: { days_attended: 1, days_so_far: 2, total_days: 6, certificate_days: 4,
      days: [{ day_no: 1, present: true }, { day_no: 2, present: false }] },
  };

  test("fills attendance tokens and drops lines whose tokens are all empty", () => {
    const text = renderAnnouncement("Hi {{name}}\n{{days_attended}} of {{days_so_far}} ({{attendance_percent}})\n{{attendance_days}}\nVenue: {{venue}}\nNeed {{certificate_days}} of {{total_days}}", data);
    expect(text).toBe("Hi Asha Rao\n1 of 2 (50%)\nDay 1: Present\nDay 2: Absent\nNeed 4 of 6");
  });

  test("knows its own tokens and rejects typos", () => {
    expect(unknownTokens("{{days_attended}} {{attendance_days}} {{nmae}}", [], ANNOUNCEMENT_TOKENS)).toEqual(["nmae"]);
    expect(unknownTokens("{{pass_link}}", [], ANNOUNCEMENT_TOKENS)).toEqual(["pass_link"]);
  });

  test("builds a text and HTML email with the footer and escaped content", () => {
    const raw = buildTextMessage({
      from: { name: "HnCC", email: "events@example.com" }, to: "asha@example.com", subject: "Update <1>",
      body: "Hi <b>Asha</b>", footer: announcementFooter("https://events.hnccbits.com"), boundary: "x",
    });
    expect(raw).toContain("Content-Type: multipart/alternative");
    const parts = [...raw.matchAll(/base64\r\n\r\n([\s\S]*?)\r\n--/g)].map(([, body]) => atob(body.replace(/\r\n/g, "")));
    expect(parts[0]).toContain("https://events.hnccbits.com/about");
    expect(parts[1]).toContain("Hi &lt;b&gt;Asha&lt;/b&gt;");
  });
});
