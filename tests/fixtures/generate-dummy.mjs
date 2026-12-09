// Generates a deterministic, fictional Google Forms registration export for demos and tests.
// Usage: node tests/fixtures/generate-dummy.mjs [rows=400] > tests/fixtures/dummy-registrations.csv
// Every address uses reserved example domains, so nothing can reach a real inbox.
const count = Number(process.argv[2] ?? 400);
let seed = 2026;
const random = () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const pick = (items) => items[Math.floor(random() * items.length)];

const first = ["Aarav", "Riya", "Kabir", "Ananya", "Vihaan", "Ishita", "Arjun", "Diya", "Reyansh", "Saanvi", "Aditya",
  "Meera", "Rohan", "Kavya", "Siddharth", "Priya", "Aryan", "Neha", "Karan", "Pooja", "Nikhil", "Sneha", "Rahul",
  "Tanvi", "Yash", "Aisha", "Dev", "Simran", "Harsh", "Nandini"];
const last = ["Sharma", "Kumar", "Singh", "Das", "Mahato", "Gupta", "Verma", "Mishra", "Rao", "D'Souza", "Prasad",
  "Oraon", "Munda", "Choudhary", "Banerjee", "Sinha", "Jha", "Pandey", "Soren", "Tiwari"];
const branches = ["CSE", "ECE", "EEE", "ME", "CE", "IT", "Chemical", "Metallurgy"];
const sessions = ["Python", "C++", "Java", "Web Development", "DSA"];
const domains = ["example.com", "example.org", "example.net"];
const quote = (value) => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

const rows = [["Timestamp", "Name", "Email Address", "Roll No.", "Branch", "Contact Number", "WhatsApp Number",
  "Session you want to attend", "Suggestions/Feedback", "T-shirt size"]];
for (let index = 0; index < count; index++) {
  const name = `${pick(first)} ${pick(last)}`;
  const year = pick(["22", "23", "24"]);
  const roll = `BTECH/${10000 + index}/${year}`;
  const phone = `${pick(["6", "7", "8", "9"])}${String(Math.floor(random() * 1e9)).padStart(9, "0")}`;
  const day = 1 + Math.floor(index / 40);
  const time = `${String(9 + (index % 12)).padStart(2, "0")}:${String(Math.floor(random() * 60)).padStart(2, "0")}:00`;
  const chosen = [...new Set([pick(sessions), ...(random() < 0.3 ? [pick(sessions)] : [])])];
  const email = `${name.toLowerCase().replace(/[^a-z]+/g, ".")}${index}@${pick(domains)}`;
  rows.push([
    `${String(day).padStart(2, "0")}/11/2026 ${time}`, name,
    index % 97 === 13 ? email.replace("example", "exmaple") : email,           // occasional typo'd domain
    index % 50 === 7 ? roll.toLowerCase().replace("/", " / ") : roll,          // messy roll number
    pick(branches),
    index % 9 === 0 ? `+91 ${phone.slice(0, 5)} ${phone.slice(5)}` : phone,    // mixed phone formats
    random() < 0.6 ? phone : "",                                               // WhatsApp often blank
    chosen.join(", "),
    random() < 0.1 ? pick(["Excited!", "Please share slides", "First time attending, looking forward"]) : "",
    pick(["S", "M", "L", "XL"]),
  ]);
}
// A few realistic problems: a duplicate submission, a missing email, a resubmission with a new session.
rows.push([...rows[5]].map((value, column) => column === 0 ? "05/11/2026 18:00:00" : value));
rows.push([...rows[12]].map((value, column) => column === 2 ? "" : column === 0 ? "06/11/2026 10:00:00" : value));
rows.push([...rows[20]].map((value, column) => column === 7 ? "DSA" : column === 0 ? "07/11/2026 11:30:00" : value));
process.stdout.write(rows.map((row) => row.map(quote).join(",")).join("\n") + "\n");
