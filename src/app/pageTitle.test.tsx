// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { usePageTitle } from "./pageTitle";
import { navigate, useRoute } from "./router";
import { documentTitleFor } from "./routes";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What App does: the route's default title on every path change, before the page's own effect. */
function DefaultTitle() {
  const { path } = useRoute();
  useEffect(() => {
    document.title = documentTitleFor(path);
  }, [path]);
  return null;
}

function Page({ title }: { title: string | null }) {
  usePageTitle(title);
  return null;
}

let root: Root;
let host: HTMLElement;

async function go(to: string): Promise<void> {
  await act(async () => {
    navigate(to);
    // jsdom fires hashchange asynchronously.
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function render(page: React.ReactNode): Promise<void> {
  await act(async () => {
    root.render(
      <>
        <DefaultTitle />
        {page}
      </>,
    );
  });
}

beforeEach(async () => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await go("/engines/e1");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("usePageTitle", () => {
  it("shows the page's title and the route default while the name is unknown", async () => {
    await render(<Page title={null} />);
    expect(document.title).toBe("Workshop · BoardForm");
    await render(<Page title="Classic · Workshop" />);
    expect(document.title).toBe("Classic · Workshop · BoardForm");
    // A rename shows at once; blank text falls back to the default.
    await render(<Page title="Classic II · Workshop" />);
    expect(document.title).toBe("Classic II · Workshop · BoardForm");
    await render(<Page title="   " />);
    expect(document.title).toBe("Workshop · BoardForm");
  });

  it("keeps the page's title when the path changes under the same page", async () => {
    await go("/help/blocks");
    await render(<Page title="Blocks · Help" />);
    expect(document.title).toBe("Blocks · Help · BoardForm");
    // Same title text on another path: App resets to the default, the page puts its title back.
    await go("/help/limits");
    expect(document.title).toBe("Blocks · Help · BoardForm");
  });

  it("puts the route default back when the page goes away", async () => {
    await render(<Page title="Classic · Workshop" />);
    await go("/arena");
    await render(null);
    expect(document.title).toBe("Arena · BoardForm");
  });

  it("does not undo a title that the next page already set", async () => {
    // The old page unmounts after the new one mounted (as when a lazily loaded page keeps the old
    // one on screen): its clean-up must not overwrite the new page's title.
    await render(<Page key="old" title="Classic · Workshop" />);
    await go("/arena/m1");
    await act(async () => {
      root.render(
        <>
          <DefaultTitle />
          <Page key="old" title="Classic · Workshop" />
          <Page key="new" title="Blocky vs Classic · Arena" />
        </>,
      );
    });
    expect(document.title).toBe("Blocky vs Classic · Arena · BoardForm");
    await act(async () => {
      root.render(
        <>
          <DefaultTitle />
          <Page key="new" title="Blocky vs Classic · Arena" />
        </>,
      );
    });
    expect(document.title).toBe("Blocky vs Classic · Arena · BoardForm");
  });
});
