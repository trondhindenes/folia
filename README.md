# Folia

Desktop client for AI chats and research. Electron + React + TypeScript, backed by the
Claude Agent SDK.

**What it does**

- **Local-first chats with Claude**: signs in with your existing Claude Code login (no API key), and keeps chats in SQLite with artifacts as plain markdown files on your disk.
- **Artifacts**: the assistant writes and edits markdown documents alongside the chat; you can edit them too.
- **Topics**: folders of chats with shared tags, a standing system prompt and default sharing.
- **Research**: web search and fetch with cited sources, image input, and reading your own files (text, `.docx`, Excel) after you approve each file or folder.
- **Build on earlier work**: attach another chat, one of its artifacts or a file as read-only context, found by title, topic or tag.
- **Reading mode** with bookmarks, a one-click chat summary, and `/claude-import` to turn a Claude Code session into a chat.
- **Full-text search** (Cmd+K) over messages and artifacts, using a local Typesense engine.

**Integrations and status**

| | Status |
| --- | --- |
| Claude via the Claude Agent SDK and your installed Claude Code CLI | Works |
| Publish artifacts to Outline | Works |
| Publish artifacts to OneDrive / SharePoint (Microsoft Graph) | Works, newer and less tested |
| Search on macOS and Linux | Works |
| Search on Windows | Not available (no native Typesense build); a Docker workaround is untested |
| Sharing chats through a self-hosted sync server (Postgres) | Prototype |
| Server sign-in: password, magic link, trusted proxy | Prototype |
| Server sign-in: OIDC (Microsoft Entra, Auth0, generic) | Built, not yet tested against real tenants |
| Packaged app | macOS arm64 only, unsigned; Windows/Linux builds, signing and auto-update are planned |

![Folia: a chat in a topic, with its research summary open as an artifact](docs/images/screenshot.png)

## Concepts

- **Chat** – a conversation with a title, a model, keyword tags and any number of artifacts.
  Tags are plain keywords; `key=value` is accepted for the few structured dimensions that need it.
  Machine properties such as import origin live in chat metadata (the info button in the header),
  not in tags.
- **Artifact** – a markdown file that belongs to one chat. The assistant can create and edit
  artifacts through a tool; you can also create and edit them by hand in the artifact panel.
- **Topic** – a folder that groups chats. Topic tags are inherited by every chat inside it
  (shown dashed in the chat header). A topic can carry a system prompt: standing instructions
  appended to the assistant's system prompt on every turn of every chat in the topic. It is sent
  per request, so edits apply to the next message in existing chats too. A topic can also carry its
  own default share list, which overrides the one in Settings for chats inside it.
- **Summary** – the Summarize button asks the model for a summary of the chat and writes it to
  the `SUMMARY.md` artifact.

## Running in development

You need Node, pnpm, and Claude Code installed and signed in (`claude` on the command line
should work). No API key is needed: the app runs the `claude` on your machine, found automatically
or set under Settings → Assistant. Set `ANTHROPIC_API_KEY` in the environment if you prefer key
based auth; the SDK picks it up.

```sh
pnpm install
pnpm dev        # start the app with hot reload
pnpm typecheck  # strict TS for main, renderer and server
```

`pnpm dev` runs the renderer through Vite, so UI edits show up immediately. Changes to the main
process or preload need a restart of `pnpm dev`, or start it as `pnpm dev -- --watch` to have
electron-vite rebuild and relaunch the app on those too. Before starting it runs
`scripts/dev-app-name.mjs`, which renames the Electron binary's bundle in `node_modules` so macOS
shows "Folia" instead of "Electron" in the menu bar and Dock. The development app uses the same data directory as the packaged one (see
"Where your data lives"), so your chats are the same in both; point `AI_CHAT_DATA_DIR` somewhere
else to keep an experiment separate.

## Building and installing

```sh
pnpm build          # production build into out/ (run it with: pnpm exec electron .)
pnpm package        # build and package into dist/: Folia-<version>-arm64.dmg and .zip
pnpm package:dir    # build only the unpacked dist/mac-arm64/Folia.app
pnpm install-mac    # build, then install the app into /Applications (macOS only)
```

Packaging is macOS arm64 only for now and the app is unsigned (`electron-builder.yml`); Windows,
Linux, signing and auto-update are tracked in `docs/plans/packaging.md`. The packaged app does not
bundle Claude Code either, so the machine it runs on needs `claude` installed and signed in.

**Installing on macOS.** `pnpm install-mac` does the whole thing: it builds the unpacked bundle
and copies it over `/Applications/Folia.app` (falling back to `~/Applications` when the first is
not writable). Pass `--no-build` to install whatever `pnpm package:dir` last left in `dist/`. It
refuses while Folia is running — quit it first — and it only ever replaces a bundle whose id is
`com.hindenes.folia`, so it cannot clobber something else. By hand it is the same thing: open the
DMG and drag Folia onto the Applications folder shown next to it, or drag
`dist/mac-arm64/Folia.app` there in Finder. Because the build is unsigned, macOS treats it
differently depending on where it came from:

- An app you built on this machine has no quarantine flag and opens like any other app.
- The same DMG or zip downloaded through a browser or AirDrop is quarantined, and Gatekeeper
  will refuse it on first launch. Try to open it once, then go to System Settings → Privacy &
  Security and click "Open Anyway" (on older macOS versions right-click the app and choose
  Open). Or remove the flag from the command line:

  ```sh
  xattr -dr com.apple.quarantine /Applications/Folia.app
  ```

Upgrading is replacing `Folia.app` in Applications; chats, artifacts and settings live in the
data directory and are untouched. Deleting the app does not delete them either.

## User guide

### The window

The sidebar on the left lists your chats grouped by topic. The middle is the current chat, and
the artifact panel on the right (toggle it with the document button in the chat header) holds the
markdown files that belong to the chat. The gear at the bottom of the sidebar opens Settings.

### The intended flow

Folia is built for research that ends in a document, not in a chat transcript:

1. **Think in the chat.** Ask questions, follow leads, paste screenshots, let the assistant search
   the web (on by default, see Settings → Assistant). Replies stream in and stay in the chat.
2. **Land results in artifacts.** When you ask for a note, a plan, a report or "write that down",
   the assistant writes a markdown artifact next to the chat instead of burying it in a reply. It
   reads the existing artifacts before editing one, and always writes the whole file, so you can
   ask for revisions across many turns and the document keeps improving. You can also create and
   edit artifacts by hand in the panel; the assistant sees your edits on its next turn.
3. **Read it properly.** Open a finished artifact or the chat in reading mode, bookmark the parts
   you want to come back to, and use Summarize to get a `SUMMARY.md` of a long chat.
4. **Find it again.** Tags, topics and full-text search (Cmd+K) bring old work back.

Artifacts are ordinary `.md` files on disk (see "Where your data lives"), so you can open them in
any editor, copy them into a repository or paste them into a wiki. "Reveal in Finder" in the
artifact toolbar jumps to the file.

### Chats

- **New chat**: the plus button at the top of the sidebar, or the plus that appears on a topic
  header to start the chat inside that topic. A chat starts as "New chat" and gets a generated
  title after the first exchange, unless you have already renamed it.
- **Rename**: click the title in the chat header, type, press Enter or click away.
- **Model**: the dropdown in the header switches between Fable 5.2, Opus 5.5, Sonnet 5.5 and
  Haiku 5.5 for the next turn onwards; the previous generation (Fable 5.1, Opus 5, Sonnet 5,
  Haiku 4.5) is listed below them while it is still served. New chats start on Opus 5.5; Fable 5.2
  is the deepest reasoner but runs slower and costs twice as much per token, so pick it per chat
  when the problem earns it.
- **Effort**: the dropdown next to the model sets how much the model reasons before answering,
  from Low to Max. *Default* leaves it to the model (medium on Opus 5.5 and Haiku 5.5, high on the
  others); higher is slower and costs more, and pays off on hard research or analysis. It is kept
  per chat, survives a model switch, and is recorded on each reply. Haiku 4.5 has no effort setting.
- **Move to a topic**: the topic dropdown in the header. "No topic" puts it in the unfiled group at
  the bottom of the sidebar.
- **Delete**: hover a chat in the sidebar and click the trash icon. This removes the chat, its
  messages, its artifacts and its attachments from disk. There is no undo.
- **Properties**: the info button under the title shows metadata such as the origin of an
  imported Claude Code session, its working directory, creation time and the chat id.
- **Images**: paste, drop or attach up to eight images per message.
- **Context from elsewhere**: the plus under *Context* in the artifact panel attaches something
  the assistant can read but not change: another chat (the whole conversation), one of another
  chat's artifacts, or a file on this computer. Find the chat by title, by its topic, or by tag
  (`#travel`); each result shows which topic it is in. References are read live on every turn, so
  a referenced chat that keeps going is seen as it is now. The assistant gets a list of what is
  attached and reads a reference only when the question needs it, a page at a time; a referenced
  chat's `SUMMARY.md`, when it has one, comes first. References stay on this computer and are
  never synced.
- **Queued prompts**: you can keep typing while a reply streams. Pressing Enter parks the message
  behind the running reply — it shows as a dimmed bubble marked "Queued" and starts on its own
  when the reply finishes. Hover it and click the × to drop one. Stop (the square button) ends
  the running reply *and* drops everything queued behind it. Queued prompts have not reached the
  model yet: they are not part of the chat's history, are not visible to anyone the chat is
  shared with, and are gone if you quit the app.
- **Retry**: a reply that failed, or that an app quit interrupted, shows a Retry button in its
  error box. It sends the same prompt again as a new turn, images included; the failed exchange
  stays in the history. Retry is only offered while the failure is the last thing in the chat:
  once it has been retried, or the conversation carries on past it, the notice fades to grey and
  the button goes dead — resending that prompt would only drop it out of context at the bottom of
  the transcript. Copy the text out of the prompt bubble if you want it again later.
- **Filter**: the box at the top of the sidebar narrows the list by title or tag as you type. It
  only looks at titles and tags; use Cmd+K to search inside messages and artifacts.

The sidebar is ordered by last activity, most recent first, within each topic.

### Topics (projects)

A topic is a folder for related chats, and the place to put everything they have in common.
Create one with the folder button in the sidebar; edit it with the gear that appears when you
hover its header. A topic has:

- **Name and description.**
- **System prompt**: standing instructions for every chat in the topic, such as who you are, what
  the project is and the format you want. It is sent with every turn, so editing it changes the
  next reply in existing chats too. Chats in a topic with a prompt show a dashed "topic prompt"
  chip; click it to edit.
- **Tags** that every chat in the topic inherits (shown dashed on the chat).
- **Default share with**, which overrides the list in Settings for chats in this topic.

Deleting a topic keeps its chats and moves them to "No topic".

### Tags

Tags are plain keywords. Click "+ tag" under the chat title, type a word and press Enter; click
the × on a chip to remove it. A leading `#` is ignored, so `#draft` and `draft` are the same tag.
`key=value` is accepted for the few dimensions that need structure (`status=done`); the key is
what identifies the tag, so adding `status=review` replaces `status=done`.

Inherited topic tags appear dashed and cannot be removed on the chat, but a chat tag with the same
key overrides the inherited one. Tags feed the sidebar filter and the tag facets in search.

### Reading mode

Reading mode is a full-window, distraction-free view of one chat transcript or one artifact.
Open it with the book button in the chat header (the chat) or in the artifact toolbar (that
artifact). Esc leaves it. In Settings → Reading mode you can bind a key such as Tab or
Ctrl+Shift+R that toggles it from anywhere in a chat.

A chat opens at the start of the latest reply; an artifact opens at the top. Cmd+F (Ctrl+F on
Windows and Linux) finds text on the page, Enter and Shift+Enter step through the matches.

**Bookmarks.** Click in the margin to the left of any paragraph, heading, list or code block to
bookmark it; click again to remove it. ← and → jump between bookmarks, wrapping around, and the
header shows how many there are with a "clear" link. Bookmarks anchor to a line of the underlying
markdown, so they survive closing the app and reopening the chat. They are private to this
machine and are never shared, even in shared chats.

### Search

Cmd+K (Ctrl+K on Windows and Linux) opens search across every message and artifact. Search is
off by default because it runs a small local search engine (Typesense); turn it on under
Settings → Search and indexing. The app downloads the engine once, starts it with the app and
indexes every completed reply and every artifact write from then on. Use "Reindex everything"
once after enabling it so existing chats are included. The dot next to "Search" in the sidebar is
green when the engine is running. Search is available on macOS and Linux; see "How search works"
below for the details and for the situation on Windows.

What is searched: message text, artifact content, chat titles, artifact file names and chat
metadata (so a Claude Code session id or working directory finds the imported chat). Results
show a highlighted snippet, the chat, the artifact name and the topic; Enter or a click opens
the chat and, for an artifact hit, the artifact.

Query syntax:

| You type | What it does |
|---|---|
| `retry budget` | Documents containing both words rank first; if nothing matches all of them, words are dropped one at a time until something does. The last word matches as a prefix while you type. |
| `"retry budget"` | Exact phrase. |
| `retry -budget` | Exclude documents containing a word. |
| `retri budget` | One typo per word is tolerated. |
| *(empty)* | Everything, newest first, which is useful together with the filters below. |

Filters are the chips under the search box: **Messages** or **Artifacts** restricts the kind, and
the tag chips (with counts) restrict to chats carrying that tag, including inherited topic tags.
Filters combine with AND. There is no `tag:` or `topic:` syntax in the query itself.

Search reads the local index only; chats other people shared with you are indexed like your own
once they have arrived.

### Publishing artifacts

When an artifact is ready, push it somewhere people already look. Set up a destination once in
Settings → Publishing, then in the artifact panel the cloud button on an open artifact asks where
it should go and creates it there. Two destinations exist:

- **Outline** — the workspace URL and a personal API token from Outline's Settings → API. The
  artifact becomes a page in the collection you pick: a leading `# H1` is the page title, the
  rest is the body.
- **OneDrive** — the artifact is written unchanged as a `.md` file into the folder you pick: the
  top level, any folder directly under it, or — with *Shared and team folders* on — a folder
  someone shared with you. Any other folder, including a Teams channel's Files or a deep folder
  in a library, is reached by pasting its link into the "publish into a OneDrive folder by link"
  box. It needs an Entra app registration and a sign-in, see below.

**OneDrive setup.** In the Entra admin centre register an application (single- or multi-tenant),
under *Authentication* add the *Mobile and desktop applications* platform and enable *Allow public
client flows*, and under *API permissions* add the delegated Microsoft Graph permission
`Files.ReadWrite`. Put the application (client) id and the directory (tenant) id — or `common`
for a multi-tenant registration — in Settings → Publishing and click *Sign in*: a code appears,
the browser opens Microsoft's device-login page, you enter the code and sign in. `Files.ReadWrite`
covers your own OneDrive only and is a permission a user can normally consent to themselves.
Folders other people shared with you, and team (SharePoint) libraries, need `Files.ReadWrite.All`
instead, which many tenants make an admin approve: add that permission to the registration too
(an admin grants consent on the same page), switch on *Shared and team folders* in Settings, and
sign in again. Tokens are kept in `onedrive-tokens.bin` in the data directory, encrypted with the
OS keychain; *Sign out* deletes them.

The page or file can also exist first: create it at the provider, then paste its URL into the
"link to … that already exists" box in the same dialog (Outline also takes the page id; OneDrive
also takes a sharing link or a path like `/Documents/notes.md`). Linking pushes nothing — the row shows
"linked, not pushed yet" and the next **Update** sends the content, so a page you started
filling in at the provider keeps what it has until you choose. The list of collections has a
reload button for one you added a moment ago.

Folia remembers where each artifact went, so the same artifact is never published twice by
accident. Under the artifact a row per destination shows when it was last pushed, opens the
remote page, and lights up **Update** as soon as the local content differs from what was
pushed. Every push also re-reads the page's title and collection, and the row's reload icon does
that on its own if you renamed or moved the page in Outline. One artifact can go to several
places. The × on a row forgets the link; the remote page stays. Links are local to this computer — they are neither shared nor synced, because the
destination and the token behind it are yours, not the chat's.

### Working with others (optional)

Everything above works with no account and no network beyond the model. Connecting to a
collaboration server is opt-in and adds sharing and real-time collaboration on top:

1. In Settings → Collaboration server, enter the server URL and click Sign in. Your browser opens
   the server's sign-in page; once you are in, the app picks up the session and shows your name.
2. In any chat, click **Share**. If Default share with is set (in Settings or on the topic) the
   chat is shared with those people or groups immediately; otherwise, or with the `…` button, a
   picker asks who gets access and with which role.
3. Everyone you shared with sees the chat under "Shared with me" in their sidebar, with history,
   artifacts and images. From then on prompts, streaming replies, artifact edits, title and tag
   changes flow both ways live. Turns are independent, so two people can prompt at the same time.

Roles: the person who shares owns the chat and controls access. **Members** can prompt and edit
artifacts, **viewers** can only read. The "Shared" badge opens the access list to add, change or
revoke grants, or to stop sharing altogether (others lose access, you keep your copy). You can
share with someone who has no account yet by typing their email; the grant is pending until they
sign in.

Models still run on each participant's own machine with their own Claude login: the client that
sends a prompt runs the turn and streams the reply through the server to everyone else. The
server holds the chat log and images so latecomers and reconnecting clients can catch up; nothing
is sent for chats you have not shared.

Your local copy is always yours. Signing out, changing the server or losing access stops syncing
but never deletes a chat. Running a server, accounts, single sign-on and administration are
covered under "Sharing chats" below.

### Where your data lives

Everything the app stores is under one directory, so backing up or moving Folia means copying
one folder while the app is closed:

| Platform | Data directory |
|---|---|
| macOS | `~/Library/Application Support/folia/data/` |
| Windows | `%APPDATA%\folia\data\` |
| Linux | `~/.config/folia/data/` |

Set `AI_CHAT_DATA_DIR` to run with a different directory (for example a second instance to test
sharing with yourself).

```
data/
  app.db                        SQLite: topics, chats, messages, tags, artifact index, bookmarks
  settings.json                 Settings (search, server URL, assistant options, reading key)
  server-session.bin            Collaboration server session token, encrypted with the OS keychain
  chats/<chatId>/
    artifacts/<name>.md         Artifacts, one markdown file each
    attachments/                Images you attached to messages
  typesense/
    bin/                        Downloaded search engine binary
    data/, logs/                Search index and logs (rebuildable with "Reindex everything")
```

`app.db` is the source of truth for chats and messages; artifact content lives only in the `.md`
files, with `app.db` holding the index row. Editing an artifact file outside the app is picked up
the next time it is read, but the search index and any shared copies only update through the app.

The Claude Agent SDK keeps its own session transcripts under `~/.claude/projects/`, keyed by the
chat's directory, so a chat can resume with full context. If that transcript is missing the app
rebuilds the context from its own message history, so it is safe to delete. The Claude login
itself belongs to Claude Code, not Folia.

Nothing leaves your machine except model requests (through your Claude login), web searches when
web access is on, the one-time Typesense download, and the chats you explicitly share.

### Keyboard shortcuts

| Keys | Action |
|---|---|
| Enter / Shift+Enter | Send / newline in the composer |
| `/` at the start of the composer | Slash commands |
| Cmd+K (Ctrl+K) | Search |
| Cmd+F (Ctrl+F) | Find on this page (chat, artifact panel or reading mode) |
| Esc | Leave reading mode, close find or search |
| ← / → | Previous / next bookmark in reading mode |
| ↑ / ↓ , Enter | Move through and open search results or commands |
| Your reading key | Toggle reading mode (Settings → Reading mode) |

## Web access

Settings has an "Assistant" section with a Web access toggle, on by default. When on, the
assistant can use the Agent SDK's built-in WebSearch and WebFetch tools. Searches and fetched
pages are shown under the reply while it streams and as chips afterwards. The turn's system
prompt tells the model to cite sources.

## Images

Paste, drop, or attach images in the composer (up to 8 per message). Large images are downscaled
in the renderer to 2000px on the long edge before sending. Files are stored under
`chats/<chatId>/attachments/` and served to the UI through the `attachment://` protocol. Images
are sent to the model as image content blocks and stay in the session context on later turns.

## Slash commands

Type `/` in the composer to see commands.

- `/claude-import <text>` – imports a session from the local Claude Code session catalog
  (`~/.claude/projects`) as a new chat in the current topic. Every word you type must match the
  session title, first prompt, working directory or session id; the whole catalog is searched and
  the 30 newest matches are shown. The transcript is collapsed into
  user/assistant turns with one-line notes for tool calls. The session is forked so continuing the
  chat resumes the fork with full context and never writes to the original session. Imported chats
  get a `claude-code` tag; the session id, working directory and branch are stored as chat
  metadata and are searchable.

## How search works (Typesense)

Full-text search is not built into the app itself. When you enable it, Folia runs a private copy
of [Typesense](https://typesense.org), an open-source search server, next to the app and talks to
it over HTTP on localhost. Nothing about your chats leaves the machine.

**Lifecycle.** The version is pinned in `src/main/search/typesense-binary.ts` (30.2 today). The
first time you enable search, or click Download in Settings → Search and indexing, the app
fetches the official build for your platform from `dl.typesense.org` into `data/typesense/bin/`
and unpacks it with `tar`. From then on the app starts the server on launch, bound to
`127.0.0.1` on the configured port (8108 by default, change it if something else uses it), with
CORS off and a random API key that was generated on first run and lives in `settings.json`. It
stops the server on quit. The process id is written to `data/typesense/typesense.pid`, so a
server left behind by a crash or force quit is adopted on the next start and stopped properly
later. If some other Typesense is already listening on the port, the app uses it when it accepts
the app's key and reports an error when it does not. The dot next to "Search" in the sidebar and
the status row in Settings show the state.

**Index.** There is one collection, named `documents_v<n>`, with one document per completed
message and one per artifact. Each document carries the text, the chat title, the topic, the
chat's own tags plus the tags inherited from its topic, the message role or artifact name, chat
metadata flattened to text, and a timestamp. Because tags and topic are copied onto every
document, editing tags, moving a chat between topics or editing topic tags reindexes that chat.
Indexing is driven from the app's write paths (a reply completing, an artifact being written or
deleted, a chat or topic changing) through a queue in the main process, and chats that arrive
through sharing are indexed the same way. When the collection schema changes the version suffix
is bumped, the old collection is dropped and everything is reindexed automatically on the next
start. "Reindex everything" does the same on demand and is the fix for any gap you suspect.

**Queries.** A search asks Typesense for matches across message and artifact content, chat
title, artifact name and metadata, weighted in that order, with one typo per word allowed, prefix
matching on the last word, tag facets for the chips, and results sorted by text match and then by
date. Filters are Typesense filters on the kind and tag fields. The syntax users can type is in
the user guide above.

**On disk.** `data/typesense/` holds the binary (`bin/`), the index (`data/`), logs and the pid
file. The index is derived data: the SQLite database and the artifact files are the source of
truth, and you can delete `data/typesense/data/` at any time and reindex. It is never backed up
by sharing and never sent to a server.

### Windows

Typesense does not publish a native Windows build (the project recommends Docker or WSL there),
so on Windows the Download button fails with "No Typesense build for win32/x64" and search stays
off. Everything else works: the sidebar filter still matches titles and tags, it is only
full-text search over message and artifact content that is missing. The plan for a proper
Windows answer, and for hiding the section there until it exists, is in
`docs/plans/packaging.md`; a "Docker" runtime is a placeholder in Settings and not implemented.

If you want search on Windows now, the app's habit of adopting a server that already listens on
its port can be used. This is untested and not a supported configuration:

1. Run Typesense 30.2 yourself, in Docker Desktop or in WSL, listening on `127.0.0.1:8108` with
   `--api-key` set to the `search.apiKey` value from `%APPDATA%\folia\data\settings.json` and its
   own data directory. For Docker:

   ```powershell
   docker run -d --name folia-typesense -p 127.0.0.1:8108:8108 -v folia-typesense:/data `
     typesense/typesense:30.2 --data-dir /data --api-key <key from settings.json>
   ```

2. Create an empty file at `%APPDATA%\folia\data\typesense\bin\typesense-server-30.2`. The app
   only checks that this file exists before trying the port; it never runs it when a healthy
   server is already there.
3. Enable search in Settings and click "Reindex everything".

Keep the container running while the app is open; the app will not start or stop it for you.

## Sharing chats (prototype)

The app stays local-first. A chat can be published to a sync server so other clients can see it
and take part. Models keep running on each person's machine: the client that sends a prompt runs
the turn and streams the reply to the server, which fans it out to everyone else.

```sh
docker compose up -d            # local Postgres 17 for the server (volume ai-chat-db)
pnpm server                     # starts packages/server on http://localhost:8787 (blobs in packages/server/data)
```

The server keeps its event log in Postgres and connects to the compose database by default;
set `DATABASE_URL` (or `databaseUrl` in `config.yml`) for anything else. Migrations under `packages/server/drizzle/` are applied on
startup. If you ran the server before it used Postgres, move the old `log.db` once with
`pnpm --filter @ai-chat-tool/server db:import-sqlite`.

Then in Settings, set the server URL and choose Sign in. The app opens the server's sign-in page in
your browser; once you are signed in there, the app picks up a session token and stores it encrypted
with the OS keychain (never in `settings.json`).

"Share" in a chat header uploads the chat's history and artifacts, subscribes to changes, and grants
access to the people and groups you pick. Whoever shares a chat owns it; members can prompt and edit
artifacts, viewers only read. Set **Default share with** in Settings and Share becomes one click,
with a toast naming who got it and a link to change that. The `…` button next to Share always opens
the picker. Once shared, the "Shared" badge opens the access list where the owner can add, change or
revoke grants. You can also type an email address that has no account yet: the grant waits, marked
pending, and turns into a real grant the moment that person signs in through any provider. "Stop
sharing" in that dialog unpublishes the chat: everyone else loses access, you keep your copy, and
sharing it again later reopens the same log on the server instead of re-uploading. Chats other
people shared with you appear under "Shared with me" in the sidebar. When your access is revoked
the local copy stays but stops syncing.

Sharing state belongs to one server and one account. Changing the server URL, signing out, signing in
as someone else, or having the session revoked clears every "shared" badge, owner and grant copy, and
the default share lists; the chats themselves stay. Signing back in re-marks exactly the chats that
server lists for that account, and sharing a chat again asks the server whether it already holds the
log (reopen) or not (upload). The server sends a stable instance id that changes when its database is
wiped, so a wipe is treated like a server change too. "Forget this server" in Settings is the
breakglass for a server that is gone: it clears the URL, session, badges and default lists at once.

Sharing changes are events in the chat's log like everything else, so every participant sees who
has access; the server materialises them into an access table it enforces on every read and write.
Server admins see every chat. Groups are created and populated by admins, either in the app (a
"Server administration" section appears in Settings for admins: people, roles, invite links, groups),
in the browser at `<publicUrl>/admin` (same providers to sign in, a cookie scoped to `/admin`, plain
forms; also shows every shared chat with its owner and grants, and lets an admin hand a chat over),
or with `admin groups …` below; the built-in `everyone` group contains every user. Chats shared before ownership existed are
readable by everyone; an admin can claim them (`POST /chats/:id/owner`).

### Server accounts

Without a `config.yml` the server runs with development defaults: email and password sign-in with
open self-signup on `http://localhost`. The first person to sign in becomes the server admin; everyone
after that is a regular user. For anything beyond your own machine copy
`packages/server/config.example.yml` to `packages/server/config.yml` (or point `CONFIG` at it), set
`publicUrl` (https, with TLS terminated in front of the server), turn self-signup off, and create
accounts with the admin CLI or invite links.

Every setting can also come from the environment, which wins over the file: `AI_CHAT_PUBLIC_URL`,
`AI_CHAT_AUTH__PROVIDERS__MICROSOFT__CLIENT_SECRET` and so on (`__` separates path segments; the
header of `config.example.yml` has the rules). `PORT` and `DATABASE_URL` work without the prefix. A
container can therefore run without a file at all; as soon as any `AI_CHAT_*` variable other than
port, data dir or database URL is set, the development defaults no longer apply and a sign-in
provider must be enabled explicitly. `drizzle-kit` (`db:generate`) runs outside the server and reads
only `DATABASE_URL`. To see what the server will actually use:

```sh
pnpm --filter @ai-chat-tool/server admin config      # effective configuration, secrets masked
```

Admin CLI:

```sh
pnpm --filter @ai-chat-tool/server admin users list
pnpm --filter @ai-chat-tool/server admin users add alice@example.com --name Alice   # prompts for a password
pnpm --filter @ai-chat-tool/server admin invites create bob@example.com             # prints a one-time link
pnpm --filter @ai-chat-tool/server admin users promote bob@example.com
pnpm --filter @ai-chat-tool/server admin groups create "Team A"
pnpm --filter @ai-chat-tool/server admin groups add "Team A" bob@example.com
```

Passwords are hashed with scrypt. Session tokens are random, stored hashed on the server, expire
after 30 days of inactivity, and can be revoked per device. The WebSocket sends the token as its
first frame, so nothing sensitive travels in URLs and the server works behind any reverse proxy. A
`dev` provider (any name, no secret) exists for local testing and is off unless enabled in config.

### Passwordless sign-in

The `email` provider sends a one-time sign-in link (nodemailer over SMTP; `transport: log` prints
the link to the server log for development). People in `allowedDomains` get an account on first
use; the page shows the same "check your inbox" message whether or not an address is known, and each
address gets at most three links per quarter hour.

### Single sign-on

Any OpenID Connect issuer works through the `oidc` provider kind (authorization code with PKCE; the
client secret never leaves the server). `microsoft` and `auth0` are presets that only need the
tenant id or Auth0 domain plus client id and secret; `config.example.yml` shows all three, and the
redirect URI to register is `<publicUrl>/auth/callback/<provider id>`. People whose email domain is in
`allowedDomains` get an account on first sign-in; everyone else needs an existing account or invite.
Several providers can be enabled at once and the login page offers all of them; one person can sign
in through any of them and stays one account, matched by email.

If you already run an authenticating reverse proxy (oauth2-proxy, Authelia, Pomerium, Cloudflare
Access), enable the `proxy` provider and put only `<publicUrl>/auth/login/*/proxy/start` behind it.
The server reads the proxy's identity headers there and issues its own session token; the API and
the WebSocket stay reachable directly with that token, so the proxy never has to pass WebSocket
traffic or app requests.

How it works: every shared chat is an append-only event log on the server with per-chat sequence
numbers (`packages/protocol/src/sync.ts`). Turns are independent units (prompt + reply) ordered by
when the server received the prompt, so two people can prompt concurrently; a reply backfills under
its own prompt. Streaming deltas are relayed but never stored. Images travel through a
content-addressed blob store. After another client completes a turn, this client rebuilds model
context from history on its next prompt instead of resuming its own SDK session.

To try it alone, run a second instance with its own data directory:

```sh
pnpm build && AI_CHAT_DATA_DIR=$HOME/tmp/ai-chat-second pnpm exec electron .
```

## Architecture

The repository is a pnpm workspace: the desktop app at the root, `packages/protocol` (domain
model and wire protocol, imported by both sides) and `packages/server` (sync server).

```
packages/protocol/src/     domain model, IPC contract, sync wire protocol
packages/server/src/       sync server: event log (Postgres via Drizzle), blob store, WebSocket fan-out
packages/server/src/auth/  users, groups, sessions, sign-in providers, login pages, admin routes; cli.ts is the admin CLI
packages/server/src/access.ts  chat owners and grants: who may list, read, write and share
packages/server/src/admin/ui.ts  browser admin pages at /admin (cookie session, server-rendered forms)
packages/server/drizzle/   generated SQL migrations (pnpm --filter @ai-chat-tool/server db:generate)
src/main/
  db/                      better-sqlite3, migrations in code
  repos/                   topics, chats, messages, tags, artifacts
  ai/provider.ts           ChatProvider interface (multi-provider seam)
  ai/claude-agent.ts       Claude Agent SDK implementation + artifact MCP tools
  ai/tasks.ts              title generation, summarization
  ai/claude-sessions.ts    Claude Code session catalog listing + import
  settings.ts              settings.json store
  search/service.ts        Typesense lifecycle + indexing queue (no-op when disabled)
  search/typesense-*.ts    binary download, process manager, client wrapper
  search/documents.ts      builds index documents from chats, messages, artifacts
  sync/service.ts          publishes local changes to shared chats, applies remote events, browser sign-in
  sync/client.ts           HTTP + WebSocket client with reconnect and session token
  auth/token-store.ts      server session token, encrypted with safeStorage
  ipc.ts                   ipcMain handlers, streaming events to renderer
src/preload/               contextBridge: window.api, window.events
src/renderer/src/          React UI, zustand store
```

The renderer only talks to `window.api` (request/response) and `window.events` (push).
Moving to client/server means replacing the preload implementation of that same contract
with HTTP + WebSocket calls.
