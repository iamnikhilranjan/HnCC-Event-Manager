import { copy } from "./copy";
import { StaffSignIn } from "./StaffSignIn";
import { Invite, type Invitation } from "./Invite";
import { PassPage, readPassToken } from "./PassPage";
import { About, isAboutPath } from "./About";
import { VerifyPage, isVerifyPath } from "./VerifyPage";

export function App({ invitation }: { invitation?: Invitation }) {
  const pathname = typeof window === "undefined" ? "/" : window.location.pathname;
  const passToken = readPassToken(pathname);
  return (
    <>
      <header className="site-header">
        <a className="site-header__content site-header__brand" href="/">
          <img src="/hncc-logo.png" alt={copy.logoAlt} width="36" height="36" />
          <span>{copy.appName}</span>
        </a>
      </header>
      <main className="event-shell">
        {passToken ? <PassPage token={passToken} /> : isVerifyPath(pathname) ? <VerifyPage pathname={pathname} /> : isAboutPath(pathname) ? <About /> : invitation ? (
          <Invite invitation={invitation} />
        ) : (
          <>
            <StaffSignIn hero={(
              <div className="app-hero">
                <p>{copy.clubName}</p>
                <h1>{copy.homeTitle}</h1>
              </div>
            )} />
            <p className="about-link"><a href="/about">{copy.aboutLink}</a></p>
          </>
        )}
      </main>
    </>
  );
}
