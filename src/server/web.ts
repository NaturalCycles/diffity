import { createHash } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'

export const SESSION_COOKIE = 'diffity_session'

/**
 * Repository content is rendered in the review UI, so nothing it contains may reach the network, and no
 * script runs but this origin's files and the page's own inline scripts, named by their hashes.
 */
export function uiContentSecurityPolicy(html = ''): string {
  return [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src 'self'${inlineScriptHashes(html)
      .map(hash => ` '${hash}'`)
      .join('')} 'wasm-unsafe-eval'`,
    "connect-src 'self'",
  ].join('; ')
}

/** The CSP source of each inline script in the page, as the browser hashes its text. */
function inlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>()
  for (const match of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    hashes.add(`sha256-${createHash('sha256').update(match[1]).digest('base64')}`)
  }
  return [...hashes]
}

/** The server's own pages: no script unless the page loads one of this origin's, forms only to this origin unless widened for one. */
export function pageContentSecurityPolicy(
  extraFormTargets: string[] = [],
  selfScripts = false,
): string {
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    `form-action 'self'${extraFormTargets.map(target => ` ${target}`).join('')}`,
    "img-src 'self'",
    "style-src 'unsafe-inline'",
    ...(selfScripts ? ["script-src 'self'", "connect-src 'self'"] : []),
  ].join('; ')
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index === -1) {
      continue
    }
    const name = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (!name) {
      continue
    }
    try {
      cookies[name] = decodeURIComponent(value)
    } catch {
      cookies[name] = value
    }
  }
  return cookies
}

export function sessionCookie(
  value: string,
  options: { secure: boolean; maxAgeSeconds: number },
): string {
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.maxAgeSeconds}`,
    ...(options.secure ? ['Secure'] : []),
  ].join('; ')
}

/**
 * A cross-site page cannot forge these, and the UI's own fetches and forms always satisfy them.
 * The host comparison covers reaching a localhost server through another loopback name.
 */
export function isSameOriginRequest(req: Request, publicUrl: URL): boolean {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin') {
    return false
  }
  const origin = req.headers.origin
  if (!origin) {
    return true
  }
  if (origin === publicUrl.origin) {
    return true
  }
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

export function requireSameOrigin(publicUrl: URL) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !isSameOriginRequest(req, publicUrl)) {
      res.status(403).json({ error: 'Cross-origin request rejected' })
      return
    }
    next()
  }
}

/** A session page on this server to return to after connecting GitHub, or null for anything else. */
export function sessionPageNext(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('/s/') && safeNext(value) === value
    ? value
    : null
}

/** Only a path on this server: an absolute or protocol-relative URL would be an open redirect. */
export function safeNext(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.startsWith('/\\')
  ) {
    return '/'
  }
  return value
}
