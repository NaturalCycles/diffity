import { redirect, type ClientLoaderFunctionArgs } from "react-router";

/** The query goes along, so a link to a session can name the mode it opens in. */
export function clientLoader({ request }: ClientLoaderFunctionArgs) {
  throw redirect(`/diff${new URL(request.url).search}`);
}

export default function Index() {
  return null;
}
