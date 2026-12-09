// Plan §17 load test, step 2 (k6): 20 virtual scanners, 400 scans over 5 minutes plus 5 admin
// dashboards polling. Targets: p95 scan round trip < 800 ms, zero 5xx. Zero duplicates is checked
// in SQL by teardown.mjs --verify. 10% of passes are scanned a second time by another scanner,
// some at nearly the same moment, to exercise the one-row-per-day rule.
//
//   docker run --rm -i -v "$STATE_DIR:/state:ro" grafana/k6 run - < scripts/loadtest/scan-load.js
import http from "k6/http";
import exec from "k6/execution";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";

const state = JSON.parse(open("/state/state.json"));
const UNIQUE = state.passTokens.length;            // 400
const REPEATS = Math.floor(UNIQUE / 10);           // 40
const TOTAL = UNIQUE + REPEATS;

// Order: every pass once, with each repeat placed a few slots after its first scan.
const plan = [];
for (let i = 0; i < UNIQUE; i++) {
  plan.push(i);
  if (i % 10 === 0) plan.push(i);                  // back-to-back: concurrent duplicate
}

const serverErrors = new Counter("server_errors");
const unexpected = new Counter("unexpected_results");

export const options = {
  scenarios: {
    scanners: {
      executor: "constant-arrival-rate",
      exec: "scan",
      rate: TOTAL, timeUnit: "5m", duration: "5m",
      preAllocatedVUs: 20, maxVUs: 20,
    },
    dashboards: {
      executor: "constant-vus",
      exec: "dashboard",
      vus: 5, duration: "5m",
    },
  },
  thresholds: {
    "http_req_duration{name:scan}": ["p(95)<800"],
    "http_req_duration{name:dashboard}": ["p(95)<1500"],
    server_errors: ["count==0"],
    unexpected_results: ["count==0"],
    checks: ["rate==1"],
  },
};

const headers = (token) => ({
  apikey: state.anon, authorization: `Bearer ${token}`, "content-type": "application/json",
});

function uuid() {
  const h = "0123456789abcdef";
  let s = "";
  for (let i = 0; i < 32; i++) s += h[Math.floor(Math.random() * 16)];
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-a${s.slice(17, 20)}-${s.slice(20)}`;
}

export function scan() {
  const n = exec.scenario.iterationInTest;
  if (n >= plan.length) return;
  const scanner = state.volunteerTokens[n % state.volunteerTokens.length];
  const res = http.post(`${state.url}/rest/v1/rpc/scan_check_in`, JSON.stringify({
    p_token: state.passTokens[plan[n]], p_client_scan_id: uuid(), p_event_id: state.eventId, p_method: "qr",
  }), { headers: headers(scanner), tags: { name: "scan" } });
  if (res.status >= 500) serverErrors.add(1);
  const result = res.status === 200 ? res.json("result") : null;
  if (result !== "checked_in" && result !== "already_checked_in") unexpected.add(1, { status: String(res.status), result: String(result) });
  check(res, { "scan 200": (r) => r.status === 200 });
}

export function dashboard() {
  const res = http.post(`${state.url}/rest/v1/rpc/dashboard_summary`, JSON.stringify({ p_event_id: state.eventId }),
    { headers: headers(state.adminToken), tags: { name: "dashboard" } });
  if (res.status >= 500) serverErrors.add(1);
  check(res, { "dashboard 200": (r) => r.status === 200 });
  sleep(5);
}
