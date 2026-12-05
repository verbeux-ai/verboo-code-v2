/**
 * Framework-free boot page and failure report. It remains available when a
 * client plugin fails because React arrives only with the UI renderer.
 * @module @deepseek-ai/dsh-client-web/src/boot-page
 */
import type { LoaderEntryState } from './loader-status.ts'
import css from './boot-page.module.css'

const bootCopy = {
  en: { loading: 'Opening your workspace…', failed: 'Couldn’t open Verboo Code', explanation: 'Reload the app to try again.', retry: 'Try again' },
  pt: { loading: 'Abrindo sua área de trabalho…', failed: 'Não foi possível abrir o Verboo Code', explanation: 'Recarregue o aplicativo para tentar novamente.', retry: 'Tentar novamente' },
  zh: { loading: '正在打开工作区…', failed: '无法打开 Verboo Code', explanation: '请重新加载应用并重试。', retry: '重试' },
}

/** Create a div with one module class and optional text. */
function div(className: string | undefined, text?: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ?? ''
  if (text !== undefined) el.textContent = text
  return el
}

/** Kernel-owned page mounted below the application's root element. */
export class BootPage {
  private readonly root: HTMLDivElement
  private readonly card: HTMLDivElement
  private readonly wordmark: HTMLDivElement
  private readonly spinner: HTMLDivElement
  private readonly hint: HTMLDivElement
  private readonly failed = new Set<string>()
  private failure: string | undefined
  private readonly copy = navigator.language.startsWith('pt') ? bootCopy.pt : navigator.language.startsWith('zh') ? bootCopy.zh : bootCopy.en

  /**
   * Build and attach the boot page.
   * @param container - Application mount point.
   */
  constructor(container: HTMLElement) {
    this.root = div(css.boot)
    this.root.dataset.dshBoot = ''
    this.card = div(css.card)
    this.wordmark = div(css.wordmark, 'Verboo Code')
    this.spinner = div(`${css.spinner} verboo-startup-symbol`, '∞')
    this.spinner.dataset.dshBootSpinner = ''
    this.spinner.setAttribute('aria-hidden', 'true')
    this.hint = div(css.hint, this.copy.loading)
    this.card.append(this.wordmark, this.spinner, this.hint)
    this.root.append(this.card)
    container.append(this.root)
  }

  /**
   * Project one loader entry's fiber state.
   * @param id - Loader entry name.
   * @param state - Projected fiber state.
   */
  setState(id: string, state: LoaderEntryState): void {
    if (state === 'failed') this.failed.add(id)
    else this.failed.delete(id)
    this.render()
  }

  /**
   * Display the boot failure report.
   * @param message - Failure report text.
   */
  fail(message: string): void {
    this.failure = message
    this.render()
  }

  /** Detach the page before or after the UI renderer takes the mount point. */
  dispose(): void {
    this.root.remove()
  }

  /** Redraw the state-dependent content below the wordmark. */
  private render(): void {
    if (this.failure === undefined && this.failed.size === 0) {
      if (this.spinner.parentElement !== this.card) {
        this.card.replaceChildren(this.wordmark, this.spinner, this.hint)
      }
      return
    }
    const report = div(css.failed)
    report.append(div(css.failedTitle, this.copy.failed))
    report.append(div(css.failedItem, this.copy.explanation))
    const retry = document.createElement('button')
    retry.className = css.retry ?? ''
    retry.textContent = this.copy.retry
    retry.addEventListener('click', () => { location.reload() })
    report.append(retry)
    this.card.replaceChildren(this.wordmark, report)
  }
}
