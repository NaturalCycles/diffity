import { replace, type ClientLoaderFunctionArgs } from "react-router";

/**
 * The query goes along, so a link to a session can name the mode it opens in. The redirect replaces
 * this entry, so Back from the review leaves the page rather than landing here again.
 */
export function clientLoader({ request }: ClientLoaderFunctionArgs) {
  throw replace(`/diff${new URL(request.url).search}`);
}

export default function Index() {
  return null;
}
