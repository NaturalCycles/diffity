import { useState } from 'react';
import { sessionFlowUrl } from '../lib/review-link.js';
import { usePreference } from './use-preference.js';

/** The reader's choice to add a link to the session to a review's summary, kept as a preference. */
export interface LinkInReview {
  url: string;
  checked: boolean;
  setChecked: (checked: boolean) => void;
}

/** Null where the page is not served by the hosted server, so the session has no address to share. */
export function useLinkInReview(): LinkInReview | null {
  const [url] = useState(sessionFlowUrl);
  const [chosen, setChosen] = usePreference('linkInReview');
  return url === null ? null : { url, checked: chosen ?? false, setChecked: setChosen };
}
