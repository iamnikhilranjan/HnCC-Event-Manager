import { useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { AttendanceWindows } from "./AttendanceWindows";
import { eventRequest } from "./eventApi";

type Event = { id: string; name: string };
type Volunteer = { id: string; full_name: string };
type Assignment = { event_id: string; volunteer_id: string };
type Roster = { events: Event[]; volunteers: Volunteer[]; assignments: Assignment[] };

const messages = copy.staff;

export function EventVolunteers({ projectUrl, headers, admin }: {
  projectUrl: string;
  headers: HeadersInit;
  admin: boolean;
}) {
  const [roster, setRoster] = useState<Roster>();
  const [eventId, setEventId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([
      eventRequest<Event[]>(projectUrl, headers, "events?select=id,name&order=name"),
      admin ? eventRequest<Volunteer[]>(projectUrl, headers, "profiles?select=id,full_name&role=eq.volunteer&active=is.true&order=full_name") : [],
      admin ? eventRequest<Assignment[]>(projectUrl, headers, "event_volunteers?select=event_id,volunteer_id") : [],
    ]).then(([events, volunteers, assignments]) => {
      if (!active) return;
      setRoster({ events, volunteers, assignments });
      setEventId(events[0]?.id ?? "");
    }).catch(() => {
      if (active) setError(true);
    });
    return () => { active = false; };
  }, [admin, headers, projectUrl]);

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
      const assignments = await eventRequest<Assignment[]>(projectUrl, headers, "event_volunteers?select=event_id,volunteer_id");
      setRoster({ ...roster, assignments });
      setSelected([]);
      setNotice(messages.assigned);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const assigned = new Set(roster?.assignments.filter((row) => row.event_id === eventId).map((row) => row.volunteer_id));
  const available = roster?.volunteers.filter((person) => !assigned.has(person.id)) ?? [];

  return (
    <section className="event-roster">
      <h3>{admin ? messages.eventVolunteers : messages.myEvents}</h3>
      {error && <p role="alert">{messages.rosterError}</p>}
      {!roster && !error && <p role="status">{messages.loading}</p>}
      {roster && !roster.events.length && <p>{messages.noEvents}</p>}
      {!admin && !!roster?.events.length && (
        <ul>{roster.events.map((event) => <li key={event.id}>{event.name}</li>)}</ul>
      )}
      {admin && !!roster?.events.length && (
        <>
          <div className="event-picker">
            <label htmlFor="event-selection">{messages.chooseEvent}</label>
            <div className="event-select">
              <select id="event-selection" value={eventId} disabled={busy} onChange={(event) => {
                setEventId(event.target.value);
                setSelected([]);
                setNotice("");
              }}>
                {roster.events.map((event) => <option key={event.id} value={event.id}>{event.name}</option>)}
              </select>
            </div>
          </div>
          <form className="invite__form event-roster__form" onSubmit={assign}>
            <h4>{messages.roster}</h4>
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
            {notice && <p role="status">{notice}</p>}
          </form>
          <AttendanceWindows key={eventId} eventId={eventId} projectUrl={projectUrl} headers={headers} />
        </>
      )}
    </section>
  );
}
