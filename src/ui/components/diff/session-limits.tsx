import type { ReactNode } from 'react'
import { ExampleContext } from '../../lib/example.js'
import { ReadOnlyContext } from '../../lib/read-only.js'

/** Tells every control below what this session does not allow. */
export function SessionLimits(props: { readOnly: boolean; example: boolean; children: ReactNode }) {
  return (
    <ReadOnlyContext.Provider value={props.readOnly}>
      <ExampleContext.Provider value={props.example}>{props.children}</ExampleContext.Provider>
    </ReadOnlyContext.Provider>
  )
}
