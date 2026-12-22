import { useRouteError } from "react-router";
import type { Route } from "./+types/diff.js";
import { queryClient } from "../lib/query-client.js";
import { diffOptions } from "../queries/diff.js";
import { repoInfoOptions } from "../queries/info.js";
import { DiffPage } from "../components/diff/diff-page.js";
import { ErrorPage } from "../components/error-page.js";

export async function clientLoader({ request }: Route.ClientLoaderArgs) {
  const url = new URL(request.url);
  const theme = url.searchParams.get("theme") as "light" | "dark" | null;
  const view = url.searchParams.get("view") as "split" | "unified" | null;

  await Promise.all([
    queryClient.ensureQueryData(diffOptions(false)),
    queryClient.ensureQueryData(repoInfoOptions()),
  ]);

  return { theme, view };
}

export default function DiffRoute() {
  return <DiffPage />;
}

export function ErrorBoundary() {
  const error = useRouteError();

  return (
    <ErrorPage
      error={error}
      actions={[
        { label: "Reload page", primary: true, onClick: () => globalThis.location.reload() },
      ]}
    />
  );
}
