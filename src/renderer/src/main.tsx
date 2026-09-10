import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installTooltips } from './lib/tooltips'
import './styles.css'

installTooltips()

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
