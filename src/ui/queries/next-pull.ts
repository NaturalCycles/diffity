import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { fetchNextPull } from '../lib/api.js'

/**
 * Asked again after each post, as `postedAt` changes with it. It also changes from the page's clock to the server's
 * right after a post, and the first answer stays meanwhile.
 */
export function nextPullOptions(postedAt: string) {
  return queryOptions({
    queryKey: ['next-pull', postedAt],
    queryFn: fetchNextPull,
    retry: false,
    placeholderData: keepPreviousData,
  })
}
