window.startVerbooSupportChat = ({ ssoToken, loading, unavailable }) => {
  delete window.startVerbooSupportChat
  const status = document.getElementById('status')
  status.textContent = loading
  const script = document.createElement('script')
  script.src = 'https://verboo.quackback.io/api/widget/sdk.js'

  let finished = false
  const fail = () => {
    if (finished) return
    finished = true
    clearTimeout(deadline)
    status.textContent = unavailable
  }
  const deadline = setTimeout(fail, 15000)
  script.addEventListener('error', fail, { once: true })
  script.addEventListener('load', () => {
    const sdk = window.Quackback
    if (finished || typeof sdk !== 'function') {
      fail()
      return
    }
    sdk('on', 'identify', ({ success, anonymous, user }) => {
      if (finished) return
      if (!success || anonymous || !user) {
        fail()
        return
      }
      finished = true
      clearTimeout(deadline)
      status.hidden = true
      sdk('open', { view: 'chat' })
    })
    sdk('on', 'close', () => { window.location.assign('/support-chat/close') })
    sdk('init', { identity: { ssoToken }, launcher: false, locale: 'en', tracking: false, whatsNew: false })
  }, { once: true })
  document.head.append(script)
}
