import { startTransition, StrictMode } from "react";
import { hydrateRoot } from "react-dom/client";
import { HydratedRouter } from "react-router/dom";
import { appBase } from "./lib/base.js";

declare global {
  var __reactRouterContext: { basename?: string } | undefined;
}

// One build serves every hosted review under its own path, so the router's basename is decided
// by the page rather than at build time. With no base the build's own "/" stands.
const base = appBase();
if (base && globalThis.__reactRouterContext) {
  globalThis.__reactRouterContext.basename = base;
}

startTransition(() => {
  hydrateRoot(
    document,
    <StrictMode>
      <HydratedRouter />
    </StrictMode>,
  );
});
