// MPlay3r Tagger UI. Talks to the Python side over /m/api (JSON) and /m/events (SSE).

const TOKEN = new URLSearchParams(location.search).get('t') || ''
const $ = (s, el = document) => el.querySelector(s)
const $$ = (s, el = document) => [...el.querySelectorAll(s)]
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const media = (u) => (u ? u : '')

const api = new Proxy({}, {
  get: (_, name) => async (...args) => {
    const r = await fetch(`/m/api/${name}?t=${TOKEN}`, { method: 'POST', body: JSON.stringify(args) })
    const j = await r.json()
    if (!j.ok) throw new Error(j.error || 'Request failed')
    return j.result
  }
})

const S = {
  folders: new Map(),
  fields: [],
  labels: {},
  settings: null,
  sel: new Set(),           // selected track ids
  selNodes: new Set(),      // selected node ids (folders / album groups) for highlighting
  anchor: null,
  openFiles: new Set(),
  openAlbums: new Set(),
  filterFiles: '',
  filterAlbums: '',
  editing: null,
  queue: { pending: 0, running: 0, items: [] },
  status: '',
  tab: 'tagger',
  slsk: { status: 'offline', text: '', username: '' },
  hasPassword: false,
  want: 'flac',
  mode: 'song',
  completeOnly: true,
  openFolders: new Set(),
  resultLimit: 200,
  ticket: null,
  results: null,
  showAll: false,
  downloads: [],
  bestState: null,
  defaultDownloadDir: '',
  previewing: null,
  showUnchanged: false
}

const CONFIDENT = 0.65
const MAIN_FIELDS = ['title', 'artist', 'album', 'albumArtist', 'track', 'trackTotal', 'disc', 'discTotal', 'year', 'originalYear', 'genre', 'bpm', 'label', 'isrc', 'comment', 'mood', 'mbTrackId', 'mbAlbumId', 'mbReleaseGroupId']

// ------------------------------------------------------------------ helpers
const fmtDur = (s) => { s = Math.round(s || 0); return s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '' }
const fmtSize = (b) => b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`
const fmtSpeed = (b) => b > 0 ? `${fmtSize(b)}/s` : ''
const eff = (t) => { const o = { ...t.current }; for (const k of t.accepted) o[k] = t.proposed[k]; return o }
const confColor = (c) => `hsl(${Math.max(0, Math.min(1, (c - 0.5) / 0.5)) * 130}, 70%, 60%)`
const isRight = (t) => !t.error && t.confidence >= CONFIDENT
const allTracks = () => [...S.folders.values()].flatMap((f) => f.tracks.map((t) => ({ f, t })))
const trackById = (id) => { for (const f of S.folders.values()) for (const t of f.tracks) if (t.id === id) return { f, t }; return null }

function toast (text, level = 'info') {
  const el = document.createElement('div')
  el.className = `toast ${level}`
  el.textContent = text
  $('#toasts').append(el)
  setTimeout(() => el.remove(), level === 'error' ? 7000 : 4000)
}

async function call (name, ...args) {
  try { return await api[name](...args) } catch (e) { toast(e.message, 'error'); throw e }
}

let renderQueued = false
function render () {
  if (renderQueued) return
  renderQueued = true
  requestAnimationFrame(() => {
    renderQueued = false
    renderTrees()
    renderDetails()
    renderStatus()
  })
}

// ------------------------------------------------------------------ parts / badges
const PART_NAMES = { tags: 'T · Tags', cover: 'C · Cover', lyrics: 'L · Lyrics', rename: 'R · Rename / move' }
function partsHtml (t) {
  if (t.error) return '<span class="badge" style="color:var(--bad)">error</span>'
  const p = new Set(t.pending)
  const saved = t.savedAt && !p.size
  return `<span class="parts">${[['t', 'tags', 'T'], ['c', 'cover', 'C'], ['l', 'lyrics', 'L'], ['r', 'rename', 'R']].map(([c, k, l]) =>
    `<span class="part ${c} ${p.has(k) ? 'on' : ''} ${saved ? 'saved' : ''}" title="${PART_NAMES[k]}: ${p.has(k) ? 'will change on save' : saved ? 'saved' : 'no change'}">${saved && c === 'r' ? '✓' : l}</span>`).join('')}</span>`
}
function partsTitle (t) {
  if (!t.pending.length) return t.savedAt ? 'Saved, nothing left to change' : 'No changes'
  return 'Will change: ' + t.pending.join(', ')
}
function foldParts (tracks) {
  const fake = { pending: [...new Set(tracks.flatMap((t) => t.pending))], savedAt: tracks.length && tracks.every((t) => t.savedAt), error: '' }
  return partsHtml(fake)
}
function confHtml (c) {
  if (!c) return ''
  return `<span class="conf" title="Match ${Math.round(c * 100)}%"><i style="width:${Math.round(c * 100)}%;background:${confColor(c)}"></i></span>`
}
function statusBadge (f) {
  if (f.busy && f.status === 'saving') return '<span class="badge busy">saving</span>'
  if (f.busy) return '<span class="badge busy">looking up</span>'
  if (f.queued) return '<span class="badge">queued</span>'
  if (f.status === 'unmatched') return '<span class="badge" style="color:var(--mid)">no match</span>'
  if (f.status === 'error') return `<span class="badge" style="color:var(--bad)" title="${esc(f.note)}">error</span>`
  return ''
}

// ------------------------------------------------------------------ trees
function buildModel () {
  const files = []
  const albums = []
  const groups = new Map()
  const ff = S.filterFiles.toLowerCase()
  const fa = S.filterAlbums.toLowerCase()
  const folders = [...S.folders.values()].sort((a, b) => (a.origin === 'soulseek') === (b.origin === 'soulseek') ? a.name.localeCompare(b.name) : a.origin === 'soulseek' ? -1 : 1)
  for (const f of folders) {
    const left = f.tracks.filter((t) => !isRight(t))
    if (left.length) {
      const shown = ff ? left.filter((t) => (t.fileName + ' ' + f.name).toLowerCase().includes(ff)) : left
      if (shown.length) files.push({ id: 'f:' + f.id, folder: f, tracks: shown, all: left })
    }
    const right = f.tracks.filter(isRight)
    if (!right.length) continue
    if (f.release) {
      const inRel = right.filter((t) => t.releaseIndex >= 0)
      const loose = right.filter((t) => t.releaseIndex < 0)
      if (inRel.length) albums.push({ id: 'a:' + f.id, kind: 'release', folder: f, tracks: inRel })
      for (const t of loose) addGroup(groups, f, t)
    } else {
      for (const t of right) addGroup(groups, f, t)
    }
  }
  for (const g of groups.values()) {
    g.tracks.sort((a, b) => (+eff(a.t).disc || 1) - (+eff(b.t).disc || 1) || (+eff(a.t).track || 999) - (+eff(b.t).track || 999))
    albums.push(g)
  }
  albums.sort((a, b) => albumTitle(a).localeCompare(albumTitle(b)))
  const albumsShown = fa ? albums.filter((a) => (albumTitle(a) + ' ' + albumArtist(a)).toLowerCase().includes(fa)) : albums
  return { files, albums: albumsShown, albumsTotal: albums.length }
}
function addGroup (groups, f, t) {
  const e = eff(t)
  const artist = e.albumArtist || e.artist || 'Unknown artist'
  const key = (artist + ' | ' + (e.album || '')).toLowerCase()
  if (!groups.has(key)) groups.set(key, { id: 'g:' + key, kind: 'group', artist, album: e.album || 'Singles', year: (e.year || '').slice(0, 4), tracks: [] })
  groups.get(key).tracks.push({ f, t })
}
const albumTitle = (a) => a.kind === 'release' ? a.folder.release.title : a.album
const albumArtist = (a) => a.kind === 'release' ? a.folder.release.artist : a.artist
const nodeTracks = (a) => a.kind === 'release' ? a.tracks : a.tracks.map((x) => x.t)

function coverFor (tracks) {
  for (const t of tracks) if (t.useCover && t.proposedCover) return t.proposedCover.url
  for (const t of tracks) if (t.embeddedCover) return t.embeddedCover
  for (const t of tracks) if (t.proposedCover) return t.proposedCover.url
  return null
}

let MODEL = { files: [], albums: [] }
function renderTrees () {
  MODEL = buildModel()
  const ft = $('#files-tree')
  const at = $('#albums-tree')
  const fs = ft.scrollTop
  const as = at.scrollTop
  const nFiles = MODEL.files.reduce((n, g) => n + g.all.length, 0)
  $('#files-count').textContent = nFiles ? `${nFiles} file${nFiles === 1 ? '' : 's'}` : ''
  $('#albums-count').textContent = MODEL.albumsTotal ? `${MODEL.albumsTotal} album${MODEL.albumsTotal === 1 ? '' : 's'}` : ''

  if (!S.folders.size) {
    ft.innerHTML = `<div class="empty drop-hint"><b>Drop folders or files here</b><br>or use <b>＋ Folder</b> (Ctrl+O).<br><br>Then <b>⌕ Lookup</b> matches them online,<br>they move to <b>Albums</b>, and <b>⤓ Save</b> writes the changes.</div>`
  } else if (!MODEL.files.length) {
    ft.innerHTML = '<div class="empty">Every file is matched.</div>'
  } else {
    ft.innerHTML = MODEL.files.map((g) => {
      const f = g.folder
      const open = S.openFiles.has(g.id)
      const sel = S.selNodes.has(g.id)
      const head = `<div class="row group ${sel ? 'sel' : ''}" data-node="${esc(g.id)}" data-folder="${esc(f.id)}">
        <span class="tw ${open ? 'open' : ''}" data-toggle="files">▶</span>
        <span class="ico">${f.origin === 'soulseek' ? '⇣' : '▤'}</span>
        <span class="name" title="${esc(f.folder)}">${esc(f.origin === 'soulseek' ? 'Soulseek · ' + f.name : f.name)}</span>
        <span class="sub">${g.all.length}</span><span class="grow"></span>${statusBadge(f)}${foldParts(g.all)}</div>`
      if (!open) return head
      return head + g.tracks.map((t) => trackRow(t, 1, true)).join('')
    }).join('')
  }

  if (!MODEL.albums.length) {
    at.innerHTML = S.folders.size ? '<div class="empty">Matched albums show up here.<br>Select files and press <b>⌕ Lookup</b>, or right-click a folder to pick a release yourself.</div>' : ''
  } else {
    at.innerHTML = MODEL.albums.map((a) => {
      const tracks = nodeTracks(a)
      const open = S.openAlbums.has(a.id)
      const sel = S.selNodes.has(a.id)
      const cov = coverFor(tracks)
      let sub
      if (a.kind === 'release') {
        const r = a.folder.release
        sub = `${esc(r.artist)}${r.year ? ' · ' + esc(r.year) : ''} · ${tracks.length}/${r.trackCount}`
      } else {
        sub = `${esc(a.artist)}${a.year ? ' · ' + esc(a.year) : ''} · ${tracks.length} track${tracks.length === 1 ? '' : 's'}`
      }
      const conf = a.kind === 'release' ? a.folder.releaseConfidence : tracks.reduce((s, t) => s + t.confidence, 0) / tracks.length
      const src = a.kind === 'release' ? a.folder.release.source : [...new Set(tracks.map((t) => t.source))].join('/')
      const busy = a.kind === 'release' ? statusBadge(a.folder) : ''
      const head = `<div class="row group album ${sel ? 'sel' : ''}" data-node="${esc(a.id)}" ${a.kind === 'release' ? `data-folder="${esc(a.folder.id)}"` : ''}>
        <span class="tw ${open ? 'open' : ''}" data-toggle="albums">▶</span>
        ${cov ? `<img class="thumb" src="${esc(media(cov))}" loading="lazy">` : '<span class="thumb ph">♪</span>'}
        <span class="album-title"><span class="t">${esc(albumTitle(a))}</span><span class="a">${sub}</span></span>
        <span class="grow"></span>${busy}<span class="badge src-${esc(src)}">${esc(src)}</span>${confHtml(conf)}${foldParts(tracks)}</div>`
      if (!open) return head
      if (a.kind === 'release') {
        const r = a.folder.release
        const byIdx = new Map(a.tracks.map((t) => [t.releaseIndex, t]))
        const multi = r.tracks.some((x) => x.disc > 1)
        return head + r.tracks.map((rt, i) => {
          const t = byIdx.get(i)
          const num = multi ? `${rt.disc}-${rt.number}` : rt.number
          if (!t) return `<div class="row missing" style="--indent:1"><span class="tw"></span><span class="num">${num}</span><span class="name">${esc(rt.title)}</span><span class="grow"></span><span class="dur">${fmtDur(rt.duration)}</span><span class="parts" style="width:77px"></span></div>`
          const sel2 = S.sel.has(t.id)
          return `<div class="row ${sel2 ? 'sel' : ''}" style="--indent:1" data-track="${esc(t.id)}">
            <span class="tw"></span><span class="num">${num}</span><span class="name">${esc(rt.title)}</span>
            <span class="grow"></span><span class="file" title="${esc(t.path)}">${esc(t.fileName)}</span>
            <span class="dur">${fmtDur(rt.duration)}</span>${confHtml(t.confidence)}${partsHtml(t)}</div>`
        }).join('')
      }
      return head + a.tracks.map(({ t }) => trackRow(t, 1, false)).join('')
    }).join('')
  }
  ft.scrollTop = fs
  at.scrollTop = as
}

function trackRow (t, indent, leftSide) {
  const e = eff(t)
  const sel = S.sel.has(t.id)
  const label = leftSide ? t.fileName : (e.title || t.fileName)
  const num = !leftSide && e.track ? e.track : ''
  const fmt = t.format === 'FLAC' ? 'flac' : t.format === 'MP3' ? 'mp3' : ''
  return `<div class="row ${sel ? 'sel' : ''} ${t.error ? 'err' : ''}" style="--indent:${indent}" data-track="${esc(t.id)}" title="${esc(t.error || t.path)}">
    <span class="tw"></span>${leftSide ? `<span class="ico">♪</span>` : `<span class="num">${esc(num)}</span>`}
    <span class="name">${esc(label)}</span>
    ${!leftSide && e.artist ? `<span class="sub">${esc(e.artist)}</span>` : ''}
    <span class="grow"></span>
    ${t.origin === 'soulseek' && leftSide ? '<span class="badge slsk">slsk</span>' : ''}
    <span class="badge ${fmt}">${esc(t.format)}</span>
    <span class="dur">${fmtDur(t.duration)}</span>${leftSide ? '' : confHtml(t.confidence)}${partsHtml(t)}</div>`
}

// selection ---------------------------------------------------------------
function visibleTrackOrder (tree) {
  return $$('[data-track]', tree).map((el) => el.dataset.track)
}
function nodeTrackIds (nodeId) {
  const g = MODEL.files.find((x) => x.id === nodeId)
  if (g) return g.all.map((t) => t.id)
  const a = MODEL.albums.find((x) => x.id === nodeId)
  if (a) return nodeTracks(a).map((t) => t.id)
  return []
}
function onTreeClick (ev) {
  const tree = ev.currentTarget
  const tog = ev.target.closest('[data-toggle]')
  const row = ev.target.closest('.row')
  if (!row) { if (!ev.ctrlKey) { S.sel.clear(); S.selNodes.clear(); render() } return }
  if (tog) {
    const id = row.dataset.node
    if (tog.dataset.toggle === 'files') S.openFiles.has(id) ? S.openFiles.delete(id) : S.openFiles.add(id)
    else S.openAlbums.has(id) ? S.openAlbums.delete(id) : S.openAlbums.add(id)
    render()
    return
  }
  const multi = ev.ctrlKey || ev.metaKey
  if (!multi && !ev.shiftKey) { S.sel.clear(); S.selNodes.clear() }
  if (row.dataset.node) {
    const ids = nodeTrackIds(row.dataset.node)
    const on = !(multi && S.selNodes.has(row.dataset.node))
    if (on) { S.selNodes.add(row.dataset.node); ids.forEach((i) => S.sel.add(i)) } else { S.selNodes.delete(row.dataset.node); ids.forEach((i) => S.sel.delete(i)) }
  } else if (row.dataset.track) {
    const id = row.dataset.track
    if (ev.shiftKey && S.anchor) {
      const order = visibleTrackOrder(tree)
      const a = order.indexOf(S.anchor)
      const b = order.indexOf(id)
      if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) S.sel.add(order[i])
    } else if (multi && S.sel.has(id)) S.sel.delete(id)
    else S.sel.add(id)
    S.anchor = id
  }
  S.editing = null
  render()
}
function onTreeDbl (ev) {
  const row = ev.target.closest('.row')
  if (!row || ev.target.closest('[data-toggle]')) return
  if (row.dataset.node) {
    const id = row.dataset.node
    const set = ev.currentTarget.id === 'albums-tree' ? S.openAlbums : S.openFiles
    set.has(id) ? set.delete(id) : set.add(id)
    render()
  } else if (row.dataset.track) {
    togglePreview(row.dataset.track)
  }
}
function selection () {
  const tracks = [...S.sel].map(trackById).filter(Boolean)
  const folderIds = [...new Set(tracks.map((x) => x.f.id))]
  const whole = folderIds.filter((fid) => {
    const f = S.folders.get(fid)
    return f.tracks.every((t) => S.sel.has(t.id))
  })
  return { tracks, folderIds, whole }
}

// ------------------------------------------------------------------ details
function renderDetails () {
  const d = $('#details')
  const { tracks } = selection()
  if (!tracks.length) {
    d.innerHTML = `<div class="dcard" style="grid-column:1/-1"><div class="empty">Select files or an album to see what Save will change.<br><span class="faint">Each tag shows what’s in the file now and what it will be after you save. Tick or untick a change to decide, or double-click a value to type your own. Double-click a track to hear it.</span></div></div>`
    return
  }
  const ts = tracks.map((x) => x.t)
  const first = ts[0]
  const many = ts.length > 1
  const same = (fn) => { const v = fn(ts[0]); return ts.every((t) => fn(t) === v) ? { v, mixed: false } : { v: '', mixed: true } }
  const val = (x) => x.mixed ? '<span class="mixed">different per file</span>' : x.v ? esc(x.v) : '<span class="nil">empty</span>'
  const fillOnly = S.settings?.fill_only

  // ---- tags: sorted into what will change, what was suggested but left alone, and the rest
  const fields = ts.some((t) => t.proposed.bitrate || t.current.bitrate) ? [...MAIN_FIELDS, 'bitrate'] : MAIN_FIELDS
  const willChange = []
  const suggested = []
  const unchanged = []
  for (const k of fields) {
    const now = same((t) => t.current[k] || '')
    const sug = same((t) => t.proposed[k] || '')
    const changedIn = ts.filter((t) => (t.proposed[k] || '') !== (t.current[k] || ''))
    const acc = ts.filter((t) => t.accepted.includes(k)).length
    const edited = ts.some((t) => t.edited.includes(k))
    const after = same((t) => (t.accepted.includes(k) ? t.proposed[k] : t.current[k]) || '')
    const label = esc(S.labels[k] || k)
    const editable = k !== 'bitrate'
    const editing = S.editing === k
    const afterCell = (inner) => editing
      ? `<td class="after"><input id="edit-input" value="${esc(after.mixed ? '' : after.v)}" placeholder="${after.mixed ? 'Type to set every selected file' : ''}"></td>`
      : `<td class="after" ${editable ? `data-edit="${k}"` : ''} title="${esc((after.mixed ? 'Different per file' : after.v || 'Empty') + (sug.v && sug.v !== after.v ? '\nSuggested: ' + sug.v : '') + (editable ? '\nDouble-click to type your own value' : ''))}">${inner}</td>`
    if (!changedIn.length) {
      if (!now.v && !now.mixed && k.startsWith('mb')) continue
      unchanged.push(`<tr class="same" data-field="${k}"><td class="chk"></td><td class="k">${label}</td><td class="now" colspan="1">${val(now)}</td>${afterCell('<span class="faint">no change</span>')}</tr>`)
      continue
    }
    const box = `<input type="checkbox" data-accept="${k}" ${acc === ts.length ? 'checked' : ''} ${acc && acc < ts.length ? 'data-indet="1"' : ''} title="${acc ? 'Untick to keep what’s in the file' : 'Tick to use the suggestion'}">`
    if (acc) {
      const kind = edited ? 'yours' : now.v || now.mixed ? (sug.v || sug.mixed ? 'change' : 'remove') : 'add'
      const tagText = { yours: 'your edit', change: 'change', add: 'add', remove: 'remove' }[kind]
      const part = acc < ts.length ? `<span class="faint"> · ${acc} of ${ts.length} files</span>` : ''
      willChange.push(`<tr class="will ${kind}" data-field="${k}"><td class="chk">${box}</td><td class="k">${label}</td>
        <td class="now" title="${esc(now.v)}">${val(now)}</td>
        ${afterCell(`<span class="kind ${kind}">${tagText}</span>${val(after)}${part}`)}</tr>`)
    } else {
      const why = fillOnly && (now.v || now.mixed)
        ? 'The file already has a value, so it’s kept. Tick to replace it.'
        : 'Unticked, so the file keeps its value. Tick to use it.'
      suggested.push(`<tr class="sug" data-field="${k}"><td class="chk">${box}</td><td class="k">${label}</td>
        <td class="now" title="${esc(now.v)}">${val(now)}</td>
        ${afterCell(`<div class="kept">${val(now)}</div><div class="suggestion" title="${esc(why)}">Suggested: ${val(sug)}</div>`)}</tr>`)
    }
  }
  const sec = (cls, title, n, note = '', extra = '') => `<tr class="sec ${cls}"><td colspan="4"><span class="sec-t">${title}</span><span class="sec-n">${n}</span>${note ? `<span class="sec-note">${note}</span>` : ''}${extra}</td></tr>`
  let body = ''
  if (willChange.length) body += sec('will', 'Will change', willChange.length, 'Untick to keep the file’s value') + willChange.join('')
  else body += sec('will', 'No tag changes', '', suggested.length ? 'Tick a suggestion below to use it' : 'Look the file up, or double-click a value to edit it')
  if (suggested.length) body += sec('sug', 'Suggested, not used', suggested.length, fillOnly ? 'The file already had these. Tick one to replace it' : 'Tick one to use it') + suggested.join('')
  body += sec('same', S.showUnchanged ? 'Unchanged' : 'Unchanged', unchanged.length, '', `<button class="linkish" data-act="toggle-unchanged">${S.showUnchanged ? 'Hide' : 'Show'}</button>`)
  if (S.showUnchanged) body += unchanged.join('')
  const metaCard = `<div class="dcard"><div class="pane-head"><h2>Tags</h2><span class="count">${many ? `${ts.length} files selected` : esc(first.fileName)}</span><span class="spacer"></span>
      ${suggested.length ? '<button class="tool small ghost" data-act="accept-all" title="Use every suggestion, including ones that replace existing values">Use all suggestions</button>' : ''}
      ${willChange.length ? '<button class="tool small ghost" data-act="reject-all" title="Untick every change: Save leaves the tags as they are">Change no tags</button>' : ''}</div>
    <div class="meta-wrap"><table class="meta"><colgroup><col style="width:30px"><col style="width:120px"><col><col></colgroup>
      <thead><tr><th></th><th>Tag</th><th>In the file now</th><th>After you save</th></tr></thead><tbody>${body}</tbody></table></div></div>`

  // ---- cover
  const curCov = first.embeddedCover
  const prop = first.proposedCover
  const useCov = ts.every((t) => t.useCover)
  let coverState
  if (!prop) coverState = '<span class="faint">No cover found online. Use Choose or From file to pick one.</span>'
  else if (useCov) coverState = `<b class="c-on">Will ${first.hasCover ? 'replace' : 'add'} the cover.</b> ${esc(first.coverNote)}`
  else if (/^Same art/.test(first.coverNote) && /keeping/.test(first.coverNote)) coverState = 'The cover found online is the same picture and no larger, so the file keeps its cover.'
  else coverState = `Keeping the current cover. ${esc(first.coverNote)}`
  const coverCard = `<div class="dcard"><div class="pane-head"><h2>Cover</h2><span class="grow"></span></div><div class="dbody">
      <div class="covers">
        <div class="cover-box"><span class="lbl">Now</span>${curCov ? `<img class="cover-img" src="${esc(curCov)}">` : '<div class="cover-img">None</div>'}
          <span class="cover-note">${first.hasCover ? `${first.coverW}×${first.coverH}` : 'No cover'}</span></div>
        <div class="cover-box ${useCov && prop ? 'use' : ''}"><span class="lbl">Found</span>
          ${prop ? `<img class="cover-img ${useCov ? '' : 'dim'}" src="${esc(prop.url)}" data-act="choose-cover" title="Click to choose another cover">` : '<div class="cover-img" data-act="choose-cover" style="cursor:pointer">Choose…</div>'}
          ${prop ? `<label class="use-cov"><input type="checkbox" data-accept="__cover__" ${useCov ? 'checked' : ''}> Use this cover</label>` : ''}</div>
      </div>
      <div class="cover-state">${coverState}</div>
      <div class="cover-actions"><button class="tool small" data-act="choose-cover">Choose…</button><button class="tool small" data-act="cover-file">From file…</button></div>
    </div></div>`

  // ---- what Save will do: one line per T/C/L/R part, so the letters explain themselves
  const nTags = (t) => t.accepted.length
  const tagFiles = ts.filter((t) => nTags(t)).length
  const lyr = first.lyrics
  const lyrFound = lyr.proposed && lyr.proposed.hasText
  const hasLyrics = lyr.lrcSynced || lyr.embeddedSynced || lyr.hasLrc || lyr.embedded
  const useLyr = ts.every((t) => t.lyrics.use)
  const target = same((t) => t.target)
  const moves = ts.some((t) => t.pending.includes('rename'))
  const step = (cls, on, letter, text, ctl = '') => `<div class="step ${on ? 'on' : ''}"><span class="part ${cls} ${on ? 'on' : ''}">${letter}</span><div class="step-t">${text}</div>${ctl}</div>`
  const tagsText = tagFiles
    ? (many ? `Write tags in ${tagFiles} of ${ts.length} files` : `Write ${nTags(first)} tag${nTags(first) === 1 ? '' : 's'}`)
    : 'Tags stay as they are'
  const coverText = prop && useCov ? (first.hasCover ? 'Replace the cover' : 'Add the cover') : 'Cover stays as it is'
  let lyrText
  if (lyrFound) lyrText = useLyr ? `Add ${lyr.proposed.synced ? 'synced' : 'plain'} lyrics${lyr.proposed.source ? ` from ${esc(lyr.proposed.source)}` : ''}` : `${lyr.proposed.synced ? 'Synced' : 'Plain'} lyrics found, not used`
  else if (lyr.proposed && lyr.proposed.instrumental) lyrText = 'Instrumental: no lyrics needed'
  else lyrText = hasLyrics ? `Keeps its ${lyr.lrcSynced || lyr.embeddedSynced ? 'synced' : 'plain'} lyrics` : `<span class="faint">${lyr.proposed ? esc(lyr.proposed.note) : 'No lyrics found'}</span>`
  const lyrCtl = `${lyrFound ? `<input type="checkbox" data-accept="__lyrics__" ${useLyr ? 'checked' : ''} title="Save these lyrics">` : ''}${!many ? '<button class="tool small ghost" data-act="lyrics">View…</button>' : ''}`
  let moveText
  if (!moves) moveText = 'File stays where it is, with the same name'
  else if (target.mixed) moveText = 'Move and rename files into the library'
  else moveText = `${first.origin === 'soulseek' ? 'Move into the library' : 'Rename or move'}<div class="target">${esc(target.v)}</div>`
  const plan = step('t', tagFiles > 0, 'T', tagsText) + step('c', prop && useCov, 'C', coverText) + step('l', lyrFound && useLyr, 'L', lyrText, lyrCtl) + step('r', moves, 'R', moveText)
  const about = !many
    ? `<div class="kv about">
        <span class="k">Format</span><span class="v">${esc(first.format)}${first.bitrate ? ` · ${first.bitrate} kbps` : ''}${first.sampleRate ? ` · ${first.sampleRate / 1000} kHz` : ''}${first.bitDepth ? ` · ${first.bitDepth}-bit` : ''} · ${fmtDur(first.duration) || '?'} · ${first.size ? fmtSize(first.size) : '0 bytes'}</span>
        ${first.source ? `<span class="k">Matched</span><span class="v">${esc(first.source)}, ${Math.round(first.confidence * 100)}% sure</span>` : '<span class="k">Matched</span><span class="v faint">Not looked up yet</span>'}
        <span class="k">Now at</span><span class="v path">${esc(first.path)}</span>
        ${first.lastResult ? `<span class="k">Last save</span><span class="v">${esc(first.lastResult)}</span>` : ''}
        ${first.error ? `<span class="k">Error</span><span class="v" style="color:var(--bad)">${esc(first.error)}</span>` : ''}
        ${first.identity ? `<span class="k">Recording</span><span class="v" style="color:var(--bad)">${esc(first.identity)}</span>` : ''}
      </div>`
    : ''
  const infoCard = `<div class="dcard"><div class="pane-head"><h2>When you save</h2><span class="spacer"></span>
      ${!many ? `<button class="tool small ghost" data-act="preview" title="Play / stop (double-click a track)">${S.previewing === first.id ? '■ Stop' : '▶ Play'}</button>` : ''}</div>
    <div class="dbody"><div class="plan">${plan}</div>
      <div class="cover-actions">
        <button class="tool small primary" data-act="save">Save</button>
        <button class="tool small" data-act="search-song">Find song…</button>
        ${trackById(first.id)?.f.release || many ? '<button class="tool small" data-act="choose-release">Release…</button>' : '<button class="tool small" data-act="choose-release">Find album…</button>'}
      </div>
      ${about}
    </div></div>`
  d.innerHTML = coverCard + metaCard + infoCard
  $$('[data-indet]', d).forEach((el) => { el.indeterminate = true })
  const inp = $('#edit-input')
  if (inp) { inp.focus(); inp.select() }
}

async function commitEdit (key, value) {
  const ids = [...S.sel]
  S.editing = null
  await call('set_field', ids, key, value)
}

// ------------------------------------------------------------------ status
function renderStatus () {
  const st = $('#status-text')
  st.textContent = S.status
  st.classList.toggle('busy', !!S.status)
  const q = S.queue
  const done = q.items.filter((i) => i.status === 'done').length
  const err = q.items.filter((i) => i.status === 'error').length
  const parts = []
  if (q.running || q.pending) parts.push(`Saving ${q.running + q.pending} album(s)…`)
  if (done) parts.push(`${done} saved`)
  if (err) parts.push(`${err} failed`)
  $('#queue-text').textContent = parts.join(' · ')
  const dot = $('#slsk-dot')
  dot.className = `dot ${S.slsk.status}`
}

// ------------------------------------------------------------------ actions
async function act (name, ev) {
  const sel = selection()
  switch (name) {
    case 'add-folder': { const p = await call('pick_folders'); if (p.length) await call('add_paths', p); break }
    case 'add-files': { const p = await call('pick_files'); if (p.length) await call('add_paths', p); break }
    case 'lookup': {
      if (!sel.tracks.length) {
        const ids = [...S.folders.values()].filter((f) => f.tracks.some((t) => !isRight(t) && !t.error)).map((f) => f.id)
        if (!ids.length) return toast('Nothing to look up. Add some files first.')
        await call('lookup', ids)
      } else {
        for (const fid of sel.folderIds) {
          const whole = sel.whole.includes(fid)
          await call('lookup', [fid], whole ? null : sel.tracks.filter((x) => x.f.id === fid).map((x) => x.t.id))
        }
      }
      break
    }
    case 'cancel-lookup': await call('cancel_lookup'); break
    case 'save': return saveParts(['tags', 'cover', 'lyrics', 'rename'])
    case 'toggle-unchanged': S.showUnchanged = !S.showUnchanged; renderDetails(); break
    case 'save-menu': {
      const r = ev.target.getBoundingClientRect()
      return menu(r.left, r.bottom + 4, [
        ['Save everything', () => saveParts(['tags', 'cover', 'lyrics', 'rename'])],
        null,
        ['Tags only', () => saveParts(['tags'])],
        ['Covers only', () => saveParts(['cover'])],
        ['Lyrics only', () => saveParts(['lyrics'])],
        ['Rename / move only', () => saveParts(['rename'])]
      ])
    }
    case 'remove': {
      if (!sel.tracks.length) return
      await call('remove', sel.whole, sel.tracks.filter((x) => !sel.whole.includes(x.f.id)).map((x) => x.t.id))
      S.sel.clear(); S.selNodes.clear(); render()
      break
    }
    case 'history': return openHistory()
    case 'settings': return openSettings()
    case 'accept-all': await call('accept_all', sel.folderIds, [...S.sel], true); break
    case 'reject-all': await call('accept_all', sel.folderIds, [...S.sel], false); break
    case 'choose-cover': return openCoverPicker()
    case 'cover-file': await call('pick_cover_file', [...S.sel]); break
    case 'lyrics': return openLyrics()
    case 'search-song': return openSongPicker()
    case 'choose-release': return openReleasePicker()
    case 'preview': return togglePreview(sel.tracks[0]?.t.id)
  }
}

async function saveParts (parts) {
  const sel = selection()
  let folderIds, trackIds
  if (sel.tracks.length) {
    folderIds = sel.folderIds
    trackIds = [...S.sel]
  } else {
    folderIds = [...S.folders.values()].filter((f) => f.tracks.some((t) => t.pending.length)).map((f) => f.id)
    trackIds = null
  }
  const pending = (sel.tracks.length ? sel.tracks.map((x) => x.t) : allTracks().map((x) => x.t)).filter((t) => t.pending.some((p) => parts.includes(p)))
  if (!pending.length) return toast('Nothing to save: no pending changes in the selection.')
  const n = await call('save', folderIds, parts, trackIds)
  toast(`Saving ${pending.length} file(s)…`)
  return n
}

function togglePreview (id) {
  const a = $('#preview')
  if (!id) return
  if (S.previewing === id) { a.pause(); S.previewing = null; render(); return }
  const x = trackById(id)
  if (!x) return
  a.src = x.t.audio
  a.currentTime = 0
  a.play().catch(() => toast('This file can’t be previewed here', 'warn'))
  S.previewing = id
  render()
}
$('#preview').addEventListener('ended', () => { S.previewing = null; render() })

// ------------------------------------------------------------------ menus & modals
function menu (x, y, items) {
  const root = $('#menu-root')
  root.innerHTML = `<div class="menu" style="left:${x}px;top:${y}px">${items.map((it, i) => it ? `<button data-i="${i}" ${it[2] ? 'disabled' : ''}>${esc(it[0])}${it[3] ? `<span class="kb">${esc(it[3])}</span>` : ''}</button>` : '<hr>').join('')}</div>`
  const m = $('.menu', root)
  const r = m.getBoundingClientRect()
  if (r.right > innerWidth - 8) m.style.left = `${innerWidth - r.width - 8}px`
  if (r.bottom > innerHeight - 8) m.style.top = `${Math.max(8, y - r.height)}px`
  m.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]')
    if (!b) return
    root.innerHTML = ''
    items[+b.dataset.i][1]()
  })
}
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu')) $('#menu-root').innerHTML = '' })

function modal (title, body, { footer = '', narrow = false, onClose } = {}) {
  const root = $('#modal-root')
  const wrap = document.createElement('div')
  wrap.className = 'modal-back'
  wrap.innerHTML = `<div class="modal ${narrow ? 'narrow' : ''}"><header><h3>${esc(title)}</h3><span class="spacer"></span><button class="tool ghost" data-close>✕</button></header><div class="body">${body}</div>${footer ? `<footer>${footer}</footer>` : ''}</div>`
  const close = () => { wrap.remove(); onClose && onClose() }
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close() })
  $('[data-close]', wrap).addEventListener('click', close)
  root.append(wrap)
  wrap.close = close
  return wrap
}

function onContext (ev) {
  const row = ev.target.closest('.row')
  if (!row) return
  ev.preventDefault()
  if (row.dataset.track && !S.sel.has(row.dataset.track)) { S.sel = new Set([row.dataset.track]); S.selNodes.clear(); render() }
  if (row.dataset.node && !S.selNodes.has(row.dataset.node)) {
    S.sel = new Set(nodeTrackIds(row.dataset.node)); S.selNodes = new Set([row.dataset.node]); render()
  }
  const sel = selection()
  const one = sel.tracks.length === 1 ? sel.tracks[0] : null
  const folder = row.dataset.folder ? S.folders.get(row.dataset.folder) : (sel.folderIds.length === 1 ? S.folders.get(sel.folderIds[0]) : null)
  const items = [
    ['Look up', () => act('lookup'), false, 'Ctrl+L'],
    [folder && folder.release ? 'Choose another release…' : 'Find album…', () => openReleasePicker(), !folder],
    ['Find song…', () => openSongPicker(), !one],
    null,
    ['Choose cover…', () => openCoverPicker()],
    ['Lyrics…', () => openLyrics(), !one],
    ['Play / stop', () => togglePreview(one && one.t.id), !one],
    null,
    ['Save', () => saveParts(['tags', 'cover', 'lyrics', 'rename']), false, 'Ctrl+S'],
    ['Accept all changes', () => act('accept-all')],
    ['Keep originals', () => act('reject-all')],
    folder && folder.release ? ['Unmatch album', () => call('unmatch', folder.id)] : null,
    null,
    ['Open folder', () => call('open_folder', (one ? one.t.path : folder ? folder.folder : sel.tracks[0].t.path))],
    ['Remove from tagger', () => act('remove'), false, 'Del']
  ].filter((x, i, arr) => x !== null || (arr[i - 1] !== null && i > 0))
  menu(ev.clientX, ev.clientY, items)
}

// release picker
async function openReleasePicker () {
  const sel = selection()
  const fid = sel.folderIds[0]
  const f = S.folders.get(fid)
  if (!f) return
  const w = modal('Choose a release', `
    <div class="form-row"><input id="rp-artist" placeholder="Artist" value="${esc(f.artist)}"><input id="rp-album" placeholder="Album" value="${esc(f.album)}"><button class="tool primary" id="rp-go">Search</button></div>
    <div class="cands" id="rp-list"><div class="empty">Searching MusicBrainz, Deezer and iTunes…</div></div>`)
  const run = async () => {
    $('#rp-list', w).innerHTML = '<div class="empty">Searching…</div>'
    const cands = await call('search_albums', fid, $('#rp-artist', w).value, $('#rp-album', w).value)
    $('#rp-list', w).innerHTML = cands.length ? cands.map((c) => `<div class="cand" data-id="${esc(c.id)}">
        ${c.cover_url ? `<img src="${esc(c.cover_url)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph'}))">` : '<div class="ph"></div>'}
        <div class="info"><span class="t">${esc(c.title)}</span><span class="s">${esc(c.artist)}${c.year ? ' · ' + esc(c.year) : ''} · ${c.track_count} tracks</span></div>
        <span class="badge src-${esc(c.source)}">${esc(c.source)}</span>
        <span class="score" style="color:${confColor(c.score)}">${Math.round(c.score * 100)}%</span></div>`).join('') : '<div class="empty">No releases found. Try a shorter album name.</div>'
  }
  $('#rp-go', w).addEventListener('click', run)
  $$('input', w).forEach((i) => i.addEventListener('keydown', (e) => e.key === 'Enter' && run()))
  $('#rp-list', w).addEventListener('click', async (e) => {
    const c = e.target.closest('.cand')
    if (!c) return
    $('#rp-list', w).innerHTML = '<div class="empty">Loading the tracklist and matching files…</div>'
    const ok = await call('use_album', fid, c.dataset.id, false)
    if (ok) { w.close(); S.openAlbums.add('a:' + fid) }
  })
  run()
}

// song picker
async function openSongPicker () {
  const sel = selection()
  const x = sel.tracks[0]
  if (!x) return
  const e = eff(x.t)
  const w = modal('Find the song', `
    <div class="form-row"><input id="sp-artist" placeholder="Artist" value="${esc(e.artist || x.t.current.artist)}"><input id="sp-title" placeholder="Title" value="${esc(e.title || x.t.current.title || x.t.fileName.replace(/\.[^.]+$/, ''))}"><button class="tool primary" id="sp-go">Search</button></div>
    <div class="cands" id="sp-list"></div>`)
  const run = async () => {
    $('#sp-list', w).innerHTML = '<div class="empty">Searching…</div>'
    const cands = await call('search_songs', x.t.id, $('#sp-title', w).value, $('#sp-artist', w).value, '')
    $('#sp-list', w).innerHTML = cands.length ? cands.map((c) => `<div class="cand" data-id="${esc(c.id)}">
        ${c.cover_url ? `<img src="${esc(c.cover_url)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph'}))">` : '<div class="ph"></div>'}
        <div class="info"><span class="t">${esc(c.title)}</span><span class="s">${esc(c.artist)} · ${esc(c.album)}${c.year ? ' · ' + esc(c.year) : ''} · ${fmtDur(c.duration)}</span></div>
        <span class="badge src-${esc(c.source)}">${esc(c.source)}</span>
        <span class="score" style="color:${confColor(c.score)}">${Math.round(c.score * 100)}%</span></div>`).join('') : '<div class="empty">Nothing found.</div>'
  }
  $('#sp-go', w).addEventListener('click', run)
  $$('input', w).forEach((i) => i.addEventListener('keydown', (ev) => ev.key === 'Enter' && run()))
  $('#sp-list', w).addEventListener('click', async (ev) => {
    const c = ev.target.closest('.cand')
    if (!c) return
    $('#sp-list', w).innerHTML = '<div class="empty">Applying, fetching cover and lyrics…</div>'
    if (await call('use_song', x.t.id, c.dataset.id)) w.close()
  })
  run()
}

// cover picker
async function openCoverPicker () {
  const ids = [...S.sel]
  if (!ids.length) return
  const w = modal('Choose a cover', '<div class="grid-covers" id="cp-grid"><div class="empty" style="grid-column:1/-1">Looking for covers…</div></div>',
    { footer: '<button class="tool" id="cp-file">From file…</button>' })
  $('#cp-file', w).addEventListener('click', async () => { if (await call('pick_cover_file', ids)) w.close() })
  const list = await call('cover_candidates', ids[0])
  $('#cp-grid', w).innerHTML = list.length ? list.map((c) => `<div class="gcover" data-id="${esc(c.id)}"><img src="${esc(c.url)}"><span class="s"><b>${c.ow}×${c.oh}</b> · ${esc(c.source)}</span></div>`).join('') : '<div class="empty" style="grid-column:1/-1">No covers found.</div>'
  $('#cp-grid', w).addEventListener('click', async (e) => {
    const g = e.target.closest('.gcover')
    if (!g) return
    if (await call('use_cover', ids, g.dataset.id)) w.close()
  })
}

// lyrics
async function openLyrics () {
  const x = selection().tracks[0]
  if (!x) return
  const e = eff(x.t)
  const texts = await call('get_lyrics_text', x.t.id)
  const w = modal('Lyrics', `
    <div class="form-row"><input id="ly-artist" value="${esc(e.artist)}" placeholder="Artist"><input id="ly-title" value="${esc(e.title)}" placeholder="Title"><button class="tool primary" id="ly-go">Search LRCLIB</button></div>
    <div class="covers" style="grid-template-columns:1fr 1fr;gap:14px">
      <div><div class="lbl faint" style="margin-bottom:6px">IN THE FILE NOW</div><div class="lyr-text">${esc(texts.current || '—')}</div></div>
      <div><div class="lbl faint" style="margin-bottom:6px">WILL SAVE</div><div class="lyr-text" id="ly-new">${esc(texts.proposed || '—')}</div></div>
    </div>
    <div class="cands" id="ly-list" style="margin-top:14px"></div>`)
  const run = async () => {
    $('#ly-list', w).innerHTML = '<div class="empty">Searching…</div>'
    const list = await call('lyrics_candidates', x.t.id, $('#ly-title', w).value, $('#ly-artist', w).value)
    w._list = list
    $('#ly-list', w).innerHTML = list.length ? list.map((c, i) => `<div class="cand" data-i="${i}"><div class="info"><span class="t">${esc(c.title)} — ${esc(c.artist)}</span><span class="s">${esc(c.album)} · ${fmtDur(c.duration)} · ${c.instrumental ? 'instrumental' : c.synced ? 'synced' : 'plain'}</span></div><span class="pill ${c.synced ? 'good' : ''}">${c.synced ? 'Synced' : 'Plain'}</span></div>`).join('') : '<div class="empty">No lyrics found.</div>'
  }
  $('#ly-go', w).addEventListener('click', run)
  $('#ly-list', w).addEventListener('click', async (ev) => {
    const c = ev.target.closest('.cand')
    if (!c) return
    const item = w._list[+c.dataset.i]
    await call('use_lyrics', x.t.id, item.text, item.synced)
    $('#ly-new', w).textContent = item.text || '—'
    toast('Lyrics will be saved with the next Save')
  })
}

// history
async function openHistory () {
  const w = modal('Saved changes', '<div id="hist-list"><div class="empty">Loading…</div></div>', { narrow: false })
  const draw = (list) => {
    $('#hist-list', w).innerHTML = list.length ? list.map((h) => `<div class="hist">
      <div class="info"><div class="t">${esc(h.label)}</div><div class="s">${new Date(h.created * 1000).toLocaleString()} · ${h.tracks} file(s) · ${esc(h.parts.join(', ') || 'nothing written')}${h.rolledBack ? ' · <b>undone</b>' : ''}</div></div>
      <button class="tool small" data-undo="${esc(h.id)}" ${h.rolledBack ? 'disabled' : ''}>Undo</button>
      <button class="tool small ghost" data-del="${esc(h.id)}" title="Forget this backup">✕</button></div>`).join('') : '<div class="empty">Nothing saved yet. Every save can be undone from here.</div>'
  }
  draw(await call('history'))
  $('#hist-list', w).addEventListener('click', async (e) => {
    const u = e.target.closest('[data-undo]')
    const d = e.target.closest('[data-del]')
    if (u) { u.disabled = true; u.textContent = 'Undoing…'; const r = await call('rollback', u.dataset.undo); draw(r.history) }
    if (d) draw(await call('delete_backup', d.dataset.del))
  })
}

// settings
const LAYOUTS = [
  ['{albumartist} - {album}', 'Artist - Album'],
  ['{albumartist} - {album} ({year})', 'Artist - Album (Year)'],
  ['{albumartist}/{album}', 'Artist / Album (a folder per artist)'],
  ['{albumartist}/{album} ({year})', 'Artist / Album (Year)']
]

function openSettings (section = 'tagging') {
  const s = JSON.parse(JSON.stringify(S.settings))
  const cb = (k, label, help, obj = s, path = k) => `<div class="setting inline"><input type="checkbox" data-k="${path}" ${obj[k] ? 'checked' : ''}><div><label>${label}</label>${help ? `<span class="help">${help}</span>` : ''}</div></div>`
  const txt = (k, label, help, obj = s, path = k, extra = '') => `<div class="setting"><label>${label}</label><div class="pair"><input data-k="${path}" value="${esc(obj[k])}">${extra}</div>${help ? `<span class="help">${help}</span>` : ''}</div>`
  const sections = {
    tagging: `${cb('fill_only', 'Only fill empty tags', 'Existing values stay unless you tick them. Untick to overwrite with what the lookup finds.')}
      ${cb('prefer_original_year', 'Prefer the original release year', 'A 2011 remaster of a 1977 album gets 1977.')}
      ${cb('multi_genre', 'Several genres', 'Writes up to the number below, separated by “; ”.')}
      <div class="setting"><label>Most genres</label><input type="number" min="1" max="8" data-k="max_genres" value="${s.max_genres}" style="width:80px"></div>
      ${txt('lastfm_api_key', 'Last.fm API key (optional)', 'Adds community genre tags when a release has few. Free at last.fm/api.')}`,
    covers: `${cb('replace_cover', 'Replace existing covers', 'Off: only files without a cover get one. The same art is never swapped for a smaller copy.')}
      <div class="setting"><label>Folder image (cover.jpg)</label><select data-k="folder_cover_action">
        ${[['sync', 'Write the new cover as cover.jpg'], ['keep', 'Leave folder images alone'], ['remove', 'Delete folder images']].map(([v, l]) => `<option value="${v}" ${s.folder_cover_action === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${cb('fetch_lyrics', 'Fetch lyrics from LRCLIB')}
      ${cb('allow_plain_lyrics', 'Accept plain (unsynced) lyrics', 'Off: only time-synced lyrics.')}
      ${cb('write_lrc_file', 'Write synced lyrics to a .lrc file next to the song')}
      ${cb('embed_lyrics', 'Embed lyrics in the file')}`,
    files: `${cb('rename_files', 'Rename files')}
      ${txt('file_template', 'File name', 'Tokens: {track:02} {track} {disc} {title} {artist} {album} {albumartist} {year} {genre}')}
      ${cb('move_files', 'Move files into the library folder', 'Files are saved to Library / folder pattern / file name. Files in the Untagged folder always move there.')}
      ${txt('library_dir', 'Library folder', '', s, 'library_dir', '<button class="tool" data-pick="library_dir">Browse…</button>')}
      <div class="setting"><label>Album folders</label><select data-layout>${LAYOUTS.map(([v, l]) => `<option value="${esc(v)}">${l}</option>`).join('')}<option value="">Custom pattern…</option></select></div>
      ${txt('folder_template', 'Folder pattern', 'Use / for subfolders. Tokens as for file names.')}
      ${cb('rename_folders', 'When not moving: rename album folders in place')}
      ${txt('folder_rename_template', 'Folder name', '')}
      <div class="setting"><label>Example</label><span class="preview-path" id="path-preview"></span></div>`,
    soulseek: `${txt('download_dir', 'Untagged folder', `Downloads wait here, and open in the tagger at startup, until Save moves them into the library. Default: ${esc(S.defaultDownloadDir)}`, s.soulseek, 'soulseek.download_dir', '<button class="tool" data-pick="soulseek.download_dir">Browse…</button>')}
      <div class="setting"><label>Preferred format</label><select data-k="soulseek.preferred_format">${[['flac', 'FLAC'], ['mp3', 'MP3 320'], ['either', 'Either (FLAC first)']].map(([v, l]) => `<option value="${v}" ${s.soulseek.preferred_format === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${cb('auto_lookup', 'Look up finished downloads automatically', '', s.soulseek, 'soulseek.auto_lookup')}
      ${cb('auto_save', 'Save confident matches automatically', 'Tags, cover, lyrics and the move into the library happen without you pressing Save when the match is 80% or better.', s.soulseek, 'soulseek.auto_save')}
      ${cb('share_library', 'Share my library folder', 'Lets other Soulseek users browse and download from your library. Many users only upload to people who share something.', s.soulseek, 'soulseek.share_library')}
      <div class="setting"><label>Listening port</label><input type="number" data-k="soulseek.listen_port" value="${s.soulseek.listen_port}" style="width:110px"><span class="help">The next port up is used too. Forward both on your router (or allow UPnP) to reach more people.</span></div>
      <div class="setting"><label>Upload slots</label><input type="number" min="1" max="10" data-k="soulseek.upload_slots" value="${s.soulseek.upload_slots}" style="width:80px"></div>`
  }
  const names = { tagging: 'Tagging', covers: 'Covers & lyrics', files: 'Files', soulseek: 'Soulseek' }
  const w = modal('Settings', `<div class="settings-grid"><nav class="settings-nav">${Object.keys(sections).map((k) => `<button data-sec="${k}" class="${k === section ? 'on' : ''}">${names[k]}</button>`).join('')}</nav><div id="set-body">${sections[section]}</div></div>`,
    { footer: '<button class="tool" data-close2>Cancel</button><button class="tool primary" id="set-save">Save settings</button>' })
  const setPath = (path, val) => { const parts = path.split('.'); let o = s; while (parts.length > 1) o = o[parts.shift()]; o[parts[0]] = val }
  const getPath = (path) => path.split('.').reduce((o, k) => o[k], s)
  const preview = () => {
    const el = $('#path-preview', w)
    if (!el) return
    const ex = { title: 'Deacon Blues', artist: 'Steely Dan', albumartist: 'Steely Dan', album: 'Aja', year: '1977', genre: 'Jazz Rock', 'track:02': '03', track: '3', disc: '1' }
    const fill = (t) => t.replace(/\{([^}]+)\}/g, (m, k) => ex[k] ?? m)
    const file = (s.rename_files ? fill(s.file_template) : '3 - Deacon Blues') + '.flac'
    const lib = `${s.library_dir}\\${fill(s.folder_template).replaceAll('/', '\\')}\\${file}`
    el.textContent = s.move_files ? lib : `Downloads: ${lib}\nOther files: …\\${s.rename_folders ? fill(s.folder_rename_template) : '(same folder)'}\\${file}`
  }
  const bind = () => {
    $$('[data-k]', w).forEach((el) => {
      const cur = getPath(el.dataset.k)
      if (el.type === 'checkbox') el.checked = !!cur
      else el.value = cur ?? ''
      el.addEventListener('input', () => {
        const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value
        setPath(el.dataset.k, v)
        preview()
      })
    })
    const layout = $('[data-layout]', w)
    if (layout) {
      const pattern = $('[data-k="folder_template"]', w)
      const sync = () => { layout.value = LAYOUTS.some(([v]) => v === s.folder_template) ? s.folder_template : '' }
      sync()
      layout.addEventListener('change', () => {
        if (layout.value) { pattern.value = layout.value; setPath('folder_template', layout.value); preview() } else pattern.focus()
      })
      pattern.addEventListener('input', sync)
    }
    $$('[data-pick]', w).forEach((b) => b.addEventListener('click', async () => {
      const d = await call('pick_dir')
      if (d) { setPath(b.dataset.pick, d); $(`[data-k="${b.dataset.pick}"]`, w).value = d; preview() }
    }))
    preview()
  }
  bind()
  $('.settings-nav', w).addEventListener('click', (e) => {
    const b = e.target.closest('[data-sec]')
    if (!b) return
    $$('.settings-nav button', w).forEach((x) => x.classList.toggle('on', x === b))
    $('#set-body', w).innerHTML = sections[b.dataset.sec]
    bind()
  })
  $('[data-close2]', w).addEventListener('click', () => w.close())
  $('#set-save', w).addEventListener('click', async () => {
    S.settings = await call('save_settings', s)
    w.close()
    toast('Settings saved')
  })
}

// ------------------------------------------------------------------ soulseek view
const auto = { request: 0, release: null, busy: false, message: '' }

function renderAuto () {
  const online = S.slsk.status === 'online'
  const disabled = !online || !auto.release || auto.busy
  $('#auto-best').disabled = $('#auto-browse').disabled = disabled
  if (auto.release?.tracks.every(t => t.owned)) $('#auto-best').disabled = true
  $$('#auto-want button').forEach(b => b.classList.toggle('on', b.dataset.want === S.want))
  $('#auto-status').textContent = auto.message || (!online
    ? 'Sign in to Soulseek to browse folders or download a release.'
    : 'Get Best downloads, tags and saves the album to ' + (S.settings.library_dir || 'your music library'))
}

async function searchWeb (event) {
  event.preventDefault()
  const query = $('#auto-q').value.trim()
  if (!query) return
  const request = ++auto.request
  auto.release = null
  auto.message = ''
  renderAuto()
  $('#auto-count').textContent = 'Searching…'
  const list = $('#auto-list')
  list.replaceChildren()
  $('#auto-preview').innerHTML = '<div class="empty">Choose a release to see its tracks.</div>'
  try {
    const items = await api.web_releases(query)
    if (request !== auto.request) return
    $('#auto-count').textContent = items.length ? String(items.length) : 'No results. Try a shorter album name.'
    list.innerHTML = items.map(c => `<button class="cand" aria-pressed="false" data-release="${esc(c.id)}">
      ${c.cover_url ? `<img src="${esc(c.cover_url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'">` : '<span class="ph"></span>'}
      <span class="info"><span class="t">${esc(c.title)}</span><span class="s">${esc(c.artist)}</span>
      <span class="s">${esc([c.year, c.track_count && c.track_count + ' tracks', c.owned && c.owned + ' in library'].filter(Boolean).join(' · '))}</span></span>
      </button>`).join('')
  } catch (e) {
    if (request === auto.request) $('#auto-count').textContent = e.message
  }
}

async function previewRelease (event) {
  const row = event.target.closest('[data-release]')
  if (!row) return
  const request = ++auto.request
  auto.release = null
  auto.message = ''
  renderAuto()
  $$('#auto-list button').forEach(b => b.setAttribute('aria-pressed', b === row))
  const box = $('#auto-preview')
  box.scrollTop = 0
  box.textContent = 'Loading tracks…'
  try {
    const r = await api.preview_release(row.dataset.release)
    if (request !== auto.request) return
    auto.release = r
    box.innerHTML = `<h3>${esc(r.title)}</h3><div class="muted">${esc([r.artist, r.year, r.source].filter(Boolean).join(' · '))}</div>
      ${r.tracks.map(t => `<div class="auto-track"><span class="muted">${t.disc > 1 ? t.disc + '.' : ''}${esc(t.number)}</span>
      <span>${esc(t.title)}</span><span class="spacer"></span><span class="muted">${t.owned ? 'In library' : fmtDur(t.duration)}</span></div>`).join('')}`
    renderAuto()
  } catch (e) {
    if (request === auto.request) box.textContent = e.message
  }
}

async function getRelease (browse) {
  const release = auto.release
  if (!release || auto.busy) return
  auto.busy = true
  auto.message = browse ? 'Opening folders…' : 'Finding a complete copy of ' + release.title + '…'
  renderAuto()
  try {
    const r = await api.selected_album(release.id, S.want, browse)
    if (release !== auto.release) return
    if (browse) {
      auto.message = ''
      S.mode = 'album'
      $('#slsk-q').value = r.query
      $('#slsk-q').placeholder = 'Artist - Album'
      S.bestState = null
      S.openFolders.clear()
      S.ticket = r.ticket
      S.results = null
      switchTab('soulseek')
      for (const ms of [0, 2500, 6000, 12000, 20000]) setTimeout(fetchResults, ms)
    } else {
      auto.message = r.owned ? 'Already in your library.' : r.ok ? 'Follow ' + release.title + ' in Downloads.' : 'No complete match. Try another format or browse folders.'
    }
  } catch (e) {
    if (release === auto.release) auto.message = e.message
  } finally {
    auto.busy = false
    renderAuto()
  }
}

function renderSlsk () {
  renderAuto()
  const acc = $('#slsk-account')
  const st = S.slsk
  if (st.status === 'online') {
    acc.innerHTML = `<h3><span class="dot online"></span>&nbsp; Signed in as ${esc(st.username)}</h3><div class="row2"><span class="muted" style="font-size:12px">Downloads land in the tagger, get looked up${S.settings?.soulseek.auto_save ? ' and saved' : ''} automatically.</span><span class="spacer"></span><button class="tool small ghost" id="slsk-off">Sign out</button></div>`
    $('#slsk-off').onclick = () => call('slsk_disconnect')
  } else {
    const u = S.settings?.soulseek.username || ''
    acc.innerHTML = `<h3>Soulseek account</h3>
      <input id="slsk-user" placeholder="Username" value="${esc(u)}" autocomplete="off">
      <div class="row2"><input id="slsk-pass" type="password" placeholder="${S.hasPassword ? 'Saved password' : 'Password'}"></div>
      <div class="row2"><span class="${st.status === 'error' ? 'warn' : 'muted'}" style="font-size:12px;color:${st.status === 'error' ? 'var(--bad)' : ''}">${esc(st.status === 'connecting' ? 'Connecting…' : st.text || 'New username? Soulseek creates the account the first time you sign in.')}</span><span class="spacer"></span>
      <button class="tool primary" id="slsk-on" ${st.status === 'connecting' ? 'disabled' : ''}>Sign in</button></div>`
    const go = async () => {
      const user = $('#slsk-user').value.trim()
      const pass = $('#slsk-pass').value
      if (!user) return toast('Enter a username', 'warn')
      S.slsk = { ...S.slsk, status: 'connecting' }
      renderSlsk()
      const r = await call('slsk_connect', user, pass || null)
      if (pass) S.hasPassword = true
      S.settings.soulseek.username = user
      S.slsk = r
      renderSlsk()
    }
    $('#slsk-on').onclick = go
    $('#slsk-pass').addEventListener('keydown', (e) => e.key === 'Enter' && go())
  }
  $$('#slsk-want button').forEach((b) => b.classList.toggle('on', b.dataset.want === S.want))
  $$('#slsk-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode))
  renderResults()
  renderDownloads()
  renderStatus()
}

function renderResults () {
  const box = $('#slsk-results')
  const r = S.results
  $('#slsk-complete-wrap').hidden = !(r && r.mode === 'album')
  $('#slsk-group-wrap').hidden = r?.mode === 'album'
  if (!r) { box.innerHTML = ''; return }
  if (r.mode === 'album') return renderAlbumResults(box, r)
  const hits = S.showAll ? r.hits : r.hits.filter((h) => h.format_ok)
  const fmtWant = { flac: 'FLAC', mp3: 'MP3 320', either: 'FLAC or MP3 320' }[r.want]
  $('#slsk-summary').innerHTML = `<b>${esc(r.query)}</b> · ${r.total} result${r.total === 1 ? '' : 's'} from ${r.users} user${r.users === 1 ? '' : 's'} · ${r.hits.filter((h) => h.format_ok).length} in ${fmtWant}${S.bestState ? ` · <span style="color:var(--accent)">${esc(S.bestState)}</span>` : ''}`
  if (!hits.length) { box.innerHTML = `<div class="empty">${r.elapsed < 8 ? 'Waiting for results…' : `No ${fmtWant} results yet.${r.total ? ' Tick “Show other formats” to see the rest.' : ''}`}</div>`; return }
  const grouped = $('#slsk-group').checked
  const groups = new Map()
  for (const h of hits) {
    const key = grouped ? songFolderKey(h) : h.id
    if (!groups.has(key)) groups.set(key, new Map())
    groups.get(key).set(h.path, h)
  }
  const rows = []
  let shown = 0
  for (const [key, group] of groups) {
    if (shown >= S.resultLimit) break
    shown++
    const files = [...group.values()]
    const h = files[0]
    if (!grouped || files.length === 1) {
      rows.push(songRow(h, false))
      continue
    }
    const open = S.openFolders.has(key)
    const path = h.folder.split('\\').slice(-2).join(' › ')
    const size = files.reduce((sum, f) => sum + f.size, 0)
    const quality = files.every(f => f.quality === h.quality) ? songQuality(h) : '.' + h.ext
    rows.push(`<tr class="directory" data-song="${esc(h.id)}">
      <td><span class="badge ${h.ext}">${esc(quality)}</span></td>
      <td><button class="dir-toggle" aria-expanded="${open}" title="${esc(h.folder)}"><span>${open ? '▾' : '▸'}</span><span class="path">${esc(path)}</span><span class="count">${files.length} files</span></button></td>
      ${peerCells(h)}<td class="r">${fmtSize(size)}</td><td></td>
      <td class="r">${folderButton(h)}</td></tr>`)
    if (open) {
      files.sort((a, b) => trackOrder.compare(a.name, b.name))
      for (const track of files) rows.push(songRow(track, true))
    }
  }
  if (groups.size > shown) {
    rows.push('<tr><td class="more" colspan="8"><button class="tool small" data-more>Show more results</button></td></tr>')
  }
  box.innerHTML = `<table class="hits"><thead><tr><th style="width:100px">Quality</th><th>${grouped ? 'Folder / file' : 'File'}</th><th style="width:125px">User</th><th style="width:74px">Slot</th><th style="width:86px" class="r">Speed</th><th style="width:76px" class="r">Size</th><th style="width:62px" class="r">Length</th><th style="width:146px"></th></tr></thead><tbody>${rows.join('')}</tbody></table>`
}

const trackOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const songFolderKey = h => JSON.stringify([h.user, h.folder, h.ext])
const songQuality = h => h.quality.replace(/^MP3/, '.mp3')
const peerCells = h => `<td title="${esc(h.user)}">${esc(h.user)}</td>
  <td>${h.free_slot ? '<span class="slot free">free</span>' : `<span class="slot busy">queue ${h.queue}</span>`}</td>
  <td class="r">${fmtSpeed(h.speed)}</td>`
const pendingFolders = new Set()
function folderButton (h, short = false) {
  const pending = pendingFolders.has(songFolderKey(h))
  return `<button class="tool small folder-action" data-dlfold="${esc(h.id)}" title="Download all .${h.ext} files from ${esc(h.user)} in ${esc(h.folder)}" ${pending ? 'disabled' : ''}>${pending ? '…' : short ? 'Folder' : 'Download folder'}</button>`
}
function songRow (h, child) {
  const path = h.folder.split('\\').slice(-2).join(' › ')
  return `<tr class="${child ? 'child' : ''} ${h.format_ok ? '' : 'weak'}" data-song="${esc(h.id)}">
    <td><span class="badge ${h.ext}">${esc(songQuality(h))}</span></td>
    <td><div class="fname"><span class="f" title="${esc(h.path)}">${esc(h.name)}</span>${child ? '' : `<span class="d">${esc(path)}</span>`}</div></td>
    ${peerCells(h)}<td class="r">${fmtSize(h.size)}</td><td class="r">${fmtDur(h.duration)}</td>
    <td class="r"><button class="tool small" data-dl="${esc(h.id)}">${child ? 'Download' : 'File'}</button> ${child ? '' : folderButton(h, true)}</td></tr>`
}

async function downloadResultFolder (ticket, id, hit) {
  const key = hit ? songFolderKey(hit) : id
  if (pendingFolders.has(key)) return
  pendingFolders.add(key)
  renderResults()
  try {
    if (await call('slsk_download_folder', ticket, id)) toast(hit ? 'Folder queued' : 'Album download started')
  } finally {
    pendingFolders.delete(key)
    renderResults()
  }
}
const WANT_LABEL = { flac: 'FLAC', mp3: 'MP3 320', either: 'FLAC or MP3 320' }
function renderAlbumResults (box, r) {
  const folders = r.folders || []
  const okFolders = folders.filter((f) => f.format_ok)
  const complete = okFolders.filter((f) => f.complete)
  const al = r.album
  const strict = al && S.completeOnly && complete.length > 0
  let shown = S.showAll ? folders : okFolders
  if (strict) shown = shown.filter((f) => f.complete)
  const state = r.albumState === 'looking' ? 'Looking the album up online…' : al ? '' : 'Not found online, so folders can’t be checked against a tracklist'
  $('#slsk-summary').innerHTML = `<b>${esc(r.query)}</b> · ${r.folderCount || 0} folder${r.folderCount === 1 ? '' : 's'} from ${r.users} user${r.users === 1 ? '' : 's'}${al ? ` · ${complete.length} with all ${al.trackCount} tracks in ${WANT_LABEL[r.want]}` : ` · ${okFolders.length} in ${WANT_LABEL[r.want]}`}${S.bestState ? ` · <span style="color:var(--accent)">${esc(S.bestState)}</span>` : ''}`
  const head = al
    ? `<div class="album-head">${al.cover ? `<img src="${esc(al.cover)}" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'ph'}))">` : '<div class="ph"></div>'}
        <div class="info"><div class="t">${esc(al.title)}</div><div class="a">${esc(al.artist)}${al.year ? ' · ' + esc(al.year) : ''} · ${al.trackCount} tracks <span class="badge src">${esc(al.source || '')}</span></div>
        <div class="tl">${al.tracks.map((t, i) => `<span>${i + 1}. ${esc(t.title)}</span>`).join('')}</div></div></div>`
    : `<div class="album-head none"><div class="info"><div class="a">${esc(state)}</div></div></div>`
  let body
  if (!shown.length) {
    const why = r.elapsed < 10 ? 'Waiting for results…'
      : !folders.length ? 'No folders found.'
        : !okFolders.length ? `No folders in ${WANT_LABEL[r.want]}. Tick “Show other formats” to see the rest.`
          : 'No folder has every track yet.'
    body = `<div class="empty">${why}</div>`
  } else {
    body = shown.map((f, i) => {
      const open = S.openFolders.has(f.id)
      const top = i === 0 && f.format_ok && (f.complete || !al)
      const pill = al ? `<span class="pill ${f.complete ? 'good' : f.matched / f.expected >= 0.6 ? 'mid' : 'bad'}" title="${f.missing.length ? 'Missing: ' + esc(f.missing.join(', ')) : 'Every track is here'}">${f.matched}/${f.expected} tracks</span>` : `<span class="pill">${f.files.length} files</span>`
      return `<div class="folder ${f.format_ok ? '' : 'weak'} ${top ? 'top' : ''} ${open ? 'open' : ''}" data-fold="${esc(f.id)}">
        <div class="frow"><span class="tw">${open ? '▾' : '▸'}</span>
          <span class="badge ${f.ext}">${esc(f.quality)}</span>
          <div class="fname"><span class="f" title="${esc(f.folder)}">${esc(f.name)}</span><span class="d">${esc(f.folder.split('\\').slice(-3, -1).join(' › '))}</span></div>
          ${pill}
          <span class="u" title="${esc(f.user)}">${esc(f.user)}</span>
          ${f.free_slot ? '<span class="slot free">free</span>' : `<span class="slot busy">queue ${f.queue}</span>`}
          <span class="r">${fmtSpeed(f.speed)}</span><span class="r">${fmtSize(f.size)}</span>
          <button class="tool small ${top ? 'primary' : ''}" data-dlfold="${esc(f.id)}">Download album</button></div>
        ${open ? `<div class="files">${f.files.map((h) => {
          const ti = f.track_of[h.id]
          return `<div class="file ${ti == null && al ? 'extra' : ''}"><span class="n">${ti != null ? ti + 1 : '·'}</span><span class="fn" title="${esc(h.path)}">${esc(h.name)}</span>${ti != null && al ? `<span class="m">${esc(al.tracks[ti].title)}</span>` : al ? '<span class="m muted">not on the album</span>' : '<span class="m"></span>'}<span class="r">${fmtDur(h.duration)}</span><span class="r">${fmtSize(h.size)}</span></div>`
        }).join('')}${f.missing.length ? `<div class="file missing"><span class="n">!</span><span class="fn">Missing: ${esc(f.missing.join(' · '))}</span></div>` : ''}<div class="hint muted">The whole folder is fetched from ${esc(f.user)} when you download, so files the search didn’t list come too.</div></div>` : ''}
      </div>`
    }).join('')
    if (strict && okFolders.length > complete.length) body += `<div class="empty small">${okFolders.length - complete.length} more folder(s) are missing tracks. Untick “Whole tracklist only” to see them.</div>`
  }
  box.innerHTML = head + `<div class="folders">${body}</div>`
}

// Cancel stops the transfer and deletes its files; the first click asks, the second does it.
const cancelArmed = new Set()
const cancelBusy = new Set()
function dlCancel (d) {
  if (cancelBusy.has(d.id)) return '<button class="tool small ghost" disabled>Cancelling…</button>'
  const armed = cancelArmed.has(d.id)
  return `<button class="tool small${armed ? ' danger' : ' ghost'}" data-cancel="${esc(d.id)}" title="Stop and delete the files this download already saved">${armed ? 'Delete files?' : 'Cancel'}</button>`
}

function renderDownloads () {
  const box = $('#slsk-downloads')
  const items = S.downloads
  if (!items.length) { box.innerHTML = '<div class="empty">Nothing downloading.</div>'; return }
  box.innerHTML = items.map((d) => {
    const label = { queued: 'Queued', connecting: 'Connecting', downloading: 'Downloading', complete: esc(d.importStatus || 'Done'), failed: 'Failed', aborted: 'Stopped', switching: 'Switching source' }
    const place = d.state === 'queued' && d.place ? ` · #${d.place} in their queue` : ''
    const pct = Math.round(d.progress * 100)
    if (d.album) {
      return `<div class="dl album"><div class="top"><span class="badge ${d.quality.startsWith('FLAC') ? 'flac' : 'mp3'}">${esc(d.quality)}</span><span class="badge alb">Album</span><span class="n" title="${esc(d.query)}">${esc(d.name)}</span>
      ${d.state === 'complete' ? (d.localPath ? `<button class="tool small" data-show="${esc(d.localPath)}">Show</button>` : '') : ['failed', 'aborted'].includes(d.state) ? `<button class="tool small" data-retry="${esc(d.id)}">Retry</button>${dlCancel(d)}` : `${dlCancel(d)}<button class="tool small ghost" data-abort="${esc(d.id)}" title="Stop (keep what's downloaded so you can retry)">✕</button>`}</div>
      ${['downloading', 'connecting', 'queued', 'listing'].includes(d.state) ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}
      <div class="meta"><span class="st ${d.state}">${d.state === 'listing' ? 'Listing folder' : (label[d.state] || d.state)}${d.state === 'downloading' ? ` ${pct}%` : ''}</span><span>${d.done}/${d.total} files</span><span>${esc(d.user)}</span><span>${fmtSize(d.size)}</span>${d.speed && d.state === 'downloading' ? `<span>${fmtSpeed(d.speed)}</span>` : ''}${d.attempts > 1 ? `<span>try ${d.attempts}</span>` : ''}${d.fallbacks ? `<span>${d.fallbacks} backup folder(s)</span>` : ''}</div>
      ${d.note ? `<div class="meta">${esc(d.note)}</div>` : ''}
      ${d.error && d.state !== 'complete' ? `<div class="err">${esc(d.error)}</div>` : ''}</div>`
    }
    return `<div class="dl"><div class="top"><span class="badge ${d.quality.startsWith('FLAC') ? 'flac' : 'mp3'}">${esc(d.quality)}</span><span class="n" title="${esc(d.name)}">${esc(d.query)}</span>
      ${d.state === 'complete' ? `<button class="tool small" data-show="${esc(d.localPath)}">Show</button>` : ['failed', 'aborted'].includes(d.state) ? `<button class="tool small" data-retry="${esc(d.id)}">Retry</button>${dlCancel(d)}` : `${dlCancel(d)}<button class="tool small ghost" data-abort="${esc(d.id)}" title="Stop (keep what's downloaded so you can retry)">✕</button>`}</div>
      ${['downloading', 'connecting', 'queued'].includes(d.state) ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}
      <div class="meta"><span class="st ${d.state}">${label[d.state] || d.state}${d.state === 'downloading' ? ` ${pct}%` : ''}</span><span>${esc(d.user)}</span><span>${fmtSize(d.size)}</span>${d.speed && d.state === 'downloading' ? `<span>${fmtSpeed(d.speed)}</span>` : ''}<span>${place}</span>${d.attempts > 1 ? `<span>try ${d.attempts}</span>` : ''}</div>
      ${d.note ? `<div class="meta">${esc(d.note)}</div>` : ''}
      ${d.error && d.state !== 'complete' ? `<div class="err">${esc(d.error)}</div>` : ''}</div>`
  }).join('')
}

let resultsTimer = null
function fetchResults () {
  if (resultsTimer || S.ticket == null) return
  resultsTimer = setTimeout(async () => {
    resultsTimer = null
    const ticket = S.ticket
    try {
      const results = await api.slsk_results(ticket)
      if (ticket === S.ticket) { S.results = results; renderResults() }
    } catch {}
  }, 400)
}

async function slskSearch () {
  const q = $('#slsk-q').value.trim()
  if (!q) return
  if (S.slsk.status !== 'online') return toast('Sign in to Soulseek first', 'warn')
  S.bestState = null
  const r = await call('slsk_search', q, S.want, S.mode)
  if (r.error) return toast(r.error, 'error')
  S.ticket = r.ticket
  S.openFolders.clear()
  S.resultLimit = 200
  $('#slsk-results').scrollTop = 0
  const p = await api.slsk_parse(q, S.mode)
  S.results = { query: p.query, want: S.want, mode: p.mode, hits: [], folders: [], total: 0, users: 0, elapsed: 0, albumState: p.mode === 'album' ? 'looking' : '' }
  renderResults()
  for (const ms of [2500, 6000, 12000, 20000]) setTimeout(fetchResults, ms)
}
async function slskBest (q = $('#slsk-q').value.trim()) {
  if (!q) return
  if (S.slsk.status !== 'online') return toast('Sign in to Soulseek first', 'warn')
  S.bestState = 'Finding the best match…'
  await call('slsk_get_best', q, S.want, S.mode)
}
// Mirrors soulseek.parse_entry, only for the live count under the list box.
function isAlbumLine (l) {
  return /^\s*(album|alb|a)\s*(:|\s[-–—])/i.test(l) || /[\(\[](album|lp|full album)[\)\]]\s*$/i.test(l) || /\s[-–—]\s*["“].+["”]\s*$/.test(l)
}
function openList () {
  const w = modal('Get best for a list', `<p class="muted" style="margin-top:0">One per line, as <b>Artist - Title</b>. Each gets the best ${WANT_LABEL[S.want]} match, which is downloaded, looked up and added to the tagger.</p>
    <p class="muted">For a whole album, write <code>album: Artist - Album</code>, <code>Artist - "Album"</code> or <code>Artist - Album [album]</code>. Album picks need a folder with the full tracklist from MusicBrainz, Deezer or iTunes.</p>
    <textarea class="list" id="list-q" placeholder="Steely Dan - Deacon Blues&#10;album: Mazzy Star - So Tonight That I Might See&#10;Radiohead - &quot;OK Computer&quot;"></textarea>
    <div class="muted" id="list-count" style="font-size:12px;margin-top:6px"></div>`,
    { footer: '<button class="tool" data-close2>Cancel</button><button class="tool primary" id="list-go">Get all</button>' })
  const ta = $('#list-q', w)
  const lines = () => ta.value.split('\n').map((x) => x.trim()).filter(Boolean)
  const count = () => {
    const l = lines(); const a = l.filter(isAlbumLine).length; const s = l.length - a
    $('#list-count', w).textContent = l.length ? [s && `${s} song${s === 1 ? '' : 's'}`, a && `${a} album${a === 1 ? '' : 's'}`].filter(Boolean).join(', ') : ''
  }
  ta.addEventListener('input', count)
  $('[data-close2]', w).onclick = () => w.close()
  $('#list-go', w).onclick = async () => {
    const l = lines()
    if (!l.length) return
    w.close()
    toast(`Getting ${$('#list-count', w).textContent || l.length + ' item(s)'}…`)
    let delay = 0
    for (const q of l) {
      setTimeout(() => api.slsk_get_best(q, S.want, 'song').catch((e) => toast(e.message, 'error')), delay)
      delay += isAlbumLine(q) ? 5000 : 2500
    }
  }
}

// ------------------------------------------------------------------ events
function onEvents (list) {
  let tree = false
  for (const { kind, payload } of list) {
    switch (kind) {
      case 'folder': {
        const had = S.folders.has(payload.id)
        S.folders.set(payload.id, payload)
        tree = true
        break
      }
      case 'removed':
        for (const id of payload.ids) S.folders.delete(id)
        tree = true
        break
      case 'queue': S.queue = payload; renderStatus(); break
      case 'status': S.status = payload.text; renderStatus(); break
      case 'toast': toast(payload.text, payload.level); break
      case 'slsk-status': S.slsk = payload; renderSlsk(); break
      case 'slsk-results': if (payload.ticket === S.ticket) fetchResults(); break
      case 'slsk-downloads': S.downloads = payload.items; renderDownloads(); break
      case 'slsk-best':
        if (payload.ticket != null && (S.ticket == null || payload.state === 'searching')) { S.ticket = payload.ticket; S.results = S.results && S.results.query === payload.query ? S.results : { query: payload.query, want: S.want, mode: payload.mode || 'song', hits: [], folders: [], total: 0, users: 0, elapsed: 0, albumState: payload.mode === 'album' ? 'looking' : '' } }
        S.bestState = { searching: 'Finding the best match…', downloading: 'Best match is downloading', none: 'No good match', error: 'Something went wrong' }[payload.state]
        fetchResults()
        renderResults()
        break
    }
  }
  if (tree) {
    for (const id of [...S.sel]) if (!trackById(id)) S.sel.delete(id)
    render()
  }
}
function connectEvents () {
  const es = new EventSource(`/m/events?t=${TOKEN}`)
  es.onopen = () => call('files_ready')
  es.onmessage = (e) => { try { onEvents(JSON.parse(e.data)) } catch (err) { console.error(err) } }
  es.onerror = () => { es.close(); setTimeout(connectEvents, 1500) }
}

// ------------------------------------------------------------------ wiring
function bindSplitters () {
  $$('[data-split]').forEach((el) => {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const v = el.dataset.split === 'v'
      const panes = $('#panes').getBoundingClientRect()
      const move = (m) => {
        if (v) document.documentElement.style.setProperty('--files-w', `${Math.max(240, Math.min(panes.width - 320, m.clientX - panes.left - 10))}px`)
        else document.documentElement.style.setProperty('--details-h', `${Math.max(200, Math.min(innerHeight - 260, innerHeight - m.clientY - 34))}px`)
      }
      const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); localStorage.setItem('layout', JSON.stringify({ f: getComputedStyle(document.documentElement).getPropertyValue('--files-w'), d: getComputedStyle(document.documentElement).getPropertyValue('--details-h') })) }
      addEventListener('mousemove', move)
      addEventListener('mouseup', up)
    })
  })
  try {
    const l = JSON.parse(localStorage.getItem('layout') || '{}')
    if (l.f) document.documentElement.style.setProperty('--files-w', l.f.trim())
    if (l.d) document.documentElement.style.setProperty('--details-h', l.d.trim())
  } catch {}
}

function switchTab (tab) {
  S.tab = tab
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab))
  $('#view-tagger').classList.toggle('on', tab === 'tagger')
  $('#view-soulseek').classList.toggle('on', tab !== 'tagger')
  $('#auto-main').hidden = tab !== 'auto'
  $('#manual-main').hidden = tab !== 'soulseek'
  $('#tagger-tools').style.display = tab === 'tagger' ? '' : 'none'
  if (tab !== 'tagger') {
    renderSlsk()
    $(tab === 'auto' ? '#auto-q' : '#slsk-q').focus()
  }
}

async function boot () {
  bindSplitters()
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]')
    if (b && !b.closest('.menu')) act(b.dataset.act, e)
  })
  $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) switchTab(b.dataset.tab) })
  for (const id of ['#files-tree', '#albums-tree']) {
    $(id).addEventListener('click', onTreeClick)
    $(id).addEventListener('dblclick', onTreeDbl)
    $(id).addEventListener('contextmenu', onContext)
  }
  $('#files-filter').addEventListener('input', (e) => { S.filterFiles = e.target.value; render() })
  $('#albums-filter').addEventListener('input', (e) => { S.filterAlbums = e.target.value; render() })
  const det = $('#details')
  det.addEventListener('change', (e) => {
    const c = e.target.closest('[data-accept]')
    if (c) call('set_accepted', [...S.sel], c.dataset.accept, c.checked)
  })
  det.addEventListener('dblclick', (e) => {
    const td = e.target.closest('[data-edit]')
    if (td && S.editing !== td.dataset.edit) { S.editing = td.dataset.edit; renderDetails() }
  })
  det.addEventListener('keydown', (e) => {
    if (e.target.id !== 'edit-input') return
    if (e.key === 'Enter') commitEdit(S.editing, e.target.value)
    if (e.key === 'Escape') { S.editing = null; renderDetails() }
    if (e.key === 'Tab') {
      e.preventDefault()
      const k = S.editing
      const i = MAIN_FIELDS.indexOf(k)
      commitEdit(k, e.target.value).then(() => { S.editing = MAIN_FIELDS[(i + (e.shiftKey ? -1 : 1) + MAIN_FIELDS.length) % MAIN_FIELDS.length]; renderDetails() })
    }
  })
  det.addEventListener('focusout', (e) => {
    if (e.target.id === 'edit-input' && S.editing) {
      const k = S.editing
      const v = e.target.value
      const placeholderMixed = e.target.placeholder && !v
      if (placeholderMixed) { S.editing = null; renderDetails() } else commitEdit(k, v)
    }
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('#menu-root').innerHTML = ''; const m = $$('.modal-back').pop(); if (m) m.close() }
    if (e.target.matches('input, textarea, select')) return
    const ctrl = e.ctrlKey || e.metaKey
    if (S.tab === 'tagger') {
      if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); act('add-folder') }
      if (ctrl && e.key.toLowerCase() === 'l') { e.preventDefault(); act('lookup') }
      if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); act('save') }
      if (ctrl && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        allTracks().forEach(({ t }) => S.sel.add(t.id))
        render()
      }
      if (e.key === 'Delete') act('remove')
      if (e.key === ' ' && S.sel.size === 1) { e.preventDefault(); togglePreview([...S.sel][0]) }
    }
  })
  // Soulseek
  $('#auto-search').onsubmit = searchWeb
  $('#auto-list').onclick = previewRelease
  $('#auto-best').onclick = () => getRelease(false)
  $('#auto-browse').onclick = () => getRelease(true)
  $('#auto-want').onclick = e => {
    const button = e.target.closest('[data-want]')
    if (button) { S.want = button.dataset.want; auto.message = ''; renderAuto() }
  }
  $('#slsk-want').addEventListener('click', (e) => { const b = e.target.closest('[data-want]'); if (b) { S.want = b.dataset.want; renderSlsk(); if (S.results) fetchResults() } })
  $('#slsk-mode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]'); if (!b) return
    S.mode = b.dataset.mode
    $('#slsk-q').placeholder = S.mode === 'album' ? 'Artist - Album' : 'Artist - Title'
    renderSlsk(); $('#slsk-q').focus()
  })
  $('#slsk-complete').addEventListener('change', (e) => { S.completeOnly = e.target.checked; renderResults() })
  $('#slsk-group').onchange = () => { $('#slsk-results').scrollTop = 0; renderResults() }
  $('#slsk-results').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('[data-song]')
    if (!row) return
    e.preventDefault()
    const hit = S.results.hits.find(h => h.id === row.dataset.song)
    const ticket = S.ticket
    const query = S.results.query
    const items = [['Download folder (.' + hit.ext + ')', () => downloadResultFolder(ticket, hit.id, hit)]]
    if (!row.classList.contains('directory')) items.unshift(['Download file', () => call('slsk_download', hit, query)])
    menu(e.clientX, e.clientY, items)
  })
  $('#slsk-results').addEventListener('click', async (e) => {
    if (e.target.closest('[data-more]')) { S.resultLimit += 200; renderResults(); return }
    const dl = e.target.closest('[data-dlfold]')
    if (dl) {
      const id = dl.dataset.dlfold
      await downloadResultFolder(S.ticket, id, S.results.hits?.find(h => h.id === id))
      return
    }
    const directory = e.target.closest('.directory')
    if (directory) {
      const key = songFolderKey(S.results.hits.find(h => h.id === directory.dataset.song))
      S.openFolders.has(key) ? S.openFolders.delete(key) : S.openFolders.add(key)
      renderResults()
      return
    }
    const row = e.target.closest('.folder .frow')
    if (row) {
      const id = row.parentElement.dataset.fold
      S.openFolders.has(id) ? S.openFolders.delete(id) : S.openFolders.add(id)
      renderResults()
    }
  })
  $('#slsk-search-btn').onclick = slskSearch
  $('#slsk-best-btn').onclick = () => slskBest()
  $('#slsk-list-btn').onclick = openList
  $('#slsk-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.shiftKey ? slskBest() : slskSearch() })
  $('#slsk-showall').onchange = (e) => { S.showAll = e.target.checked; renderResults() }
  $('#slsk-clear').onclick = () => call('slsk_clear')
  $('#slsk-results').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-dl]')
    if (!b) return
    const h = S.results.hits.find((x) => x.id === b.dataset.dl)
    b.disabled = true
    const label = b.textContent
    b.textContent = 'Starting…'
    if (await call('slsk_download', h, S.results.query)) b.textContent = 'Queued'
    else { b.disabled = false; b.textContent = label }
  })
  $('#slsk-downloads').addEventListener('click', (e) => {
    const a = e.target.closest('[data-abort]')
    const c = e.target.closest('[data-cancel]')
    if (c) {
      const id = c.dataset.cancel
      if (cancelArmed.has(id)) {
        cancelArmed.delete(id)
        cancelBusy.add(id)
        renderDownloads()
        call('slsk_cancel', id).finally(() => { cancelBusy.delete(id); renderDownloads() })
      } else {
        cancelArmed.add(id)
        renderDownloads()
        setTimeout(() => { if (cancelArmed.delete(id)) renderDownloads() }, 4000)
      }
    }
    const r = e.target.closest('[data-retry]')
    const s = e.target.closest('[data-show]')
    if (a) call('slsk_abort', a.dataset.abort)
    if (r) call('slsk_retry', r.dataset.retry)
    if (s) {
      const album = [...S.folders.values()].find(f => f.folder === s.dataset.show)
      if (album) {
        switchTab('tagger')
        S.sel = new Set(album.tracks.map(t => t.id))
        S.selNodes.clear()
        render()
        return
      }
      const found = allTracks().find(({ t }) => t.path === s.dataset.show || t.lastResult && t.path.endsWith(s.dataset.show.split('\\').pop()))
      switchTab('tagger')
      if (found) { S.sel = new Set([found.t.id]); S.selNodes.clear(); render() }
    }
  })
  // Drag and drop (the desktop window passes real paths through the API)
  document.addEventListener('dragover', (e) => e.preventDefault())
  document.addEventListener('drop', (e) => e.preventDefault())

  const init = await api.init()
  S.settings = init.settings
  S.fields = init.fields
  S.labels = init.fieldLabels
  S.queue = init.queue
  S.slsk = init.slsk
  S.hasPassword = init.hasPassword
  S.downloads = init.downloads
  S.defaultDownloadDir = init.defaultDownloadDir
  S.want = init.settings.soulseek.preferred_format || 'flac'
  for (const f of init.folders) S.folders.set(f.id, f)
  connectEvents()
  render()
  renderSlsk()
}

boot()
