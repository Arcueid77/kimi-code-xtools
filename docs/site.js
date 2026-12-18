const page = document.documentElement
const languageButton = document.querySelector('#language')
const englishTitle = document.title
const languageKey = 'xtools-site-language'

function preferredLanguage() {
  const url = new URL(location.href)
  const language = ['#zh', '#en'].includes(url.hash) ? url.hash.slice(1) : url.searchParams.get('lang')
  if (language === 'zh' || language === 'en') return language

  try {
    const saved = localStorage.getItem(languageKey)
    if (saved === 'zh' || saved === 'en') return saved
  } catch { /* Storage may be disabled. */ }
  return navigator.language.startsWith('zh') ? 'zh' : 'en'
}

function showLanguage(language) {
  const chinese = language === 'zh'
  page.lang = chinese ? 'zh-CN' : 'en'
  document.title = chinese ? 'Kimi Code XTools | 跨设备继续你的 Kimi 会话' : englishTitle
  languageButton.setAttribute('aria-label', chinese ? 'EN · Switch to English' : '切换到简体中文')
}

function updateQuery(key, value) {
  if (location.protocol === 'file:') return
  const url = new URL(location.href)
  url.searchParams.set(key, value)
  if (key === 'lang' && ['#zh', '#en'].includes(url.hash)) url.hash = ''
  history.replaceState(null, '', url)
}

function syncLanguage() {
  const language = preferredLanguage()
  showLanguage(language)
  // Keep old #zh links in the selected language after navigating to another section.
  if (['#zh', '#en'].includes(location.hash)) updateQuery('lang', language)
}

syncLanguage()
languageButton.hidden = false
languageButton.addEventListener('click', () => {
  const language = page.lang === 'en' ? 'zh' : 'en'
  showLanguage(language)
  try { localStorage.setItem(languageKey, language) } catch { /* Use the URL alone. */ }
  updateQuery('lang', language)
})
window.addEventListener('hashchange', syncLanguage)

const menu = document.querySelector('#menu')
const navigation = document.querySelector('#navigation')
function showMenu(open) {
  menu.setAttribute('aria-expanded', String(open))
  navigation.classList.toggle('open', open)
}

menu.hidden = false
menu.addEventListener('click', () => {
  const open = !navigation.classList.contains('open')
  showMenu(open)
  if (open) navigation.querySelector('a').focus({ preventScroll: true })
})
navigation.addEventListener('click', () => showMenu(false))
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && navigation.classList.contains('open')) {
    showMenu(false)
    menu.focus()
  }
})
for (const type of ['click', 'focusin']) {
  document.addEventListener(type, event => {
    if (!event.target.closest('#navigation, #menu')) showMenu(false)
  })
}

// Plain in-page links and visible sections still work with scripting disabled.
function enhanceTabs(list) {
  const tabs = [...list.querySelectorAll('a')]
  const panels = tabs.map(tab => document.querySelector(tab.hash))
  const key = list.dataset.tabs
  const url = new URL(location.href)
  const requested = url.searchParams.get(key) ?? url.hash.slice(1)

  function select(index) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index))
      tab.tabIndex = i === index ? 0 : -1
      panels[i].hidden = i !== index
    })
  }

  function activate(index) {
    select(index)
    tabs[index].focus({ preventScroll: true })
    updateQuery(key, panels[index].id)
  }

  list.setAttribute('role', 'tablist')
  tabs.forEach((tab, i) => {
    const panel = panels[i]
    tab.id = 'tab-' + panel.id
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', panel.id)
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', tab.id)
    panel.tabIndex = 0
    tab.addEventListener('click', event => {
      event.preventDefault()
      activate(i)
    })
    tab.addEventListener('keydown', event => {
      const next = {
        ArrowLeft: (i + tabs.length - 1) % tabs.length,
        ArrowRight: (i + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
        ' ': i
      }[event.key]
      if (next === undefined) return
      event.preventDefault()
      activate(next)
    })
  })
  select(Math.max(0, panels.findIndex(panel => panel.id === requested)))
}
document.querySelectorAll('[data-tabs]').forEach(enhanceTabs)

const zoom = document.querySelector('#zoom')
const view = zoom.querySelector('.zoom-view')
const image = view.querySelector('img')
if (typeof zoom.showModal === 'function') {
  for (const link of document.querySelectorAll('.shot a')) {
    link.setAttribute('aria-haspopup', 'dialog')
    link.setAttribute('aria-label', (link.lang === 'en' ? 'Enlarge demo screenshot of ' : '放大示例截图 · ') + link.querySelector('img').alt)
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      const preview = link.closest('.preview')
      zoom.querySelector('strong').textContent = document.querySelector('#tab-' + preview.id).innerText
      zoom.querySelector('a').href = link.href
      image.src = link.href
      image.alt = link.querySelector('img').alt
      zoom.showModal()
      view.scrollTo(0, 0)
    })
  }
  zoom.querySelector('button').addEventListener('click', () => zoom.close())
  zoom.addEventListener('click', event => {
    if (event.target === zoom) zoom.close()
  })
}
