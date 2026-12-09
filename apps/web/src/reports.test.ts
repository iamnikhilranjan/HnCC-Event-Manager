import { describe, expect, it } from "vitest";
import { inflateRawSync } from "node:zlib";
import { crc32, fetchAll, guardCell, reportFilename, toCsv, toXlsx, zipStore } from "./reports";

function readZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const method = view.getUint16(at + 8, true);
    const crc = view.getUint32(at + 14, true);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.slice(at + 30, at + 30 + nameLength));
    let data = bytes.slice(at + 30 + nameLength, at + 30 + nameLength + size);
    if (method === 8) data = new Uint8Array(inflateRawSync(data));
    expect(crc32(data)).toBe(crc);
    files.set(name, new TextDecoder().decode(data));
    at += 30 + nameLength + size;
  }
  expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
  expect(view.getUint16(bytes.length - 22 + 10, true)).toBe(files.size);
  return files;
}

describe("CSV injection guard (plan §13)", () => {
  it("prefixes cells that a spreadsheet would evaluate", () => {
    for (const value of ["=HYPERLINK(\"http://x\")", "+91 98765", "-2+3", "@SUM(A1)", "\tcmd", "\rcmd"]) {
      expect(guardCell(value)).toBe(`'${value}`);
    }
    expect(guardCell("Asha")).toBe("Asha");
    expect(guardCell(42)).toBe(42);
    expect(guardCell(null)).toBe(null);
  });

  it("writes quoted, guarded CSV with a BOM", () => {
    const csv = toCsv({ headers: ["Code", "Name"], rows: [["CC-1", "=HYPERLINK(\"x\")"], ["CC-2", "Rao, \"Ravi\""], ["CC-3", null]] });
    expect(csv).toBe("﻿Code,Name\r\nCC-1,\"'=HYPERLINK(\"\"x\"\")\"\r\nCC-2,\"Rao, \"\"Ravi\"\"\"\r\nCC-3,\r\n");
  });
});

describe("XLSX writer", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("builds a valid zip with the five workbook parts", () => {
    const files = readZip(toXlsx({ headers: ["Code", "Days"], rows: [["CC-1", 3]] }, "attendance"));
    expect([...files.keys()]).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml"]);
    expect(files.get("xl/workbook.xml")).toContain('name="attendance"');
    expect(files.get("xl/worksheets/sheet1.xml")).toContain('<c r="B2"><v>3</v></c>');
  });

  it("keeps hostile text inert: inline strings, escaped, guarded", () => {
    const sheet = readZip(toXlsx({ headers: ["Name"], rows: [["=HYPERLINK(\"http://x\")"], ["<b>&\u0001</b>"]] }))
      .get("xl/worksheets/sheet1.xml") ?? "";
    expect(sheet).not.toContain("<f>");
    expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">\'=HYPERLINK(&quot;http://x&quot;)</t>');
    expect(sheet).toContain("&lt;b&gt;&amp;&lt;/b&gt;");
  });

  it("stores entries uncompressed", () => {
    const zip = zipStore([["a.txt", new TextEncoder().encode("hello")]]);
    expect(readZip(zip).get("a.txt")).toBe("hello");
  });
});

describe("report helpers", () => {
  it("names files without personal data", () => {
    expect(reportFilename("code-camp-2k26", "attendance_matrix", "xlsx", new Date(2026, 11, 14)))
      .toBe("code-camp-2k26_attendance_matrix_2026-12-14.xlsx");
  });

  it("fetches every page", async () => {
    const data = Array.from({ length: 2500 }, (_, index) => index);
    const calls: number[] = [];
    const rows = await fetchAll(async (offset, limit) => { calls.push(offset); return data.slice(offset, offset + limit); });
    expect(rows).toHaveLength(2500);
    expect(calls).toEqual([0, 1000, 2000]);
  });
});
