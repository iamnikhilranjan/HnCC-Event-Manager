import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { App } from "./App";
import { copy } from "./copy";

test("the foundation shell identifies the app and current event", () => {
  const html = renderToStaticMarkup(<App />);

  expect(html).toContain(copy.appName);
  expect(html).toContain(`<h1>${copy.homeTitle}</h1>`);
  expect(html).toContain("<main");
  expect(html).toContain(copy.access.title);
  expect(html).toContain(copy.access.role);
  expect(html).toContain('<option value="admin">Admin</option>');
  expect(html).toContain('<option value="volunteer">Volunteer</option>');
  expect(html.toLowerCase()).toContain('autocomplete="current-password"');
});

test("the public about page explains the emails and links back", async () => {
  const { About, isAboutPath } = await import("./About");
  const html = renderToStaticMarkup(<About />);
  expect(html).toContain(copy.about.title);
  expect(html).toContain("hnccbits@gmail.com");
  expect(html).toContain('href="/"');
  expect(isAboutPath("/about")).toBe(true);
  expect(isAboutPath("/privacy/")).toBe(true);
  expect(isAboutPath("/about/x")).toBe(false);
});

test("the sign-in page links to the about page", () => {
  expect(renderToStaticMarkup(<App />)).toContain('href="/about"');
});
