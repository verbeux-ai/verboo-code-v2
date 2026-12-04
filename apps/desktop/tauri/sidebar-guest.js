// Runs in the guest WebView's isolated JavaScript world.
(() => {
  if (window.verbooSidebarGuest) return
  const documentId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
  let revision = 0
  let serial = 0
  let lastInteraction = -Infinity
  let lastMutation = -Infinity
  let observation
  let pointer
  let picker
  let edited = false
  const failures = []
  const safeSource = value => {
    try {
      const url = new URL(value, location.href)
      return /^https?:$/u.test(url.protocol) ? url.origin + url.pathname : ''
    } catch {
      return ''
    }
  }
  const recordFailure = (message, source, line) => {
    if (typeof message !== 'string' || !message.trim()) return
    const safeMessage = message.replace(/https?:\/\/[^\s"'<>]+/gu, safeSource).replace(/\s+/gu, ' ').trim().slice(0, 300)
    if (!safeMessage) return
    const failure = { message: safeMessage, source: safeSource(source).slice(0, 256), line: Number.isSafeInteger(line) ? line : 0 }
    if (failures.some(item => item.message === failure.message && item.source === failure.source && item.line === failure.line)) return
    if (failures.length === 20) failures.shift()
    failures.push(failure)
  }
  window.addEventListener('error', event => {
    if (event instanceof ErrorEvent) recordFailure(event.message, event.filename || location.href, event.lineno)
  }, { capture: true, passive: true })
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason
    const message = typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : ''
    recordFailure(message || 'Unhandled promise rejection', location.href, 0)
  }, { passive: true })
  const failedResources = () => {
    const resources = new Map()
    for (const entry of performance.getEntriesByType?.('resource') ?? []) {
      if (!(entry.responseStatus >= 400)) continue
      const url = safeSource(entry.name).slice(0, 256)
      if (!url) continue
      resources.set(url, { url, status: entry.responseStatus })
      if (resources.size >= 20) break
    }
    return Array.from(resources.values())
  }
  const controls = 'a[href],button,input,select,textarea,[role="button"],[role="link"]'
  const bounded = (value, size) => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, size)
  const intersects = element => {
    if (!element?.isConnected || !element.getClientRects().length || element.closest('[inert],[aria-hidden="true"]')) return false
    const style = getComputedStyle(element)
    return style.visibility === 'visible' && style.opacity !== '0'
  }
  const sensitive = element => {
    if (!(element instanceof HTMLInputElement)) return false
    return /^(?:password|hidden|file)$/u.test(element.type)
      || /password|one-time-code|\bcc-|webauthn|otp|verification|(?:api|access)[-_ ]?key|token|secret/iu.test(
        [element.autocomplete, element.name, element.id, element.getAttribute('aria-label')].join(' '))
  }
  const nameOf = element => bounded(element.getAttribute('aria-label')
    || Array.from(element.labels ?? [], label => label.textContent).join(' ')
    || element.textContent
    || (element instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(element.type) ? element.value : '')
    || element.getAttribute('title') || element.getAttribute('placeholder'), 160)
  const editable = element => element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement
    && ['text', 'email', 'url', 'search', 'tel', 'number'].includes(element.type))
  const needsEvidence = element => {
    if ((element instanceof HTMLButtonElement || element instanceof HTMLInputElement) && element.form
      && ['submit', 'image'].includes(element.type)) return true
    return element.matches('button,input[type="button"],[role="button"]')
      && /^(?:submit|save|send|confirm|publish|complete|place order|enviar|salvar|confirmar|guardar|publicar|concluir|realizar pedido)(?:[\s.!?]|$)/iu.test(nameOf(element))
  }
  const describe = element => ({
    name: nameOf(element),
    role: element.getAttribute('role') || (element instanceof HTMLAnchorElement ? 'link' : element.tagName.toLowerCase()),
    disabled: element.matches(':disabled,[aria-disabled="true"]') || element.readOnly === true,
    ...(needsEvidence(element) ? { needsEvidence: true } : {}),
    ...(editable(element) || element instanceof HTMLSelectElement ? { value: String(element.value).slice(0, 512) } : {}),
    ...(element instanceof HTMLSelectElement ? {
      options: Array.from(element.options).slice(0, 32).map(option => ({
        value: option.value.slice(0, 256), label: bounded(option.label, 100),
        disabled: option.disabled || option.parentElement?.disabled === true,
      })),
    } : {}),
  })

  for (const type of ['pointerdown', 'click', 'keydown', 'beforeinput', 'input', 'change', 'paste', 'compositionstart', 'submit']) {
    window.addEventListener(type, event => {
      if (!event.isTrusted) return
      // Native form actions can synchronously cause a trusted submit; it is
      // observed on the next step and never permits an earlier ref to be reused.
      if (['beforeinput', 'input', 'change', 'paste', 'compositionstart', 'submit'].includes(type)) edited = true
      revision++
      lastInteraction = performance.now()
    }, { capture: true, passive: true })
  }
  new MutationObserver(entries => {
    if (entries.some(entry => entry.target !== pointer && !pointer?.contains(entry.target))) lastMutation = performance.now()
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })

  function observe(controlEpoch) {
    if (!document.body || document.readyState === 'loading') return { status: 'settling' }
    if (lastInteraction !== -Infinity && performance.now() - Math.max(lastInteraction, lastMutation) < 500) {
      return { status: 'settling' }
    }
    const refs = new Map()
    const encoder = new TextEncoder()
    let remaining = 22_000
    let controlsTruncated = false
    for (const element of document.querySelectorAll(controls)) {
      if (sensitive(element) || !intersects(element)) continue
      const facts = describe(element)
      remaining -= encoder.encode(JSON.stringify(facts)).length + 50
      if (refs.size >= 40 || remaining < 0) {
        controlsTruncated = true
        break
      }
      refs.set(`control-${refs.size + 1}`, { element, facts })
    }
    const ref = `${documentId}:${++serial}`
    observation = { ref, revision, url: location.href, refs, controlEpoch }
    const credentialField = hasProtectedField()
    return {
      status: 'observed', observationRef: ref, url: location.origin + location.pathname,
      title: bounded(document.title, 200), text: bounded(document.body.innerText, 6000),
      needsHumanInput: credentialField, controlsTruncated,
      controls: Array.from(refs, ([targetRef, { facts }]) => ({ targetRef, ...facts })),
    }
  }

  function hasProtectedField() {
    return Array.from(document.querySelectorAll('input')).some(element => sensitive(element)
      && element.type !== 'hidden' && element.type !== 'file' && intersects(element))
  }

  function inspectScreenshot(command, controlEpoch) {
    if (picker) return { status: 'paused' }
    if (!observation || observation.ref !== command.observationRef || observation.url !== location.href
      || observation.revision !== revision || observation.controlEpoch !== controlEpoch) return { status: 'stale' }
    if (hasProtectedField()) return { status: 'needs-human-input' }
    return {
      status: 'ready', url: location.origin + location.pathname, title: bounded(document.title, 200),
      viewportWidth: innerWidth, viewportHeight: innerHeight, scrollX, scrollY, lastMutation: Number.isFinite(lastMutation) ? lastMutation : 0,
    }
  }

  function indicate(element, clicked = false) {
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    pointer?.remove()
    pointer = document.createElement('div')
    const rect = element.getBoundingClientRect()
    const x = Math.max(0, Math.min(innerWidth - 20, Math.round(rect.left + rect.width / 2)))
    const y = Math.max(0, Math.min(innerHeight - 20, Math.round(rect.top + rect.height / 2)))
    pointer.setAttribute('aria-hidden', 'true')
    pointer.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;'
      + 'z-index:2147483647!important;width:20px!important;height:20px!important;'
      + 'pointer-events:none!important;opacity:1!important;visibility:visible!important;transform:none!important;'
    pointer.style.setProperty('left', x + 'px', 'important')
    pointer.style.setProperty('top', y + 'px', 'important')
    const shadow = pointer.attachShadow({ mode: 'closed' })
    const svgNamespace = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(svgNamespace, 'svg')
    svg.setAttribute('width', '20')
    svg.setAttribute('height', '20')
    svg.setAttribute('viewBox', '0 0 20 20')
    svg.style.cssText = 'display:block;width:20px;height:20px;overflow:visible;'
      + 'filter:drop-shadow(0 0 2px rgba(168,85,247,.95)) drop-shadow(0 0 5px rgba(139,92,246,.9)) '
      + 'drop-shadow(0 0 9px rgba(126,34,206,.64));transform-origin:2px 2px'
    if (clicked) svg.style.transform = 'scale(.88)'
    // Keep the silhouette and colors in sync with the Verboo Chrome extension.
    const outline = document.createElementNS(svgNamespace, 'path')
    outline.setAttribute('d', 'M1 1 19 9.5 10.5 11.5 6 19z')
    outline.setAttribute('fill', '#17151c')
    outline.setAttribute('stroke', '#f5f3fa')
    outline.setAttribute('stroke-linejoin', 'round')
    outline.setAttribute('stroke-width', '1.5')
    const glow = outline.cloneNode()
    glow.setAttribute('stroke', '#a855f7')
    glow.setAttribute('stroke-width', '3.5')
    glow.setAttribute('opacity', '.8')
    glow.style.filter = 'blur(2.2px)'
    svg.append(glow, outline)
    shadow.append(svg)
    document.body.append(pointer)
    const visiblePointer = pointer
    setTimeout(() => visiblePointer.remove(), 750)
  }

  const editableSelection = 'input,textarea,[contenteditable]:not([contenteditable="false"])'
  let pointerSelection
  let keyboardSelection
  let pendingSelection
  const selectionBoundary = () => {
    const selection = window.getSelection()
    return selection?.rangeCount === 1 && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null
  }

  function rememberSelection(before) {
    const range = selectionBoundary()
    if (picker || range === null || (before !== null
      && range.startContainer === before.startContainer && range.startOffset === before.startOffset
      && range.endContainer === before.endContainer && range.endOffset === before.endOffset)) return
    const at = Date.now()
    const result = captureSelection(range, at)
    if (result.status !== 'empty') pendingSelection = { url: location.href, at, result }
  }

  function captureSelection(range, at) {
    for (const input of document.querySelectorAll('input')) {
      if (sensitive(input) && range.intersectsNode(input)) return { status: 'sensitive' }
    }
    if (Array.from(document.querySelectorAll(editableSelection)).some(field => range.intersectsNode(field))) return { status: 'empty' }
    const text = range.toString().trim()
    if (!text) return { status: 'empty' }
    const encoder = new TextEncoder()
    if (text.length > 12_000 || encoder.encode(text).length > 12_000) return { status: 'too-large' }
    const result = {
      status: 'selected', text, title: bounded(document.title, 200),
      url: location.origin + location.pathname, capturedAt: new Date(at).toISOString(),
    }
    return encoder.encode(JSON.stringify(result)).length <= 40 * 1024 ? result : { status: 'too-large' }
  }

  const selectionInput = event => event.composedPath().some(node => node instanceof Element && node.matches(editableSelection))
  const selectionKey = event => event.shiftKey && /^(?:Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/u.test(event.key)
    || (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a'
  window.addEventListener('pointerdown', event => {
    if (!event.isTrusted || !event.isPrimary) return
    pointerSelection = !picker && event.button === 0 && !selectionInput(event)
      ? { id: event.pointerId, before: selectionBoundary() } : undefined
  }, { capture: true, passive: true })
  window.addEventListener('pointerup', event => {
    if (!event.isTrusted || pointerSelection?.id !== event.pointerId) return
    const { before } = pointerSelection
    pointerSelection = undefined
    if (!selectionInput(event)) rememberSelection(before)
  }, { capture: true, passive: true })
  window.addEventListener('pointercancel', event => {
    if (event.isTrusted && pointerSelection?.id === event.pointerId) pointerSelection = undefined
  }, { capture: true, passive: true })
  window.addEventListener('keydown', event => {
    if (!event.isTrusted || event.repeat || event.isComposing || !selectionKey(event)) return
    keyboardSelection = !picker && !selectionInput(event) ? { key: event.key, before: selectionBoundary() } : undefined
  }, { capture: true, passive: true })
  window.addEventListener('keyup', event => {
    if (!event.isTrusted || keyboardSelection?.key !== event.key) return
    const { before } = keyboardSelection
    keyboardSelection = undefined
    if (!selectionInput(event)) rememberSelection(before)
  }, { capture: true, passive: true })
  window.addEventListener('blur', event => {
    if (event.target !== window) return
    pointerSelection = undefined
    keyboardSelection = undefined
  }, { capture: true, passive: true })

  function takeSelection(expectedUrl, after) {
    const selected = pendingSelection
    pendingSelection = undefined
    if (location.href !== expectedUrl || (selected && selected.url !== expectedUrl)) return { status: 'changed' }
    return selected && selected.at >= after && !picker ? selected.result : { status: 'empty' }
  }

  const styleProperties = ['padding', 'width', 'height', 'font-size', 'color', 'background-color']
  const styleValues = (element, properties = styleProperties) => {
    const computed = getComputedStyle(element)
    return Object.fromEntries(properties.map(property => [property, computed.getPropertyValue(property)]))
  }

  function exactSelector(element) {
    let path = ''
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const id = node.id
      if (/^[a-zA-Z_][a-zA-Z0-9_-]{0,80}$/u.test(id)) {
        const selector = '#' + id + (path ? ' > ' + path : '')
        if (document.querySelectorAll('#' + id).length === 1) return selector.length <= 512 ? selector : undefined
      }
      const name = node.localName
      if (!/^[a-zA-Z][a-zA-Z0-9-]*$/u.test(name)) return undefined
      let index = 1
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === name) index++
      }
      path = name + ':nth-of-type(' + index + ')' + (path ? ' > ' + path : '')
      if (path.length > 505) return undefined
    }
    const selector = 'body > ' + path
    return document.querySelector(selector) === element ? selector : undefined
  }

  function checkStyles(command) {
    if (picker) return { status: 'paused' }
    if (location.origin + location.pathname !== command.url) return { status: 'different-page' }
    if (!document.body || document.readyState !== 'complete') return { status: 'settling' }
    let matches
    try { matches = document.querySelectorAll(command.selector) } catch { return { status: 'invalid-selector' } }
    if (matches.length !== 1 || !intersects(matches[0]) || sensitive(matches[0])) return { status: 'target-unavailable' }
    const properties = styleProperties.filter(property => Object.hasOwn(command.styles, property))
    const actual = styleValues(matches[0], properties)
    const normalize = value => {
      if (value.startsWith('#')) {
        const channels = value.slice(1).match(/.{2}/gu).map(channel => parseInt(channel, 16))
        return 'rgb(' + channels.join(', ') + ')'
      }
      if (/^[\d.]+px$/u.test(value)) return Number(value.slice(0, -2)) + 'px'
      return value
    }
    return {
      status: properties.length && properties.every(property => normalize(actual[property]) === normalize(command.styles[property]))
        ? 'verified' : 'style-mismatch',
      actual, url: command.url,
    }
  }

  function endPicker() {
    if (!picker) return
    clearTimeout(picker.timeout)
    picker.cover.remove()
    picker.outline.remove()
    picker = undefined
  }

  function drawPick(rect) {
    if (!rect) { picker.outline.style.opacity = '0'; return }
    Object.assign(picker.outline.style, {
      left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px',
      opacity: '1',
    })
  }

  function pickable(element) {
    return element instanceof Element && element !== picker.cover && element !== picker.outline
      && element !== document.body && element !== document.documentElement
      && !element.closest('iframe,input[type="password"],[contenteditable]:not([contenteditable="false"])')
      && !sensitive(element) && intersects(element)
  }

  function pickTarget(event) {
    const element = event.type === 'keydown' || (event.type === 'click' && event.detail === 0) ? event.target
      : document.elementsFromPoint(event.clientX, event.clientY).find(candidate => candidate !== picker.cover && candidate !== picker.outline)
    return pickable(element) ? element : undefined
  }

  function selectTarget(element) {
    const description = bounded(element.innerText || nameOf(element) || element.getAttribute('alt'), 1600)
    const identifier = bounded(element.id, 100)
    const label = identifier ? element.localName + '#' + identifier : element.localName
    const rect = element.getBoundingClientRect()
    picker.element = element
    const selector = element instanceof HTMLElement && !element.closest('input,textarea,select,[contenteditable]')
      ? exactSelector(element) : undefined
    picker.result = {
      status: 'selected', text: description, target: label, title: bounded(document.title, 200),
      url: location.origin + location.pathname, capturedAt: new Date().toISOString(),
      x: Math.max(0, Math.min(100, (rect.left + rect.width / 2) / Math.max(1, innerWidth) * 100)),
      ...(selector ? { selector } : {}),
    }
    drawPick(rect)
    picker.outline.style.backgroundColor = 'rgba(168,85,247,.2)'
  }

  function dragRect(start, event) {
    const right = Math.max(start.x, event.clientX)
    const bottom = Math.max(start.y, event.clientY)
    const left = Math.min(start.x, event.clientX)
    const top = Math.min(start.y, event.clientY)
    return { left, top, right, bottom, width: right - left, height: bottom - top }
  }

  function areaBounds(rect) {
    const width = innerWidth
    const height = innerHeight
    const left = Math.max(0, rect.left)
    const top = Math.max(0, rect.top)
    const right = Math.min(width, rect.right)
    const bottom = Math.min(height, rect.bottom)
    if (right - left < 1 || bottom - top < 1) return { status: 'changed' }
    for (const field of document.querySelectorAll('input')) {
      if (!sensitive(field) || !intersects(field)) continue
      const bounds = field.getBoundingClientRect()
      if (bounds.left < right && bounds.right > left && bounds.top < bottom && bounds.bottom > top) {
        return { status: 'sensitive' }
      }
    }
    return { status: 'ready', bounds: [left / width, top / height, right / width, bottom / height] }
  }

  function selectArea(rect, element) {
    const area = areaBounds(rect)
    if (area.status !== 'ready') { picker.result = area; return }
    picker.element = element
    picker.area = rect
    picker.viewport = [innerWidth, innerHeight, scrollX, scrollY]
    picker.result = { status: 'selected', url: location.origin + location.pathname }
    drawPick(rect)
  }

  function selectChangeRegion(rect) {
    const area = areaBounds(rect)
    if (area.status !== 'ready') { picker.result = area; return }
    const captions = new Set()
    const candidates = document.querySelectorAll(
      'h1,h2,h3,h4,h5,h6,p,label,li,img[alt],canvas,button,a,[aria-label],span,div')
    for (const element of Array.from(candidates).slice(0, 3000)) {
      const bounds = element.getBoundingClientRect()
      if (bounds.left >= rect.right || bounds.right <= rect.left || bounds.top >= rect.bottom || bounds.bottom <= rect.top
        || !pickable(element) || (element.matches('div,span') && element.children.length > 0)) continue
      const caption = bounded(element.innerText || element.getAttribute('alt') || nameOf(element), 120)
      if (caption) captions.add(caption)
      if (captions.size >= 12) break
    }
    const [left, , right] = area.bounds
    picker.result = {
      status: 'selected', text: bounded(Array.from(captions).join(' · '), 1200), target: 'region',
      title: bounded(document.title, 200), url: location.origin + location.pathname,
      capturedAt: new Date().toISOString(), x: (left + right) * 50, region: area.bounds,
    }
    drawPick(rect)
  }

  function prepareArea(phase) {
    if (!picker.area || (phase === 'validateCapture' && !picker.capturing)) return { status: 'changed' }
    const viewport = [innerWidth, innerHeight, scrollX, scrollY]
    if (picker.scrolled || viewport.some((size, index) => size !== picker.viewport[index])) return { status: 'changed' }
    if (picker.element) {
      const rect = picker.element.getBoundingClientRect()
      if (['left', 'top', 'right', 'bottom'].some(edge => rect[edge] !== picker.area[edge])) return { status: 'changed' }
    }
    const area = areaBounds(picker.area)
    if (area.status !== 'ready') return area
    // Keep swallowing pointer events while the outline is excluded from the image.
    picker.outline.style.visibility = 'hidden'
    picker.capturing = true
    return area
  }

  window.addEventListener('scroll', () => { if (picker?.area) picker.scrolled = true }, { capture: true, passive: true })

  for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'keydown']) {
    window.addEventListener(type, event => {
      if (!picker || !event.isTrusted) return
      if (event.type === 'keydown' && event.key !== 'Escape' && event.key !== 'Enter') return
      event.stopImmediatePropagation()
      if (event.type !== 'pointermove') event.preventDefault()
      if (event.type === 'keydown' && event.key === 'Escape') { endPicker(); return }
      if (picker.result) return
      const element = pickTarget(event)
      if (event.type === 'pointerdown' && event.button === 0 && event.isPrimary) {
        picker.start = { x: event.clientX, y: event.clientY, pointer: event.pointerId }
        picker.cover.setPointerCapture(event.pointerId)
      }
      const start = picker.start?.pointer === event.pointerId ? picker.start : undefined
      const drag = start && dragRect(start, event)
      const region = drag && Math.max(drag.width, drag.height) >= 5
      if (event.type === 'pointermove') drawPick(region ? drag : element?.getBoundingClientRect())
      if (event.type === 'pointercancel' && start) { picker.start = undefined; drawPick(); return }
      if (event.type === 'pointerup' && start) {
        picker.start = undefined
        if (region) {
          if (picker.mode === 'area') selectArea(drag)
          else selectChangeRegion(drag)
          return
        }
      }
      if (element && (event.type === 'keydown' || (event.type === 'pointerup' && start)
        || (event.type === 'click' && event.detail === 0))) {
        if (picker.mode === 'area') selectArea(element.getBoundingClientRect(), element)
        else selectTarget(element)
      }
    }, { capture: true })
  }
  window.addEventListener('pagehide', endPicker)

  function managePicker(command) {
    if (command.phase === 'cancel') {
      if (picker?.id === command.id) endPicker()
      return { status: 'cancelled' }
    }
    if (location.href !== command.expectedUrl) { endPicker(); return { status: 'changed' } }
    if (command.phase === 'start') {
      if (!document.body) return { status: 'unavailable' }
      endPicker()
      const cover = document.createElement('div')
      const outline = document.createElement('div')
      cover.setAttribute('aria-hidden', 'true')
      outline.setAttribute('aria-hidden', 'true')
      Object.assign(cover.style, { position: 'fixed', inset: '0', zIndex: '2147483646', cursor: 'crosshair', touchAction: 'none' })
      Object.assign(outline.style, { position: 'fixed', zIndex: '2147483647', pointerEvents: 'none', boxSizing: 'border-box',
        border: '2px solid #a855f7', backgroundColor: 'rgba(168,85,247,.13)', borderRadius: '4px', opacity: '0' })
      if (window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
        outline.style.transition = 'opacity 120ms ease-out, background-color 120ms ease-out'
      }
      document.body.append(cover, outline)
      picker = { id: command.id, cover, outline, mode: command.mode }
      revision++
    }
    if (picker?.id !== command.id) return { status: 'cancelled' }
    if (picker.element && !pickable(picker.element)) { endPicker(); return { status: 'changed' } }
    clearTimeout(picker.timeout)
    picker.timeout = setTimeout(endPicker, 15_000)
    if (command.phase === 'capture' || command.phase === 'validateCapture') return prepareArea(command.phase)
    return picker.result ?? { status: 'picking' }
  }

  function verify(expectedText, origin) {
    if (location.origin !== origin) return { status: 'different-origin' }
    if (!document.body || document.readyState === 'loading') return { status: 'settling' }
    const text = bounded(expectedText, 512).toLowerCase()
    const lines = (document.body.innerText ?? '').slice(0, 80_000).split('\n')
    for (const line of lines) {
      const sentence = bounded(line, 2_048)
      const position = sentence.toLowerCase().indexOf(text)
      if (position === -1) continue
      return {
        status: 'verified',
        receipt: {
          text: sentence.slice(Math.max(0, position - 80), position + text.length + 100),
          url: location.origin + location.pathname,
          observedAt: new Date().toISOString(),
        },
      }
    }
    return { status: 'evidence-missing' }
  }

  function act(command, controlEpoch) {
    if (picker) return { status: 'interrupted', dispatched: false }
    const previous = observation
    if (previous?.ref !== command.observationRef || previous.url !== location.href) {
      return { status: 'stale', dispatched: false }
    }
    if (previous.revision !== revision || previous.controlEpoch !== controlEpoch) return { status: 'interrupted', dispatched: false }
    // Consume the observation before touching the DOM. A transport failure
    // after this point must be treated as an unknown outcome.
    observation = undefined
    const action = command.action
    const target = previous.refs.get(action.targetRef)
    if (!target || !intersects(target.element) || sensitive(target.element)) return { status: 'stale', dispatched: false }
    const { element } = target
    const current = describe(element)
    if (current.disabled || JSON.stringify(current) !== JSON.stringify(target.facts)) return { status: 'stale', dispatched: false }
    if (action.type === 'type' || action.type === 'select') {
      if (action.type === 'type' && !editable(element) || action.type === 'select' && !(element instanceof HTMLSelectElement)) {
        return { status: 'unsupported', dispatched: false }
      }
      const value = action.type === 'type' ? action.text : action.value
      if (action.type === 'select' && !Array.from(element.options).some(option => option.value === value && !option.disabled
        && option.parentElement?.disabled !== true)) return { status: 'unsupported', dispatched: false }
      if (element.value === value) return { status: 'already-satisfied', dispatched: false }
      indicate(element)
      const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype
        : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, value)
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      element.dispatchEvent(new Event('change', { bubbles: true }))
      return { status: 'applied', dispatched: true }
    }
    if (action.type === 'click') {
      // Label/role references never authorize arbitrary scripts or protocols.
      if (element instanceof HTMLAnchorElement && !['http:', 'https:'].includes(element.protocol)) {
        return { status: 'unsupported', dispatched: false }
      }
      if (current.needsEvidence && !command.expectedText) return { status: 'evidence-required', dispatched: false }
      if (command.expectedText && verify(command.expectedText, location.origin).status === 'verified') {
        return { status: 'evidence-already-visible', dispatched: false }
      }
      indicate(element, true)
      element.click()
      return { status: 'applied', dispatched: true }
    }
    return { status: 'unsupported', dispatched: false }
  }

  Object.defineProperty(window, 'verbooSidebarGuest', {
    value: (command, controlEpoch) => {
      switch (command.type) {
        case 'screenshot': return inspectScreenshot(command, controlEpoch)
        case 'observe': return observe(controlEpoch)
        case 'diagnostics':
          return location.href === command.expectedUrl
            ? { status: 'diagnostics', errors: failures.slice(), resources: failedResources() }
            : { status: 'stale' }
        case 'inspectPreview': {
          if (location.href !== command.expectedUrl) return { status: 'different-page' }
          if (!document.body || document.readyState !== 'complete') return { status: 'settling' }
          const recentInteraction = performance.now() - lastInteraction < 700
          const editedField = Array.from(document.querySelectorAll('input:not([type="hidden"]),textarea')).some(field =>
            (editable(field) || field.type === 'password') && field.value !== field.defaultValue)
          const canReload = !edited && !editedField && !picker && !recentInteraction
            && !document.activeElement?.matches('input,textarea,select,[contenteditable]')
          const matchesText = command.expectedText == null
            || verify(command.expectedText, location.origin).status === 'verified'
          return { status: 'loaded', documentId, canReload, matchesText }
        }
        case 'selection': return takeSelection(command.expectedUrl, command.after)
        case 'picker': return managePicker(command)
        case 'checkStyles': return checkStyles(command)
        case 'verify': return verify(command.expectedText, command.origin)
        case 'act': return act(command, controlEpoch)
        default: return { status: 'unsupported', dispatched: false }
      }
    },
  })
})()
