import { copy } from "./copy";
import { StaffSignIn } from "./StaffSignIn";
import { Invite, type Invitation } from "./Invite";
import { PassPage, readPassToken } from "./PassPage";
import { About, isAboutPath } from "./About";

export function App({ invitation }: { invitation?: Invitation }) {
  const pathname = typeof window === "undefined" ? "/" : window.location.pathname;
  const passToken = readPassToken(pathname);
  return (
    <>
      <header className="site-header">
        <div className="site-header__content">{copy.appName}</div>
      </header>
      <main className="event-shell">
        {passToken ? <PassPage token={passToken} /> : isAboutPath(pathname) ? <About /> : invitation ? (
          <Invite invitation={invitation} />
        ) : (
          <>
            <p>{copy.clubName}</p>
            <h1>{copy.eventName}</h1>
            <StaffSignIn />
            <p className="about-link"><a href="/about">{copy.aboutLink}</a></p>
          </>
        )}
      </main>
    </>
  );
}
