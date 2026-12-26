import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import App from './App'
import { applyThemeMode, readThemeMode } from './ui/theme.ts'
import './styles.css'

applyThemeMode(readThemeMode())
createRoot(document.getElementById('root')!).render(<App />)
