/** Pure admission and redirect rules. No sockets, timers or mutable state. */
export const CAPABILITY_PARAM = '__dsh_truck'
const SAFE_METHODS = new Set(['GET', 'HEAD'])
const STATIC_ASSET = /^\/assets\/[a-zA-Z0-9_./-]+\.(js|css|woff2?|png|gif|svg|webp|ico)$/

/** Static permission is deliberately not credential authorization. */
export function authorizeRequest({ target, method, headers, origin, secret }) {
  const denied = status => ({ status, authorized: false, staticAsset: false, boot: false })
  if (headers.host !== new URL(origin).host) return denied(403)
  if (!target?.startsWith('/') || target.startsWith('//') || target.includes('://')) return denied(400)
  let decoded
  try { decoded = decodeURIComponent(target.split('?')[0]) } catch { return denied(400) }
  if (decoded.split('/').includes('..')) return denied(400)

  const url = new URL(target, origin)
  const safe = SAFE_METHODS.has(method)
  const staticAsset = safe && STATIC_ASSET.test(url.pathname) && !url.pathname.includes('..')
  const boot = url.searchParams.get(CAPABILITY_PARAM) === secret
  const cookie = String(headers.cookie || '').split(';').some(value => value.trim() === `dsh_truck=${secret}`)
  const authorized = boot || cookie
  const status = !authorized && !staticAsset ? 401 : !safe && headers.origin !== origin ? 403 : 200
  return { status, authorized, staticAsset, boot }
}

/** Preserve relative navigation; anonymous asset access must never mint credentials. */
export function rewriteLocation(location, upstreamRequestUrl, secret, authorized) {
  const base = new URL(upstreamRequestUrl)
  const destination = new URL(location, base)
  if (destination.origin !== base.origin) return location
  if (authorized) destination.searchParams.set(CAPABILITY_PARAM, secret)
  return destination.pathname + destination.search + destination.hash
}
