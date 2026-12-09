import { readFileSync } from "node:fs";
import Papa from "papaparse";
import { describe, expect, test } from "vitest";
import {
  classifyRows, mappedColumns, reviewCounts, validateRows, type ColumnMapping, type Existing, type ReviewRow,
} from "../../../packages/shared/importReview.ts";

const mapping: ColumnMapping[] = [
  { header: "Timestamp", field: "registered_at", dateFormat: "auto" },
  { header: "Full Name", field: "name" },
  { header: "E-mail", field: "email" },
  { header: "Roll No.", field: "roll_no" },
  { header: "Branch", field: "branch" },
  { header: "Contact Number", field: "phone" },
  { header: "WhatsApp Number", field: "whatsapp" },
  { header: "Session you want to attend", field: "sessions", splitSessions: true },
  { header: "Suggestions/Feedback", field: "feedback" },
  { header: "T-shirt size", field: "extra", key: "t_shirt_size" },
];

function parse(text: string) {
  const [, ...rows] = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" }).data;
  return rows;
}

function review(rows: string[][], existing: Existing[], columns = mapping) {
  return classifyRows(validateRows(rows, columns, "roll_no", "Asia/Kolkata"), existing, "roll_no",
    { mapped: mappedColumns(columns), aliases: new Map([["cplusplus", "c++"]]) });
}

/** Store a reviewed row the way import_commit does, for the next upload to compare with. */
function stored(row: ReviewRow, id: string): Existing {
  return { ...row.values, id, sessions: row.sessions.map((name) => name.toLowerCase().replace(/\s/g, "")) };
}

const dirty = parse(readFileSync(new URL("../../../tests/fixtures/dirty-import.csv", import.meta.url), "utf8"));
const existingRows = review([dirty[8], dirty[9]].map((row, index) => index === 1
  ? row.map((cell, column) => column === 1 ? "Edited Before" : cell) : row), []);
const existing = existingRows.map((row, index) => stored(row, `existing-${index}`));
existing.push({ ...existing[0], id: "phone-owner", name: "Someone Else", email: "other@example.com",
  roll_no: "BTECH/99999/23", contact_number: "9876599999", branch: "ME" });

describe("dirty CSV review", () => {
  const rows = review(dirty, existing);
  const state = (number: number) => rows[number - 1].state;

  test("normalises fields without changing name capitalisation", () => {
    const [aarav, riya] = rows;
    expect(aarav.values).toMatchObject({
      name: "Aarav Sharma", email: "aarav@example.com", roll_no: "BTECH/10123/23",
      contact_number: "9876543210", whatsapp_number: "9876543210", registered_at: "2026-12-15T08:52:01.000Z",
      extra: { t_shirt_size: "M" },
    });
    expect(aarav.sessions).toEqual(["Python", "C++"]);
    expect(riya.values.name).toBe("Riya D'Souza");
    expect(rows[6].sessions).toEqual(["python", "java"]);
  });

  test("classifies every row into the expected state", () => {
    expect(rows.map(({ state }) => state)).toEqual([
      "duplicate", "new", "error", "error", "error", "duplicate", "new", "new",
      "unchanged", "changed", "possible_duplicate",
    ]);
    expect(rows[0].group).toBe(rows[5].group);
    expect(rows[2].issues).toContain("name");
    expect(rows[3].issues).toContain("email");
    expect(rows[4].issues).toContain("roll");
    expect(rows[1].issues).toEqual(expect.arrayContaining(["emailTypo", "phone"]));
    expect(rows[7].issues).toContain("timestamp");
    expect(state(9)).toBe("unchanged");
  });

  test("changed rows carry a field diff against the stored record", () => {
    const changed = rows[9];
    expect(changed.match).toBe("existing-1");
    expect(changed.diff).toEqual([{ field: "name", before: "Edited Before", after: "Existing Edited" }]);
  });

  test("counts match the states", () => {
    expect(reviewCounts(rows)).toMatchObject({
      rows: 11, valid: 8, errors: 3, duplicates: 2, possible_duplicates: 1, new: 3, unchanged: 1, changed: 1, warnings: 7,
    });
  });
});

describe("incremental re-import", () => {
  test("re-uploading the committed file yields only unchanged rows", () => {
    const first = review(dirty, []).filter(({ state }) => state === "new" || state === "duplicate");
    // "these are different people" would fail on a shared roll, so keep the first of the group.
    const committed = first.filter(({ row }) => row !== 6).map((row, index) => stored(row, `p${index}`));
    const again = review(dirty, committed);
    expect(again.filter(({ state }) => state !== "error" && state !== "unchanged").map(({ row, state }) => [row, state]))
      .toEqual([[6, "possible_duplicate"]]);
  });

  test("an alias session and reordered sessions are not a change", () => {
    const columns = mapping.slice(1, 4).concat(mapping[7]);
    const [row] = review([["Aarav Sharma", "aarav@example.com", "BTECH/10123/23", "C Plus Plus, Python"]], [], columns);
    const saved = { ...stored(row, "a"), sessions: ["python", "c++"] };
    expect(review([["Aarav Sharma", "aarav@example.com", "BTECH/10123/23", "Python, C Plus Plus"]], [saved], columns)[0].state)
      .toBe("unchanged");
  });

  test("unmapped columns are not compared", () => {
    const columns = mapping.slice(1, 4);
    const [row] = review([["Kabir Rao", "kabir@example.com", "BTECH/10200/23"]], [], columns);
    const saved = { ...stored(row, "k"), branch: "EEE", contact_number: "9876555555", sessions: ["go"] };
    expect(review([["Kabir Rao", "kabir@example.com", "BTECH/10200/23"]], [saved], columns)[0].state).toBe("unchanged");
  });

  test("a 400-row registration export reviews quickly with unique identities", () => {
    const header = mapping.map(({ header }) => header);
    const rows = Array.from({ length: 400 }, (_, index) => [
      `15/12/2026 ${String(10 + (index % 12)).padStart(2, "0")}:00:00`, `Participant ${index + 1}`,
      `p${index + 1}@example.com`, `BTECH/${20000 + index}/23`, ["CSE", "ECE", "EEE", "ME"][index % 4],
      `9${String(800000000 + index)}`, "", ["Python", "C++", "Java", "Python, Java"][index % 4], "", "M",
    ]);
    const csv = Papa.unparse([header, ...rows]);
    const started = performance.now();
    const result = review(parse(csv), []);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(reviewCounts(result)).toMatchObject({ rows: 400, new: 400, errors: 0 });
  });
});
