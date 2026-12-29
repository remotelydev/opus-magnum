import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { KioskApp } from "./kiosk/KioskApp.tsx";
import { createAppRouter } from "./router.tsx";
import { onNotificationOpen, registerServiceWorker } from "./lib/push.ts";
import { revealScrollbars } from "./lib/scrollbars.ts";
import "./styles.css";

revealScrollbars();

// /rejestracja is the patient form on the clinic iPad: its own screen, no staff UI around it.
const kiosk = /^\/rejestracja\/?$/.test(location.pathname);

const router = kiosk ? null : createAppRouter();

// The staff app can be added to a phone's home screen and show notifications (public/sw.js, lib/push.ts).
if (router) {
  registerServiceWorker().catch(() => {});
  onNotificationOpen((url) => void router.navigate({ href: url }));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>{router ? <RouterProvider router={router} /> : <KioskApp />}</StrictMode>,
);
