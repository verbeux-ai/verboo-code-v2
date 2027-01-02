/**
 * The page of the floating bar. It sends what the user writes to the main window
 * and shows the state that window answers with. Every text comes from there, in
 * the language of the application.
 */
(() => {
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args)
  const [bar, panel, answer, form, text, action, key] =
    ['bar', 'panel', 'answer', 'row', 'text', 'action', 'key'].map(id => document.getElementById(id))
  /** Movement in pixels that turns a press into a drag. */
  const dragDistance = 4
  let labels = {}
  let working = false
  /** The page showed a state of the main window, so its window can appear. */
  let drawn = false
  /** Closed by the user; what the conversation says now waits for the next opening. */
  let closed = false

  const send = message => invoke('computer_bar_send', { message }).catch(() => {
    console.error('Verboo Code: computer_bar_message_failed')
  })

  /** Give the control the one meaning that fits the moment. */
  function settle() {
    const next = working ? 'stop' : text.value.trim() === '' ? 'hide' : 'send'
    action.dataset.action = next
    key.textContent = next === 'send' ? '↵' : labels.hideKey ?? ''
    action.title = labels[next] ?? ''
    action.setAttribute('aria-label', labels[next] ?? '')
  }

  function present(view) {
    document.documentElement.dataset.theme = view.dark ? 'dark' : 'light'
    document.documentElement.lang = view.language
    labels = view.labels
    working = view.status !== 'idle'
    bar.dataset.status = view.status
    text.placeholder = labels.placeholder
    text.setAttribute('aria-label', labels.placeholder)
    answer.textContent = closed ? '' : view.text
    panel.hidden = answer.textContent === ''
    if (view.unsent !== undefined && text.value === '') text.value = view.unsent
    settle()
    if (drawn) return
    drawn = true
    void send({ type: 'drawn' })
  }

  /** Take the text off the window before it goes, or the next opening would begin with it. */
  function close() {
    if (closed) return
    closed = true
    answer.textContent = ''
    panel.hidden = true
    let left = false
    const leave = () => {
      if (left) return
      left = true
      void send({ type: 'hide' })
    }
    requestAnimationFrame(() => { requestAnimationFrame(leave) })
    // A covered window draws no frames.
    setTimeout(leave, 100)
  }

  function submit() {
    if (text.value.trim() === '') return
    void send({ type: 'submit', text: text.value })
    text.value = ''
    settle()
  }

  document.documentElement.toggleAttribute('data-square', navigator.userAgent.includes('Linux'))
  window.addEventListener('verboo-computer-bar', event => { present(event.detail) })
  window.addEventListener('verboo-computer-bar-open', () => { closed = false; text.focus(); text.select() })
  window.addEventListener('verboo-computer-bar-close', close)
  text.addEventListener('input', settle)
  form.addEventListener('submit', event => { event.preventDefault(); submit() })
  action.addEventListener('click', () => {
    if (action.dataset.action === 'send') submit()
    else if (action.dataset.action === 'hide') close()
    else void send({ type: 'stop' })
  })
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    if (working) void send({ type: 'stop' })
    else close()
  })

  // The whole bar moves the window, except where a drag selects text.
  let pressed
  window.addEventListener('mousedown', event => {
    const selects = answer.contains(event.target) || (event.target === text && text.value !== '')
    pressed = event.button === 0 && !selects ? { x: event.screenX, y: event.screenY } : undefined
  })
  window.addEventListener('mouseup', () => { pressed = undefined })
  window.addEventListener('mousemove', event => {
    if (pressed === undefined || (event.buttons & 1) === 0) return
    if (Math.hypot(event.screenX - pressed.x, event.screenY - pressed.y) < dragDistance) return
    pressed = undefined
    invoke('plugin:window|start_dragging').catch(() => { console.error('Verboo Code: computer_bar_move_failed') })
  })

  // The window is as tall as its content and grows towards the middle of the screen.
  new ResizeObserver(() => {
    invoke('computer_bar_resize', { height: bar.offsetHeight }).then(
      down => { bar.dataset.grows = down ? 'down' : 'up' },
      () => { console.error('Verboo Code: computer_bar_resize_failed') },
    )
  }).observe(bar)
  void send({ type: 'ready' })
  text.focus()
})()
