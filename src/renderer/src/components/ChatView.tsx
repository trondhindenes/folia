import { useStore } from '../store'
import { ChatHeader } from './ChatHeader'
import { MessageList } from './MessageList'
import { Composer } from './Composer'

export function ChatView() {
  const chat = useStore((s) => s.chats.find((c) => c.id === s.selectedChatId))
  const messages = useStore((s) => (s.selectedChatId ? s.messages[s.selectedChatId] : undefined)) ?? []
  const queued = useStore((s) => (s.selectedChatId ? s.queued[s.selectedChatId] : undefined)) ?? []
  const approvals = useStore((s) => (s.selectedChatId ? s.approvals[s.selectedChatId] : undefined)) ?? []
  const sendMessage = useStore((s) => s.sendMessage)
  const cancel = useStore((s) => s.cancel)
  const newChat = useStore((s) => s.newChat)

  if (!chat) {
    return (
      <main className="flex flex-1 flex-col">
        <div className="drag h-[52px]" />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted">
          <p className="text-sm">No chat selected.</p>
          <button onClick={() => newChat()} className="rounded-md bg-ink px-3 py-1.5 text-sm text-white">
            New chat
          </button>
        </div>
      </main>
    )
  }

  const busy = messages.some((m) => m.status === 'streaming' && !m.meta.remote)

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-panel">
      <ChatHeader chat={chat} />
      <MessageList messages={messages} queued={queued} approvals={approvals} />
      <Composer busy={busy} onSend={(t, images) => void sendMessage(t, images)} onCancel={() => void cancel()} />
    </main>
  )
}
