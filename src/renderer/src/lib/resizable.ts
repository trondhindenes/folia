import { useCallback, useEffect, useRef, useState } from 'react'

/** Reads a pane width remembered on this machine. */
export function readWidth(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key))
    return n > 0 ? n : fallback
  } catch {
    return fallback
  }
}

function rememberWidth(key: string, width: number): void {
  try {
    localStorage.setItem(key, String(width))
  } catch {
    // Width is a convenience; a blocked localStorage is not worth reporting.
  }
}

interface Options {
  /** The store owns the width so the other pane can clamp against it. */
  width: number
  setWidth(width: number): void
  /** Keeps the pane inside what the window can give it; called while dragging and on window resize. */
  clamp(width: number): number
  defaultWidth: number
  /** Edge the drag handle sits on. */
  edge: 'left' | 'right'
  storageKey: string
}

/** Drag-to-resize for a pane pinned to one side of the window. Width is remembered per machine. */
export function useResizable({ width, setWidth, clamp, defaultWidth, edge, storageKey }: Options) {
  const [dragging, setDragging] = useState(false)
  const latest = useRef({ width, clamp })
  latest.current = { width, clamp }

  useEffect(() => {
    const onResize = () => setWidth(latest.current.clamp(latest.current.width))
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [setWidth])

  const startDrag = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      setDragging(true)
      document.body.style.cursor = 'col-resize'
      let next = latest.current.width
      const onMove = (ev: MouseEvent) => {
        next = latest.current.clamp(edge === 'left' ? window.innerWidth - ev.clientX : ev.clientX)
        setWidth(next)
      }
      const onUp = () => {
        setDragging(false)
        document.body.style.cursor = ''
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        rememberWidth(storageKey, next)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    },
    [edge, setWidth, storageKey]
  )

  const reset = useCallback(() => {
    setWidth(latest.current.clamp(defaultWidth))
    try {
      localStorage.removeItem(storageKey)
    } catch {
      // ignore
    }
  }, [defaultWidth, setWidth, storageKey])

  return { dragging, startDrag, reset }
}
