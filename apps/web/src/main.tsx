import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/overpass/latin-200.css";
import "@fontsource/overpass/latin-400.css";
import "@fontsource/overpass/latin-600.css";
import "@fontsource/overpass/latin-800.css";
import "@fontsource/overpass-mono/latin-400.css";
import "./styles/base.css";
import { App } from "./App";
import { readInvitation } from "./Invite";

const invitation = readInvitation(window.location);
if (invitation) {
  window.history.replaceState(window.history.state, "", window.location.pathname);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App invitation={invitation} />
  </StrictMode>,
);
