import { copy } from "./copy";

export const isAboutPath = (pathname: string) => /^\/(about|privacy)\/?$/.test(pathname);

/** Public page describing the club, the emails we send and how data is used (needed for SES review). */
export function About() {
  const text = copy.about;
  return (
    <article className="about">
      <p>{copy.clubName}</p>
      <h1>{text.title}</h1>
      <p>{text.intro}</p>
      <h2>{text.emailsTitle}</h2>
      <ul>{text.emails.map((line) => <li key={line}>{line}</li>)}</ul>
      <h2>{text.privacyTitle}</h2>
      <ul>{text.privacy.map((line) => <li key={line}>{line}</li>)}</ul>
      <h2>{text.contactTitle}</h2>
      <p>{text.contact}</p>
      <p><a href="/">{text.back}</a></p>
    </article>
  );
}
