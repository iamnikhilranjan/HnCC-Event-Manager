# Dress rehearsal (plan §17, M7)

The full event-day flow, timed, on the real deployment (`events.hnccbits.com`). It uses
20 fake participants and 5 volunteers. Run it once SES production access is granted, or
before that with the sandbox notes below. It takes about 90 minutes with 6 people: 1 admin
and 5 volunteers, each with their own phone.

## Day before (admin, ~20 min)

1. **Event**: All events → create **"Rehearsal"**, prefix `RH`, 2 days. Set day 1's window to
   cover the rehearsal time and day 2 to the next day. Do not use the real event.
2. **Participants CSV**: 20 rows:
   - **14 team inboxes.** Use plus-addresses for people who need several, e.g.
     `name+rh1@gmail.com`, `name+rh2@gmail.com`.
   - **4 deliverable SES simulator addresses**: `success+rh1@simulator.amazonses.com` … `+rh4`.
   - **1 bounce**: `bounce@simulator.amazonses.com`.
   - **1 complaint**: `complaint@simulator.amazonses.com`.
   - **While SES is still in the sandbox**, every team inbox must first be verified in SES:
     AWS console → SES (ap-south-1) → Identities → Create identity → Email address. Simulator
     addresses work without verification.
3. **Volunteers**: invite 5 people as volunteers (Users → Invite) and assign them to Rehearsal.
   Each one signs in once on their phone and adds the app to the home screen.
4. **Backup**: run Actions → Backup by hand. System health shows it as the last backup.

## Rehearsal (timed)

Record the start and end time of each step in the table below.

| # | Step | Who | Expected |
| --- | --- | --- | --- |
| 1 | Import the CSV, review, approve all 20 | Admin | 20 approved; import shows in the audit log |
| 2 | Send QR → everyone; type the count to confirm | Admin | 20 queued, then sent within a few minutes. The bounce address ends as **bounced**, the complaint address as **complained** and no further mail goes to it |
| 3 | Everyone opens their email on a phone | Team | QR visible inline, typed code and pass link present, footer line about why they received it. Check Gmail web, Gmail app, Outlook and Apple Mail if available |
| 4 | Morning routine (runbook §1) | Admin + volunteers | Health clean, paper list printed, each volunteer test-scans |
| 5 | **Gate rush**: volunteers scan all deliverable passes, shown on other people's phones and on a laptop screen | Volunteers | Each shows **Checked in**; dashboard count rises live |
| 6 | Scan 3 passes a second time, on a different phone | Volunteers | **Already checked in** with the first time and scanner |
| 7 | Re-send one participant's pass, then scan the **old** QR | Admin + volunteer | **Old QR**; the new one checks in |
| 8 | Type a code by hand instead of scanning | Volunteer | Checks in |
| 9 | Airplane mode on one phone, scan | Volunteer | **Not recorded**, never "Checked in". Turn data back on and scan again: Checked in |
| 10 | Admin desk: manual mark with reason "paper list"; void one check-in with a reason | Admin | Both appear in the audit log; the voided person can be scanned again |
| 11 | Lost phone: deactivate one volunteer while their phone is open on the scanner | Admin | Their next scan says **Not allowed**; sign-in refused. Reactivate afterwards |
| 12 | Force-close day 1, scan; then clear it | Admin | **Outside check-in hours** while forced closed |
| 13 | End of day (runbook §6) | Admin | Absent list correct; Reports download and open in Excel/Sheets |

Times:

| Step | Start | End | Notes |
| --- | --- | --- | --- |
| | | | |

## Pass criteria (M7 acceptance)

- Everything above behaves as expected. **Present** on the dashboard equals the number of
  check-ins you counted, and no one was recorded twice.
- The gate rush (step 5) keeps up with people walking through, about 5 seconds per person per
  volunteer.
- No data errors in the attendance export.
- Findings are fixed. Then the human signs off and the code is frozen (runbook §10).

## Afterwards

Close the Rehearsal event (Event settings) so it stays out of the volunteers' event list.
Remove any test identities you verified in SES only for the rehearsal.
