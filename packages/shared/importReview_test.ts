import { classifyRows, validateRows } from "./importReview.ts";

Deno.test("review normalizes fields, flags invalid rows and groups duplicates", () => {
  const rows = validateRows([
    [" McDonald   Kumar ", "REG@EXAMPLE.COM", " bit / 01 ", "+91 9876543210", "Python, C++", "15/12/2026 17:00:00"],
    ["Another Name", "reg@example.com", "BIT/02", "", "C++", "16/12/2026 17:00:00"],
    ["", "bad-email", "", "", "", "31/02/2026 14:00:00"],
  ], [
    {header:"Name",field:"name"}, {header:"Contact",field:"email"}, {header:"ID",field:"roll_no"},
    {header:"Mobile",field:"phone"}, {header:"Topics",field:"sessions",splitSessions:true},
    {header:"Timestamp",field:"registered_at",dateFormat:"auto"},
  ], "roll_no", "Asia/Kolkata");
  const [first, second, third] = classifyRows(rows, [], "roll_no");
  if (first.values.name !== "McDonald Kumar" || first.values.roll_no !== "BIT/01"
    || first.values.contact_number !== "9876543210" || first.sessions.join(",") !== "Python,C++"
    || first.values.registered_at !== "2026-12-15T11:30:00.000Z") throw new Error("Unexpected normalization");
  if (first.state !== "duplicate" || second.state !== "duplicate" || third.state !== "error"
    || !third.issues.includes("timestamp")) throw new Error("Unexpected review classification");
});

Deno.test("database comparisons distinguish unchanged, changed, and possible duplicate", () => {
  const mapping = [{header:"Name",field:"name"}, {header:"Email",field:"email"}, {header:"Roll",field:"roll_no"}];
  const original = { ...validateRows([["Original", "old@example.com", "A1"]], mapping, "roll_no", "Asia/Kolkata")[0].values, id: "p1", sessions: [] };
  const rows = validateRows([
    ["Original", "old@example.com", "A1"],
    ["Corrected", "new@example.com", "A1"],
    ["Other", "old@example.com", "B2"],
  ], mapping, "roll_no", "Asia/Kolkata");
  const states = rows.map((row) => classifyRows([row], [original], "roll_no")[0].state);
  if (states.join(",") !== "unchanged,changed,possible_duplicate") throw new Error(states.join(","));
});
