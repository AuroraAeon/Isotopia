{
  try {
    const theme = localStorage.getItem('isotopia.theme')
    const meta = document.querySelector('meta[name="color-scheme"]')
    if (theme === 'light' || theme === 'dark') {
      if (meta) meta.setAttribute('content', theme)
      document.documentElement.dataset.theme = theme
    } else {
      if (meta) meta.setAttribute('content', 'light dark')
      delete document.documentElement.dataset.theme
    }
  } catch {}
  try {
    const lang = localStorage.getItem('isotopia.lang')
    const zh = lang ? lang !== 'en' : (navigator.language || '').toLowerCase().startsWith('zh')
    document.documentElement.lang = zh ? 'zh-CN' : 'en'
  } catch {}
}
