import { useEffect } from "react";
import { pageTitle } from "./routes.ts";

/**
 * The browser tab says where the user is: "Kowalski Jan · Horarium", "Terminarz · Horarium". Null leaves the
 * title to a screen inside (a parent's effect runs after its children's and would cover theirs).
 */
export function usePageTitle(title: string | null): void {
  useEffect(() => {
    if (title !== null) document.title = pageTitle(title);
  }, [title]);
}
