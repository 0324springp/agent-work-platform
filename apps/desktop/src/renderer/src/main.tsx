import { createRoot } from 'react-dom/client'
import App from './App'
import { applyCachedTheme } from './theme'
import './styles.css'

const container = document.getElementById('root')
if (!container) throw new Error('未找到 #root 挂载点')

// 先用上次缓存的主题铺底，避免首帧闪一下反色；真实偏好 init 后再校正
applyCachedTheme()

void (async () => {
  // 先确保内置等宽字体就绪，否则 xterm 会按回退字体的字宽排版
  try {
    await Promise.all([
      document.fonts.load('400 15px "JetBrains Mono Variable"'),
      document.fonts.load('400 15px "Cascadia Code Variable"')
    ])
  } catch {
    /* 忽略：回退到系统字体 */
  }
  createRoot(container).render(<App />)
})()
