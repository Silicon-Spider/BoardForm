// usePageTitle(): a page names itself in the window title.
//
// Every route has a default title ("Arena · BoardForm", set by App from routes.ts). A page that
// knows more — the engine, match, network or help topic it shows — calls
//   usePageTitle(`${engine.name} · Workshop`)   →  "Classic · Workshop · BoardForm"
// and the default comes back by itself when the page goes away.
import { useEffect } from "react";
import { getRoute, useRoute } from "./router";
import { APP_NAME, documentTitleFor } from "./routes";

/** The hook instance whose title is showing, so that only it puts the route's default back. */
let owner: symbol | null = null;

/**
 * Shows `title` (followed by " · BoardForm") as the window title while the calling page is mounted.
 * Pass null while the name is not known yet (a record that is still loading): the route's default
 * title stays.
 */
export function usePageTitle(title: string | null | undefined): void {
  // The path is a dependency because App resets the title to the route's default on every path
  // change (its effect runs before the page's), so the page's title has to be applied again.
  const { path } = useRoute();
  useEffect(() => {
    const text = title?.trim();
    if (!text) return;
    const me = Symbol("page title");
    owner = me;
    document.title = `${text} · ${APP_NAME}`;
    return () => {
      // Undo only our own title: a page that mounted meanwhile may already have set its own.
      if (owner !== me) return;
      owner = null;
      document.title = documentTitleFor(getRoute().path);
    };
  }, [title, path]);
}
