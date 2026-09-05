// Server-rendered pages for the browser side of sign-in. Plain HTML, no framework.

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const CSS = `
  :root { color-scheme: light dark; }
  body { margin: 0; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; background: #f5f5f4; color: #1c1917; display: flex; min-height: 100vh; align-items: center; justify-content: center; }
  main { width: min(420px, 92vw); }
  h1 { font-size: 20px; margin: 0 0 16px; }
  h2 { font-size: 16px; margin: 0 0 12px; }
  .card { background: #fff; border: 1px solid #e7e5e4; border-radius: 10px; padding: 20px 22px; margin-bottom: 14px; }
  label { display: block; font-size: 13px; margin: 10px 0 4px; }
  input { display: block; width: 100%; box-sizing: border-box; font: inherit; padding: 8px 10px; border: 1px solid #d6d3d1; border-radius: 6px; margin-top: 4px; background: #fff; color: inherit; }
  button { margin-top: 16px; font: inherit; font-weight: 600; padding: 9px 14px; border: 0; border-radius: 6px; background: #b45309; color: #fff; cursor: pointer; width: 100%; }
  .error { color: #b91c1c; font-size: 13px; margin: 0 0 8px; }
  a.button { display: block; text-align: center; text-decoration: none; margin-top: 0; font-weight: 600; padding: 9px 14px; border-radius: 6px; background: #b45309; color: #fff; }
  .or { text-align: center; font-size: 12px; opacity: .6; margin: 0 0 14px; }
  .hint, .alt { font-size: 13px; opacity: .75; margin: 8px 0 0; }
  .ok { text-align: center; }
  .ok .check { font-size: 40px; }
  code { font-size: 13px; }
  @media (prefers-color-scheme: dark) {
    body { background: #1c1917; color: #f5f5f4; }
    .card { background: #292524; border-color: #44403c; }
    input { background: #1c1917; border-color: #57534e; }
    .error { color: #f87171; }
  }
`

export function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`
}

export function loginPage(clientName: string, sections: string[]): string {
  return page(
    'Sign in',
    `<h1>Sign in to AI Chat Tool</h1>
     <p class="hint" style="margin:0 0 14px">Signing in <strong>${escapeHtml(clientName)}</strong>. Close this tab if you did not start this from the app.</p>
     ${sections.join('\n')}`
  )
}

export function donePage(name: string): string {
  return page(
    'Signed in',
    `<div class="card ok"><div class="check">✓</div><h2>Signed in as ${escapeHtml(name)}</h2><p class="hint">You can close this tab and return to the app.</p></div>`
  )
}

export function messagePage(title: string, message: string): string {
  return page(title, `<div class="card"><h2>${escapeHtml(title)}</h2><p class="hint">${escapeHtml(message)}</p></div>`)
}

export function invitePage(inviteId: string, email: string, values: Record<string, string>, error: string | null): string {
  return page(
    'Create your account',
    `<h1>Create your account</h1>
     <form method="post" action="/invite/${inviteId}" class="card">
       ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
       <label>Email <input type="email" value="${escapeHtml(email)}" disabled></label>
       <label>Name <input name="name" type="text" required autofocus value="${escapeHtml(values.name ?? '')}"></label>
       <label>Password <input name="password" type="password" required minlength="8"></label>
       <button type="submit">Create account</button>
       <p class="hint">Afterwards, open the app and choose Sign in.</p>
     </form>`
  )
}
