/**
 * The page of the floating bar. It sends what the user writes or decides to the
 * main window and shows the state that window answers with. Every text comes
 * from there, in the language of the application.
 */
(() => {
  const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args)
  const element = id => document.getElementById(id)
  const [bar, panel, answer, ask, question, form, text] =
    ['bar', 'panel', 'answer', 'ask', 'question', 'row', 'text'].map(element)
  let asked

  const send = message => invoke('computer_bar_send', { message }).catch(() => {
    console.error('Verboo Code: computer_bar_message_failed')
  })

  function present(view) {
    document.documentElement.dataset.theme = view.dark ? 'dark' : 'light'
    document.documentElement.lang = view.language
    const { labels } = view
    text.placeholder = labels.placeholder
    text.setAttribute('aria-label', labels.placeholder)
    for (const id of ['send', 'stop', 'show', 'hide']) {
      element(id).title = labels[id]
      element(id).setAttribute('aria-label', labels[id])
    }
    element('allow').textContent = labels.allow
    element('reject').textContent = labels.reject
    bar.dataset.status = view.status
    element('stop').hidden = view.status === 'idle'
    const changed = answer.textContent !== view.text
    answer.textContent = view.text
    if (changed) answer.scrollTop = answer.scrollHeight
    if (view.unsent !== undefined && text.value === '') {
      text.value = view.unsent
      element('send').disabled = false
    }
    asked = view.question?.key
    question.textContent = view.question?.title ?? ''
    ask.hidden = asked === undefined
    panel.hidden = asked === undefined && view.text === ''
  }

  function decide(type) {
    if (asked === undefined) return
    const key = asked
    asked = undefined
    ask.hidden = true
    void send({ type, key })
  }

  window.addEventListener('verboo-computer-bar', event => { present(event.detail) })
  window.addEventListener('verboo-computer-bar-open', () => { text.focus(); text.select() })
  text.addEventListener('input', () => { element('send').disabled = text.value.trim() === '' })
  form.addEventListener('submit', event => {
    event.preventDefault()
    // Enter answers a pending question only when nothing was written.
    if (text.value.trim() === '') { decide('allow'); return }
    void send({ type: 'submit', text: text.value })
    text.value = ''
    element('send').disabled = true
  })
  element('allow').addEventListener('click', () => { decide('allow') })
  element('reject').addEventListener('click', () => { decide('reject') })
  element('stop').addEventListener('click', () => { void send({ type: 'stop' }) })
  element('show').addEventListener('click', () => { void send({ type: 'show' }) })
  element('hide').addEventListener('click', () => { void send({ type: 'hide' }) })
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    void send({ type: bar.dataset.status === 'idle' ? 'hide' : 'stop' })
  })
  // The window is as tall as its content.
  new ResizeObserver(() => {
    void invoke('computer_bar_resize', { height: bar.offsetHeight }).catch(() => {
      console.error('Verboo Code: computer_bar_resize_failed')
    })
  }).observe(bar)
  void send({ type: 'ready' })
  text.focus()
})()
