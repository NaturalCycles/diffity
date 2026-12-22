import { lookup as lookupCallback } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { LookupFunction } from 'node:net'

/**
 * Addresses a call to a user's URL must not reach: this machine, private networks, link-local
 * (cloud metadata), carrier-grade NAT and reserved ranges. An IPv4-mapped IPv6 address matches the
 * IPv4 rules.
 */
const NOT_PUBLIC = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  NOT_PUBLIC.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  NOT_PUBLIC.addSubnet(network, prefix, 'ipv6')
}

/**
 * `fetch` for a URL a user gave: the connection goes only to a public address, because the addresses are
 * checked in the lookup the connection itself uses, and a redirect is returned, not followed. The response
 * carries the status only.
 */
export async function fetchPublic(
  input: string | URL | Request,
  init: RequestInit = {},
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request(
      input instanceof Request ? input.url : input,
      {
        method: init.method ?? 'GET',
        headers: init.headers as Record<string, string> | undefined,
        signal: init.signal ?? undefined,
        lookup: publicLookup(),
      },
      res => {
        res.resume()
        res.on('error', reject)
        res.on('end', () => {
          const status = res.statusCode ?? 502
          resolve(new Response(null, { status: status >= 200 && status <= 599 ? status : 502 }))
        })
      },
    )
    req.on('error', reject)
    req.end(typeof init.body === 'string' ? init.body : undefined)
  })
}

/** A DNS lookup for a connection that fails when any address the host resolves to is not public. */
export function publicLookup(resolve: LookupFunction = lookupCallback): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, options, (err, address, family) => {
      if (err) {
        callback(err, address, family)
        return
      }
      const addresses =
        typeof address === 'string' ? [address] : address.map(entry => entry.address)
      const blocked = addresses.find(found => !isPublicAddress(found))
      if (blocked !== undefined) {
        callback(
          new Error(`${hostname} resolves to ${blocked}, which is not a public address`),
          address,
          family,
        )
        return
      }
      callback(null, address, family)
    })
  }
}

/** As `outboundUrlProblem`, and every address the host resolves to must be public. */
export async function resolvedUrlProblem(raw: string): Promise<string | null> {
  const problem = outboundUrlProblem(raw)
  if (problem) {
    return problem
  }
  const host = hostOf(new URL(raw))
  if (isIP(host)) {
    return null
  }
  let addresses: { address: string }[]
  try {
    addresses = await lookup(host, { all: true, verbatim: true })
  } catch (err) {
    return `could not be resolved: ${err instanceof Error ? err.message : String(err)}`
  }
  const blocked = addresses.find(entry => !isPublicAddress(entry.address))
  return blocked ? `resolves to ${blocked.address}, which is not a public address` : null
}

/**
 * Why the URL may not be called, judged from the text alone, or null when it may: it must be https and must
 * not name this machine or a non-public address. A host name is resolved only when it is called.
 */
export function outboundUrlProblem(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'is not a URL'
  }
  if (url.protocol !== 'https:') {
    return 'must start with https://'
  }
  const host = hostOf(url)
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return 'must not point at this server'
  }
  if (isIP(host) && !isPublicAddress(host)) {
    return 'must not point at a private or local network address'
  }
  return null
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) {
    return false
  }
  return !NOT_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

/** The host without the brackets an IPv6 literal has in a URL, and without a trailing dot. */
function hostOf(url: URL): string {
  return url.hostname
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.$/, '')
    .toLowerCase()
}
