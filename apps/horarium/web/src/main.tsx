import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { KioskApp } from "./kiosk/KioskApp.tsx";
import { createAppRouter } from "./router.tsx";
import { revealScrollbars } from "./lib/scrollbars.ts";
import "./styles.css";

revealScrollbars();

// /rejestracja is the patient form on the clinic iPad: its own screen, no staff UI around it.
const kiosk = /^\/rejestracja\/?$/.test(location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>{kiosk ? <KioskApp /> : <RouterProvider router={createAppRouter()} />}</StrictMode>,
);
