import { copy } from "./copy";
import { StaffSignIn } from "./StaffSignIn";
import { Invite, type Invitation } from "./Invite";

export function App({ invitation }: { invitation?: Invitation }) {
  return (
    <>
      <header className="site-header">
        <div className="site-header__content">{copy.appName}</div>
      </header>
      <main className="event-shell">
        {invitation ? (
          <Invite invitation={invitation} />
        ) : (
          <>
            <p>{copy.clubName}</p>
            <h1>{copy.eventName}</h1>
            <StaffSignIn />
          </>
        )}
      </main>
    </>
  );
}
