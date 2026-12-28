import { EXAMPLE_POST_NOTE, openSetUp } from '../../lib/example.js'

/** What stands with the disabled buttons that would post the example, and where to go for a real review. */
export function ExamplePostNote(props: { className?: string }) {
  return (
    <p className={props.className} data-testid="example-post-note">
      {EXAMPLE_POST_NOTE}{' '}
      <button
        type="button"
        className="text-accent hover:text-accent-hover whitespace-nowrap cursor-pointer"
        onClick={openSetUp}
      >
        Set up diffity →
      </button>
    </p>
  )
}
