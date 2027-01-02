/**
 * The page of the balloon beside the pointer. It draws one short text and tells
 * the application how large the window has to be for it.
 */
(() => {
  const [balloon, words] = ['balloon', 'words'].map(id => document.getElementById(id))
  const fit = size => window.__TAURI_INTERNALS__.invoke('computer_balloon_fit', { size }).catch(() => {
    console.error('Verboo Code: computer_balloon_fit_failed')
  })

  document.documentElement.toggleAttribute('data-square', navigator.userAgent.includes('Linux'))
  window.addEventListener('verboo-computer-balloon', event => {
    const { text, asks, words: number } = event.detail
    words.textContent = text
    balloon.toggleAttribute('data-asks', asks)
    const { width, height } = balloon.getBoundingClientRect()
    void fit([width, height, number])
  })
  // The width of a text is right only with its font.
  void document.fonts.load("600 13px 'Verboo Nunito'").catch(() => undefined).then(() => fit(null))
})()
