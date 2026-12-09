import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { App } from "./App";
import { copy } from "./copy";

test("the foundation shell identifies the app and current event", () => {
  const html = renderToStaticMarkup(<App />);

  expect(html).toContain(copy.appName);
  expect(html).toContain(`<h1>${copy.eventName}</h1>`);
  expect(html).toContain("<main");
  expect(html).toContain(copy.staff.title);
  expect(html.toLowerCase()).toContain('autocomplete="current-password"');
});
