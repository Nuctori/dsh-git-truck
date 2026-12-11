/**
 * Runs inside the isolated Git Truck page. Keep this function self-contained:
 * its source is serialized, so it must not capture imports or module variables.
 */
function installCapability(key) {
  const tag = value => {
    const url = new URL(value, location.href)
    if (url.origin === location.origin) url.searchParams.set('__dsh_truck', key)
    return url.href
  }

  const originalFetch = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input.url
    const tagged = input instanceof Request ? new Request(tag(url), input) : tag(url)
    return originalFetch(tagged, init)
  }

  for (const name of ['pushState', 'replaceState']) {
    const original = history[name].bind(history)
    history[name] = (state, title, url) => original(state, title, url == null ? url : tag(url))
  }

  document.addEventListener('click', event => {
    const anchor = event.target.closest?.('a[href]')
    if (anchor && new URL(anchor.href, location.href).origin === location.origin) {
      anchor.href = tag(anchor.href)
    }
  }, true)

  document.addEventListener('submit', event => {
    const form = event.target
    if (!(form instanceof HTMLFormElement)) return
    if (new URL(form.action || location.href).origin !== location.origin) return
    form.action = tag(form.action || location.href)
    let input = form.querySelector('input[name="__dsh_truck"]')
    if (!input) {
      input = document.createElement('input')
      input.type = 'hidden'
      input.name = '__dsh_truck'
      form.append(input)
    }
    input.value = key
  }, true)
}

export function capabilityRuntime(secret) {
  // Escape '<' even though production secrets are hex, preserving safe script embedding.
  const argument = JSON.stringify(secret).replaceAll('<', '\\u003c')
  return `(${installCapability.toString()})(${argument});`
}
