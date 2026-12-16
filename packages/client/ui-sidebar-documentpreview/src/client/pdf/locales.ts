import { zoomEn, zoomJa, zoomEs, zoomFr, zoomDe, zoomRu, zoomPt, zoomZh } from '../zoom/locales.ts'

/** Copy owned by the PDF renderer. */
export const zh = {
  'change.request': '请求修改',
  'change.pick': '在页面上选择要修改的部分，按 Esc 取消。',
  'change.describe': '描述你想要的修改',
  'change.add': '添加到对话',
  'change.cancel': '取消',
  'change.unavailable': '当前无法编辑草稿，请重试。',
  'change.source': '文件 {file} · 第 {page} 页 · 位置 {x}%, {y}%',
  ...zoomZh,
  title: 'PDF',
  pageImage: 'PDF 第 {page} 页',
  loading: '文档渲染中...',
  rendering: '正在绘制页面…',
  failed: '无法显示 PDF：{message}',
  password: '此 PDF 需要密码，暂不支持预览',
  workerFailed: 'PDF 渲染进程无法继续，请重试',
  unsupported: 'PDF 预览需要完整文件内容',
  retry: '重试',
} satisfies Record<string, string>

/** PDF translation keys shared by both dictionaries. */
export type PdfLocaleKey = keyof typeof zh

/** English PDF-renderer dictionary. */
export const en = {
  'change.request': 'Request changes',
  'change.pick': 'Select an area on the page. Press Esc to cancel.',
  'change.describe': 'Describe the change you want',
  'change.add': 'Add to conversation',
  'change.cancel': 'Cancel',
  'change.unavailable': 'The draft is busy. Try again when it is editable.',
  'change.source': 'File {file} · page {page} · position {x}%, {y}%',
  ...zoomEn,
  title: 'PDF',
  pageImage: 'PDF page {page}',
  loading: 'Rendering document...',
  rendering: 'Rendering page…',
  failed: 'Cannot display PDF: {message}',
  password: 'This PDF requires a password; password-protected previews are not supported.',
  workerFailed: 'The PDF rendering process could not continue. Please retry.',
  unsupported: 'PDF preview requires the complete file contents.',
  retry: 'Retry',
} satisfies Record<PdfLocaleKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** PDF page, loading, and failure messages. */
    sidebarPdf: PdfLocaleKey
  }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'change.request': '変更をリクエスト',
  'change.pick': 'ページ上で範囲を選択してください。Esc でキャンセル。',
  'change.describe': '希望する変更を入力',
  'change.add': '会話に追加',
  'change.cancel': 'キャンセル',
  'change.unavailable': '下書きが編集可能になってから再試行してください。',
  'change.source': 'ファイル {file} · {page} ページ · 位置 {x}%, {y}%',
  ...zoomJa,
  'title': 'PDF',
  'pageImage': 'PDFページ {page}',
  'loading': 'ドキュメントをレンダリング中...',
  'rendering': 'ページをレンダリング中…',
  'failed': 'PDFを表示できません: {message}',
  'password': 'このPDFにはパスワードが必要です。パスワード保護されたプレビューはサポートされていません。',
  'workerFailed': 'PDFのレンダリング処理を続行できませんでした。再試行してください。',
  'unsupported': 'PDFのプレビューには完全なファイル内容が必要です。',
  'retry': '再試行',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  'change.request': 'Solicitar cambios',
  'change.pick': 'Selecciona un área de la página. Pulsa Esc para cancelar.',
  'change.describe': 'Describe el cambio que quieres',
  'change.add': 'Añadir a la conversación',
  'change.cancel': 'Cancelar',
  'change.unavailable': 'Espera a poder editar el borrador y vuelve a intentarlo.',
  'change.source': 'Archivo {file} · página {page} · posición {x}%, {y}%',
  ...zoomEs,
  title: 'PDF',
  pageImage: 'Página PDF {page}',
  loading: 'Representando documento...',
  rendering: 'Página de renderizado...',
  failed: 'No se puede mostrar PDF: {message}',
  password: 'Este PDF requiere una contraseña; No se admiten vistas previas protegidas con contraseña.',
  workerFailed: 'El proceso de renderizado de PDF no pudo continuar. Vuelva a intentarlo.',
  unsupported: 'La vista previa de PDF requiere el contenido completo del archivo.',
  retry: 'Reintentar',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  'change.request': 'Demander des modifications',
  'change.pick': 'Sélectionnez une zone de la page. Appuyez sur Échap pour annuler.',
  'change.describe': 'Décrivez la modification souhaitée',
  'change.add': 'Ajouter à la conversation',
  'change.cancel': 'Annuler',
  'change.unavailable': 'Attendez de pouvoir modifier le brouillon et réessayez.',
  'change.source': 'Fichier {file} · page {page} · position {x} %, {y} %',
  ...zoomFr,
  title: 'PDF',
  pageImage: 'Page PDF {page}',
  loading: 'Rendu du document...',
  rendering: 'Page de rendu…',
  failed: "Impossible d'afficher le PDF : {message}",
  password: 'Ce PDF nécessite un mot de passe ; les aperçus protégés par mot de passe ne sont pas pris en charge.',
  workerFailed: "Le processus de rendu PDF n'a pas pu continuer. Veuillez réessayer.",
  unsupported: "L'aperçu PDF nécessite le contenu complet du fichier.",
  retry: 'Réessayer',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  'change.request': 'Änderungen anfragen',
  'change.pick': 'Wähle einen Bereich auf der Seite. Drücke Esc zum Abbrechen.',
  'change.describe': 'Beschreibe die gewünschte Änderung',
  'change.add': 'Zum Gespräch hinzufügen',
  'change.cancel': 'Abbrechen',
  'change.unavailable': 'Versuche es erneut, sobald der Entwurf bearbeitet werden kann.',
  'change.source': 'Datei {file} · Seite {page} · Position {x} %, {y} %',
  ...zoomDe,
  title: 'PDF',
  pageImage: 'PDF-Seite {page}',
  loading: 'Dokument wird gerendert...',
  rendering: 'Rendering-Seite…',
  failed: 'PDF kann nicht angezeigt werden: {message}',
  password: 'Für dieses PDF ist ein Passwort erforderlich. Passwortgeschützte Vorschauen werden nicht unterstützt.',
  workerFailed: 'Der PDF-Rendering-Prozess konnte nicht fortgesetzt werden. Bitte versuchen Sie es erneut.',
  unsupported: 'Für die PDF-Vorschau ist der vollständige Dateiinhalt erforderlich.',
  retry: 'Erneut versuchen',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  'change.request': 'Запросить изменения',
  'change.pick': 'Выберите область страницы. Нажмите Esc для отмены.',
  'change.describe': 'Опишите нужное изменение',
  'change.add': 'Добавить в беседу',
  'change.cancel': 'Отмена',
  'change.unavailable': 'Повторите попытку, когда черновик снова можно будет редактировать.',
  'change.source': 'Файл {file} · страница {page} · позиция {x}%, {y}%',
  ...zoomRu,
  title: 'PDF',
  pageImage: 'PDF-страница {page}',
  loading: 'Оформление документа...',
  rendering: 'Отображение страницы…',
  failed: 'Невозможно отобразить PDF: {message}',
  password: 'Для этого PDF-файла требуется пароль; предварительный просмотр, защищенный паролем, не поддерживается.',
  workerFailed: 'Процесс рендеринга PDF не может быть продолжен. Пожалуйста, повторите попытку.',
  unsupported: 'Для предварительного просмотра PDF требуется полное содержимое файла.',
  retry: 'Повторить',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  'change.request': 'Solicitar alterações',
  'change.pick': 'Selecione uma parte da página. Pressione Esc para cancelar.',
  'change.describe': 'Descreva a alteração desejada',
  'change.add': 'Adicionar à conversa',
  'change.cancel': 'Cancelar',
  'change.unavailable': 'Aguarde até poder editar o rascunho e tente novamente.',
  'change.source': 'Arquivo {file} · página {page} · posição {x}%, {y}%',
  ...zoomPt,
  title: 'PDF',
  pageImage: 'Página PDF {page}',
  loading: 'Renderizando documento...',
  rendering: 'Página de renderização…',
  failed: 'Não é possível exibir PDF: {message}',
  password: 'Este PDF requer uma senha; visualizações protegidas por senha não são suportadas.',
  workerFailed: 'O processo de renderização do PDF não pôde continuar. Por favor, tente novamente.',
  unsupported: 'A visualização do PDF requer o conteúdo completo do arquivo.',
  retry: 'Tentar novamente',
} satisfies Record<keyof typeof en, string>
