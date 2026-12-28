import { useExample } from '../../lib/example.js'
import { Badge } from './badge.js'

/** The small note beside the example's title; nothing on a real review. */
export function ExampleBadge() {
  if (!useExample()) {
    return null
  }
  return (
    <Badge className="border border-border bg-bg text-text-secondary font-medium">Example</Badge>
  )
}
