import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { AttendanceWindows } from "./AttendanceWindows";
import { CreateEvent } from "./CreateEvent";
import { CsvMapping } from "./CsvMapping";
import { EventLifecycle } from "./EventLifecycle";
import { InviteVolunteer } from "./InviteVolunteer";
import { Participants } from "./Participants";
import { SendEmail } from "./SendEmail";
import { Scanner } from "./Scanner";
import { DayOverrides } from "./DayOverrides";
import { Dashboard } from "./Dashboard";
import { AttendanceGrid } from "./AttendanceGrid";
import { Reports } from "./Reports";
import { AllEvents, type EventRow } from "./AllEvents";
// pdf-lib, fontkit and PDF.js load only when Certificates is opened.
const Certificates = lazy(() => import("./Certificates").then((module) => ({ default: module.Certificates })));
import { Users } from "./Users";
import { AuditLog } from "./AuditLog";
import { SystemHealth } from "./SystemHealth";
import { eventRequest } from "./eventApi";

type Event = {
  id: string; name: string; slug?: string; status?: "draft" | "open" | "closed" | "archived";
  start_date?: string | null; end_date?: string | null; timezone?: string;
};

const sections = ["dashboard", "participants", "send", "certificates", "scan", "attendance", "reports", "import", "settings"] as const;
type Section = typeof sections[number];
const sectionPattern = sections.join("|");

function urlEventSlug() {
  return new RegExp(`^/e/([a-z0-9]+(?:-[a-z0-9]+)*)/(?:${sectionPattern})/?$`).exec(window.location.pathname)?.[1];
}

function urlSection(): Section {
  if (typeof window === "undefined") return "dashboard";
  const match = new RegExp(`/(${sectionPattern})/?$`).exec(window.location.pathname);
  return (match?.[1] as Section | undefined) ?? "dashboard";
}

/** Screens not tied to an event (CR-01 §3): All events, Users, Audit log. */
type Page = "events" | "users" | "audit" | "health";
function urlPage(): Page | undefined {
  if (typeof window === "undefined") return undefined;
  return /^\/(events|users|audit|health)\/?$/.exec(window.location.pathname)?.[1] as Page | undefined;
}

function pageTitle(page: Page) {
  return { events: copy.nav.allEvents, users: copy.nav.users, audit: copy.nav.audit, health: copy.nav.health }[page];
}

function eventUrl(event: Event, section: Section = "dashboard") {
  return `/e/${event.slug}/${section}`;
}
type Volunteer = { id: string; full_name: string };
type Assignment = { event_id: string; volunteer_id: string };
type Roster = { events: Event[]; volunteers: Volunteer[]; assignments: Assignment[] };

const messages = copy.access;

export function EventVolunteers({ projectUrl, headers, admin }: {
  projectUrl: string;
  headers: HeadersInit;
  admin: boolean;
}) {
  const [roster, setRoster] = useState<Roster>();
  const [eventId, setEventId] = useState("");
  const [section, setSection] = useState<Section>(urlSection);
  const [sendStarter, setSendStarter] = useState<"lowAttendance">();
  const [page, setPage] = useState<Page | undefined>(() => admin ? urlPage() : undefined);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([
      admin
        ? eventRequest<Event[]>(projectUrl, headers, "rpc/admin_events", {})
        : eventRequest<Event[]>(projectUrl, headers, "events?select=id,name&order=name"),
      admin ? eventRequest<Volunteer[]>(projectUrl, headers, "profiles?select=id,full_name&role=eq.volunteer&active=is.true&order=full_name") : [],
      admin ? eventRequest<Assignment[]>(projectUrl, headers, "event_staff?select=event_id,volunteer_id:profile_id") : [],
    ]).then(([events, volunteers, assignments]) => {
      if (!active) return;
      setRoster({ events, volunteers, assignments });
      const current = admin && urlEventSlug() ? events.find((event) => event.slug === urlEventSlug()) : events[0];
      setEventId(current?.id ?? "");
      if (admin && current?.slug && !urlEventSlug() && !urlPage()) {
        window.history.replaceState(null, "", eventUrl(current));
      }
    }).catch(() => {
      if (active) setError(true);
    });
    return () => { active = false; };
  }, [admin, headers, projectUrl]);

  useEffect(() => {
    if (!admin || !roster) return;
    function restoreSelection() {
      const slug = urlEventSlug();
      const current = slug ? roster?.events.find((event) => event.slug === slug) : roster?.events[0];
      setEventId(current?.id ?? "");
      setSelected([]);
      setNotice("");
      setCreating(false);
      setSection(urlSection());
      setPage(urlPage());
    }
    window.addEventListener("popstate", restoreSelection);
    return () => window.removeEventListener("popstate", restoreSelection);
  }, [admin, roster]);

  function choosePage(next: Page) {
    setPage(next);
    setCreating(false);
    setNotice("");
    if (window.location.pathname !== `/${next}`) window.history.pushState(null, "", `/${next}`);
  }

  function openParticipant(id: string) {
    if (!currentEvent) return;
    window.history.pushState(null, "", `${eventUrl(currentEvent, "participants")}?p=${id}`);
    setSection("participants");
  }

  async function openFromList(row: EventRow) {
    // Archived events are not in the switcher; add the one being opened so its read-only screens work.
    setRoster((current) => current && !current.events.some((event) => event.id === row.id)
      ? { ...current, events: [...current.events, row] } : current);
    chooseEvent(row, row.status === "archived" ? "reports" : "dashboard");
  }

  function chooseEvent(event: Event, nextSection: Section = section) {
    setPage(undefined);
    setSection(nextSection);
    setEventId(event.id);
    setSendStarter(undefined);
    setSelected([]);
    setNotice("");
    if (event.slug && window.location.pathname !== eventUrl(event, nextSection)) {
      window.history.pushState(null, "", eventUrl(event, nextSection));
    }
  }

  async function reloadEvents() {
    try {
      const events = await eventRequest<Event[]>(projectUrl, headers, "rpc/admin_events", {});
      setRoster((current) => current ? { ...current, events } : current);
    } catch {
      setNotice(copy.events.refreshFailed);
    }
  }

  async function refreshEvents(id: string, statusChanged = false) {
    setCreating(false);
    try {
      const events = await eventRequest<Event[]>(projectUrl, headers, "rpc/admin_events", {});
      setRoster((current) => current ? { ...current, events } : current);
      const current = events.find((event) => event.id === id);
      if (current) chooseEvent(current);
      else if (statusChanged && events[0]) chooseEvent(events[0]);
      else if (statusChanged) {
        setEventId("");
        window.history.replaceState(null, "", "/");
      } else setNotice(copy.events.refreshFailed);
      if (statusChanged) setNotice(copy.events.saved);
    } catch {
      setNotice(copy.events.refreshFailed);
    }
  }

  async function refreshRoster() {
    try {
      const [volunteers, assignments] = await Promise.all([
        eventRequest<Volunteer[]>(projectUrl, headers, "profiles?select=id,full_name&role=eq.volunteer&active=is.true&order=full_name"),
        eventRequest<Assignment[]>(projectUrl, headers, "event_staff?select=event_id,volunteer_id:profile_id"),
      ]);
      setRoster((current) => current ? { ...current, volunteers, assignments } : current);
      setSelected((current) => current.filter((id) =>
        !assignments.some((item) => item.event_id === eventId && item.volunteer_id === id)));
    } catch {
      setError(true);
    }
  }

  async function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!roster || !eventId || !selected.length || busy) return;
    setBusy(true);
    setNotice("");
    setError(false);
    try {
      await eventRequest<number>(projectUrl, headers, "rpc/assign_event_volunteers", {
        p_event_id: eventId, p_volunteer_ids: selected,
      });
      const assignments = await eventRequest<Assignment[]>(projectUrl, headers, "event_staff?select=event_id,volunteer_id:profile_id");
      setRoster({ ...roster, assignments });
      setSelected([]);
      setNotice(messages.assigned);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const currentEvent = roster?.events.find((event) => event.id === eventId);
  const assigned = new Set(roster?.assignments.filter((row) => row.event_id === eventId).map((row) => row.volunteer_id));
  const available = roster?.volunteers.filter((person) => !assigned.has(person.id)) ?? [];

  const archived = currentEvent?.status === "archived";
  const tabs: [Section, string][] = currentEvent ? ([
    // Left to right in the order the event runs: import, review, send passes, scan, attendance,
    // certificates, reports. Settings last.
    ["dashboard", copy.nav.dashboard],
    ["import", copy.csv.title],
    ["participants", copy.participants.title],
    ["send", copy.sendEmail.title],
    ["scan", copy.scanner.title],
    ["attendance", copy.nav.attendance],
    ["certificates", copy.certificates.title],
    ["reports", copy.nav.reports],
    ["settings", copy.csv.settings],
  ] as [Section, string][]).filter(([id]) => archived ? ["dashboard", "attendance", "reports"].includes(id)
    : id !== "scan" || currentEvent.status === "open") : [];
  const showEvent = admin && !creating && !page && currentEvent;
  const timezone = currentEvent?.timezone ?? "Asia/Kolkata";

  return (
    <section className="event-roster">
      {admin && (
        <nav className="global-nav" aria-label={copy.nav.allEvents}>
          {(["events", "users", "audit", "health"] as const).map((id) => (
            <a key={id} href={`/${id}`} aria-current={page === id ? "page" : undefined}
              onClick={(event) => { event.preventDefault(); choosePage(id); }}>
              {pageTitle(id)}
            </a>
          ))}
        </nav>
      )}
      {admin && page && (
        <>
          {currentEvent?.slug && (
            <a className="page-back" href={eventUrl(currentEvent, section)}
              onClick={(event) => { event.preventDefault(); chooseEvent(currentEvent, section); }}>
              {copy.nav.backTo(currentEvent.name)}
            </a>
          )}
          <div className="page-header">
            <h3>{pageTitle(page)}</h3>
            {page === "events" && !creating && (
              <button type="button" className="page-header__action" onClick={() => setCreating(true)}>{copy.events.newEvent}</button>
            )}
          </div>
          {page === "events" && creating && (
            <CreateEvent projectUrl={projectUrl} headers={headers} onCancel={() => setCreating(false)} onCreated={refreshEvents} />
          )}
          {page === "events" && !creating && <AllEvents projectUrl={projectUrl} headers={headers}
            onOpen={(row) => void openFromList(row)} onChanged={() => { void reloadEvents(); void refreshRoster(); }} />}
          {page === "users" && <Users projectUrl={projectUrl} headers={headers} />}
          {page === "audit" && <AuditLog projectUrl={projectUrl} headers={headers} />}
          {page === "health" && <SystemHealth projectUrl={projectUrl} headers={headers} />}
        </>
      )}
      {!page && (!admin || !currentEvent) && <h3>{admin ? messages.chooseEvent : messages.myEvents}</h3>}
      {admin && !page && roster && (
        <div className="event-picker">
          {!!roster.events.length && (
            <>
              <label htmlFor="event-selection">{messages.chooseEvent}</label>
              <div className="event-select">
                <select id="event-selection" value={eventId} disabled={busy || creating} onChange={(event) => {
                  const next = roster.events.find((item) => item.id === event.target.value);
                  if (next) chooseEvent(next);
                }}>
                  {!eventId && <option value="" disabled>{messages.chooseEvent}</option>}
                  {roster.events.map((event) => (
                    <option key={event.id} value={event.id}>
                      {event.name}{event.status ? ` · ${copy.events.status[event.status]}` : ""}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
          {!roster.events.length && !creating && (
            <div className="invite__form"><button type="button" onClick={() => setCreating(true)} disabled={busy}>
              {copy.events.newEvent}
            </button></div>
          )}
        </div>
      )}
      {admin && creating && !page && (
        <CreateEvent projectUrl={projectUrl} headers={headers} onCancel={() => setCreating(false)} onCreated={refreshEvents} />
      )}
      {error && <p role="alert">{messages.rosterError}</p>}
      {!roster && !error && <p role="status">{messages.loading}</p>}
      {roster && !roster.events.length && !page && <p>{messages.noEvents}</p>}
      {!admin && !!roster?.events.length && (
        <ul>{roster.events.map((event) => <li key={event.id}>{event.name}</li>)}</ul>
      )}
      {showEvent && (
        <nav className="invite__form mfa__actions event-roster__form event-tabs">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" className={section === id ? undefined : "mfa__secondary"}
              aria-current={section === id ? "page" : undefined}
              onClick={() => chooseEvent(currentEvent, id)}>{label}</button>
          ))}
        </nav>
      )}
      {showEvent && section === "dashboard" && (
        <Dashboard key={eventId} eventId={eventId} projectUrl={projectUrl} headers={headers} />
      )}
      {showEvent && section === "attendance" && (
        <AttendanceGrid key={eventId} eventId={eventId} timezone={timezone} projectUrl={projectUrl} headers={headers}
          onOpenParticipant={openParticipant} />
      )}
      {showEvent && section === "reports" && currentEvent.slug && (
        <Reports key={eventId} eventId={eventId} eventSlug={currentEvent.slug} timezone={timezone}
          projectUrl={projectUrl} headers={headers} />
      )}
      {showEvent && !archived && section === "participants" && (
        <Participants key={eventId} eventId={eventId} eventStatus={currentEvent.status === "archived" ? "closed" : currentEvent.status ?? "draft"}
          projectUrl={projectUrl} headers={headers} />
      )}
      {showEvent && section === "scan" && currentEvent.status === "open" && (
        <Scanner key={eventId} eventId={eventId} projectUrl={projectUrl} headers={headers} />
      )}
      {showEvent && !archived && section === "send" && (
        <SendEmail key={`${eventId}:${sendStarter ?? ""}`} eventId={eventId} event={currentEvent} starter={sendStarter}
          projectUrl={projectUrl} headers={headers} />
      )}
      {showEvent && !archived && section === "certificates" && (
        <Suspense fallback={<p role="status">{copy.certificates.loading}</p>}>
          <Certificates key={eventId} eventId={eventId} projectUrl={projectUrl} headers={headers}
            onRemind={() => { chooseEvent(currentEvent, "send"); setSendStarter("lowAttendance"); }} />
        </Suspense>
      )}
      {showEvent && !archived && section === "import" && (
        <CsvMapping key={eventId} eventId={eventId} projectUrl={projectUrl} headers={headers} />
      )}
      {showEvent && !archived && roster && section === "settings" && (
        <>
          <form className="invite__form event-roster__form" onSubmit={assign}>
            <h4>{messages.eventVolunteers}</h4>
            {assigned.size ? (
              <ul>{roster.volunteers.filter((person) => assigned.has(person.id)).map((person) => (
                <li key={person.id}>{person.full_name}</li>
              ))}</ul>
            ) : <p>{messages.emptyRoster}</p>}
            {!!available.length ? (
              <fieldset disabled={busy}>
                <legend>{messages.selectVolunteers}</legend>
                {available.map((person) => (
                  <label className="roster-option" key={person.id}>
                    <input type="checkbox" checked={selected.includes(person.id)} onChange={(event) => {
                      const checked = event.target.checked;
                      setSelected((current) => checked ? [...current, person.id] : current.filter((id) => id !== person.id));
                    }} />
                    {person.full_name}
                  </label>
                ))}
              </fieldset>
            ) : <p>{messages.noVolunteers}</p>}
            {!!available.length && <button disabled={!selected.length || busy}>{messages.assign}</button>}

          </form>
          <InviteVolunteer key={eventId} projectUrl={projectUrl} headers={headers} eventId={eventId} onAssigned={refreshRoster} />
          <AttendanceWindows key={`${eventId}:${currentEvent.start_date ?? ""}:${currentEvent.end_date ?? ""}`}
            eventId={eventId} projectUrl={projectUrl} headers={headers}
            canEditDates={currentEvent.status === "draft"}
            startDate={currentEvent.start_date ?? null} endDate={currentEvent.end_date ?? null}
            onDatesConfigured={() => refreshEvents(eventId)} />
          {currentEvent.status === "open" && (
            <DayOverrides key={`overrides:${eventId}`} eventId={eventId}
              projectUrl={projectUrl} headers={headers} />
          )}
          {currentEvent.status && currentEvent.status !== "archived" && <EventLifecycle key={`${eventId}:${currentEvent.status}`}
            status={currentEvent.status} eventId={eventId} projectUrl={projectUrl} headers={headers}
            onChanged={() => refreshEvents(eventId, true)} />}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
