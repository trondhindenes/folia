import { cx } from '../lib/format'

interface Props {
  edge: 'left' | 'right'
  dragging: boolean
  onStart(e: React.MouseEvent): void
  onReset(): void
}

/** The thin grab strip on a resizable pane's outer edge. */
export function ResizeHandle({ edge, dragging, onStart, onReset }: Props) {
  return (
    <div
      onMouseDown={onStart}
      onDoubleClick={onReset}
      title="Drag to resize, double-click to reset"
      className={cx(
        'absolute top-0 z-20 h-full w-1.5 cursor-col-resize hover:bg-accent/40',
        edge === 'left' ? 'left-0 -translate-x-1/2' : 'right-0 translate-x-1/2',
        dragging && 'bg-accent/60'
      )}
    />
  )
}
