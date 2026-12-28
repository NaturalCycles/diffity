import { EXAMPLE_POST_NOTE, SET_UP_URL } from '../../lib/example.js'

/** What stands with the disabled buttons that would post the example, and where to go for a real review. */
export function ExamplePostNote(props: { className?: string }) {
  return (
    <p className={props.className} data-testid="example-post-note">
      {EXAMPLE_POST_NOTE}{' '}
      <a href={SET_UP_URL} className="text-accent hover:text-accent-hover whitespace-nowrap">
        Set up diffity →
      </a>
    </p>
  )
}
