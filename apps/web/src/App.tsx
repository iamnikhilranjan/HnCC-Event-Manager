import { copy } from "./copy";
import { StaffSignIn } from "./StaffSignIn";
import { Invite, type Invitation } from "./Invite";
import { PassPage, readPassToken } from "./PassPage";

export function App({ invitation }: { invitation?: Invitation }) {
  const passToken = typeof window === "undefined" ? undefined : readPassToken(window.location.pathname);
  return (
    <>
      <header className="site-header">
        <div className="site-header__content">{copy.appName}</div>
      </header>
      <main className="event-shell">
        {passToken ? <PassPage token={passToken} /> : invitation ? (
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
