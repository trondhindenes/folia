# Highlights

Status: planned, not started (September 2026). Bookmarks landed first and are local only;
highlights are the shared counterpart.

A highlight marks a span of text in a message or artifact so that it stands out for
everyone who can see the chat. Unlike bookmarks, highlights are part of the chat and
travel through sharing.

## Decisions to make

- **Anchor.** A span needs a start and an end. Source offsets into the markdown
  (message id or artifact name, plus character start and end) are exact and survive
  reflow, but drift when an artifact is edited. Quote-based anchoring (the highlighted
  text plus a few characters of context on each side, re-located on render) survives
  edits and is what the web annotation standard does. Prefer the quote form with the
  offsets as a hint.
- **Sync.** A new event type, `highlight.add` / `highlight.remove`, with a minimum role
  in `neededRole` on the server. Members can add; only the author or the owner can
  remove. The local copy lives in a `highlights` table written by `SyncService` for
  remote events and by the IPC handler for local ones, with the usual publish hook.
- **Author.** The server stamps the author from the session, the same as messages.
  Show the author's name on hover.
- **Selection UI.** Select text in reading mode, a small floating "Highlight" button
  appears; clicking a highlight offers remove. Colour: one colour to start.
- **Search.** Highlighted text is a strong relevance signal; index highlights into the
  chat document's `meta` field later, not in the first cut.

## Out of scope for the first cut

- Comments attached to a highlight.
- Multiple colours.
- Highlights in the normal chat view; reading mode only, like bookmarks.
