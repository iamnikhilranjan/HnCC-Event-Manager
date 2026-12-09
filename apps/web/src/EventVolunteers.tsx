import { useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { AttendanceWindows } from "./AttendanceWindows";
import { CreateEvent } from "./CreateEvent";
import { CsvMapping } from "./CsvMapping";
import { EventLifecycle } from "./EventLifecycle";
import { InviteVolunteer } from "./InviteVolunteer";
import { Participants } from "./Participants";
import { SendQr } from "./SendQr";
import { Scanner } from "./Scanner";
import { DayOverrides } from "./DayOverrides";
import { eventRequest } from "./eventApi";

type Event = { id: string; name: string; slug?: string; status?: "draft" | "open" | "closed"; start_date?: string | null; end_date?: string | null };

function urlEventSlug() {
  return /^\/e\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(?:settings|import|participants|send|scan)\/?$/.exec(window.location.pathname)?.[1];
}

type Section = "settings" | "import" | "participants" | "send" | "scan";
function urlSection(): Section {
  if (typeof window === "undefined") return "settings";
  const match = /\/(import|participants|send|scan)\/?$/.exec(window.location.pathname);
  return (match?.[1] as Section | undefined) ?? "settings";
}

function eventUrl(event: Event, section: Section = "settings") {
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
      if (admin && current?.slug && !urlEventSlug()) {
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
    }
    window.addEventListener("popstate", restoreSelection);
    return () => window.removeEventListener("popstate", restoreSelection);
  }, [admin, roster]);

  function chooseEvent(event: Event, nextSection: Section = section) {
    setSection(nextSection);
    setEventId(event.id);
    setSelected([]);
    setNotice("");
    if (event.slug && window.location.pathname !== eventUrl(event, nextSection)) {
      window.history.pushState(null, "", eventUrl(event, nextSection));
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

  return (
    <section className="event-roster">
      <h3>{admin ? (currentEvent?.name ?? messages.chooseEvent) : messages.myEvents}</h3>
      {admin && roster && (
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
          {!creating && (
            <div className="invite__form"><button type="button" onClick={() => setCreating(true)} disabled={busy}>
              {copy.events.newEvent}
            </button></div>
          )}
        </div>
      )}
      {admin && creating && (
        <CreateEvent projectUrl={projectUrl} headers={headers} onCancel={() => setCreating(false)} onCreated={refreshEvents} />
      )}
      {error && <p role="alert">{messages.rosterError}</p>}
      {!roster && !error && <p role="status">{messages.loading}</p>}
      {roster && !roster.events.length && <p>{messages.noEvents}</p>}
      {!admin && !!roster?.events.length && (
        <ul>{roster.events.map((event) => <li key={event.id}>{event.name}</li>)}</ul>
      )}
      {admin && !creating && currentEvent && (
        <nav className="invite__form mfa__actions event-roster__form">
          <button type="button" className={section === "settings" ? undefined : "mfa__secondary"}
            aria-current={section === "settings" ? "page" : undefined}
            onClick={() => chooseEvent(currentEvent, "settings")}>{copy.csv.settings}</button>
          <button type="button" className={section === "participants" ? undefined : "mfa__secondary"}
            aria-current={section === "participants" ? "page" : undefined}
            onClick={() => chooseEvent(currentEvent, "participants")}>{copy.participants.title}</button>
          <button type="button" className={section === "send" ? undefined : "mfa__secondary"}
            aria-current={section === "send" ? "page" : undefined}
            onClick={() => chooseEvent(currentEvent, "send")}>{copy.sendQr.title}</button>
          {currentEvent.status === "open" && (
            <button type="button" className={section === "scan" ? undefined : "mfa__secondary"}
              aria-current={section === "scan" ? "page" : undefined}
              onClick={() => chooseEvent(currentEvent, "scan")}>{copy.scanner.title}</button>
          )}
          <button type="button" className={section === "import" ? undefined : "mfa__secondary"}
            aria-current={section === "import" ? "page" : undefined}
            onClick={() => chooseEvent(currentEvent, "import")}>{copy.csv.title}</button>
        </nav>
      )}
      {admin && !creating && currentEvent && section === "participants" && (
        <Participants key={eventId} eventId={eventId} eventStatus={currentEvent.status ?? "draft"}
          projectUrl={projectUrl} headers={headers} />
      )}
      {admin && !creating && currentEvent && section === "scan" && currentEvent.status === "open" && (
        <Scanner key={eventId} eventId={eventId} projectUrl={projectUrl} headers={headers} />
      )}
      {admin && !creating && currentEvent && section === "send" && (
        <SendQr key={eventId} eventId={eventId} event={currentEvent} projectUrl={projectUrl} headers={headers} />
      )}
      {admin && !creating && currentEvent && section === "import" && (
        <CsvMapping key={eventId} eventId={eventId} projectUrl={projectUrl} headers={headers} />
      )}
      {admin && !creating && roster && currentEvent && section === "settings" && (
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
          {currentEvent.status && <EventLifecycle key={`${eventId}:${currentEvent.status}`}
            status={currentEvent.status} eventId={eventId} projectUrl={projectUrl} headers={headers}
            onChanged={() => refreshEvents(eventId, true)} />}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
