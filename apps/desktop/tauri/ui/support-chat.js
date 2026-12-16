window.startVerbooSupportChat = ({ operation, ssoToken, loading, unavailable, conversationId }, show) => {
  delete window.startVerbooSupportChat
  const status = document.getElementById('status')
  const address = '/support-chat/event/' + operation + '/'
  let sdk
  let script
  let deadline
  let identified = false
  let wantsChat = show
  let failed = false
  let pendingUnread = '-'
  let pendingReply = false
  let latestConversation = conversationId
  let reportTimer

  const report = () => {
    clearTimeout(reportTimer)
    reportTimer = setTimeout(() => {
      const path = 'activity/' + pendingUnread + '/' + (pendingReply ? '1' : '0')
      pendingUnread = '-'
      pendingReply = false
      window.location.assign(address + path)
    }, 25)
  }

  const fail = () => {
    clearTimeout(deadline)
    failed = true
    status.textContent = unavailable
  }

  const open = () => {
    sdk('open', latestConversation ? { view: 'messages', conversationId: latestConversation } : { view: 'chat' })
    latestConversation = undefined
  }
  const onIdentity = ({ success, anonymous, user }) => {
    if (!success || anonymous || !user) {
      identified = false
      fail()
      return
    }
    const firstIdentity = !identified
    identified = true
    if (firstIdentity) {
      // The SDK can send its initial zero before confirming the account.
      // Tell the host that the signed-in widget is ready even in that case.
      pendingUnread = 0
      report()
    }
    failed = false
    clearTimeout(deadline)
    status.hidden = true
    if (wantsChat) open()
  }

  function connect(token) {
    failed = false
    status.hidden = false
    status.textContent = loading
    clearTimeout(deadline)
    deadline = setTimeout(fail, 15000)
    if (sdk) {
      sdk('identify', { ssoToken: token })
      return
    }

    script?.remove()
    script = document.createElement('script')
    script.src = 'https://verboo.quackback.io/api/widget/sdk.js'
    script.addEventListener('error', fail, { once: true })
    script.addEventListener('load', () => {
      if (failed || typeof window.Quackback !== 'function') {
        fail()
        return
      }
      sdk = window.Quackback
      sdk('on', 'identify', onIdentity)
      sdk('on', 'unread', ({ messages }) => {
        if (!identified || !Number.isSafeInteger(messages) || messages < 0) return
        pendingUnread = Math.min(999, messages)
        if (messages === 0) latestConversation = undefined
        report()
      })
      sdk('on', 'message', ({ conversationId }) => {
        if (!identified) return
        if (typeof conversationId === 'string') latestConversation = conversationId
        pendingReply = true
        report()
      })
      sdk('on', 'close', () => {
        wantsChat = false
        window.location.assign(address + 'hide')
      })
      sdk('init', { identity: { ssoToken: token }, launcher: false, locale: 'en', tracking: false, whatsNew: false })
    }, { once: true })
    document.head.append(script)
  }

  window.showVerbooSupportChat = (token, target) => {
    wantsChat = true
    if (target) latestConversation = target
    if (identified) open()
    else if (failed) connect(token)
  }
  window.hideVerbooSupportChat = () => {
    wantsChat = false
    if (identified && sdk('isOpen')) sdk('close')
  }
  connect(ssoToken)
}
