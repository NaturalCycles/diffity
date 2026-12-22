import { renderToReadableStream } from 'react-dom/server'
import type { EntryContext } from 'react-router'
import { ServerRouter } from 'react-router'

/**
 * Runs only inside `react-router build`, which renders `index.html` once. The server never loads it.
 * With this file present the build needs no server adapter package among the production dependencies.
 */
export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
): Promise<Response> {
  const stream = await renderToReadableStream(
    <ServerRouter context={routerContext} url={request.url} />,
  )
  // The page is written to a file, so it must hold everything, including what React would stream later.
  await stream.allReady
  responseHeaders.set('Content-Type', 'text/html')
  return new Response(stream, { status: responseStatusCode, headers: responseHeaders })
}
