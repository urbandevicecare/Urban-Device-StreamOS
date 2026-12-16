const $ = selector => document.querySelector(selector)
const make = (parent, tag, text, className) => {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  parent.appendChild(node)
  return node
}
const button = (parent, title, click) => {
  const node = make(parent, 'button', title)
  node.onclick = click
  return node
}
const paths = {
  play: 'M6 4l14 8-14 8Z',
  add: 'M12 4v16M4 12h16',
  saved: 'M4 12l5 5L20 6',
  preview: 'M2 5h20v14H2ZM10 9l5 3-5 3Z',
  details: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20M12 11v5M12 7.5v.5',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 1 0 0-14M15 15l6 6'
}
function withIcon(node, name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  const path = document.createElementNS(svg.namespaceURI,'path')
  svg.setAttribute('viewBox','0 0 24 24')
  svg.setAttribute('aria-hidden','true')
  path.setAttribute('d', paths[name])
  if (name === 'play') path.setAttribute('fill','currentColor')
  svg.append(path)
  node.prepend(svg)
}
const saved = new Set(JSON.parse(localStorage.getItem('watchlist') || '[]'))
const tabs = ['Search', 'Home', 'Live TV', 'Movies', 'Series', 'Anime', 'My List']
const header = tabs.map(name => button($('nav'), name, () => {
  if (name === 'Search') search()
  else browse(name)
}))
withIcon(header[0], 'search')
header.push($('#youtube'), $('#settings'))
let catalog = [], progress = {}, rows = [], active, section = 'Home', query = ''
let modal = null
const images = new Map()
const resume = item => progress[item.id]
const play = (item, restart = false) => {
  stopPreview()
  AndroidHub.playLibraryItem(item.id, restart)
}
let clip = null, previewTimer = null
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
function stopPreview() {
  clearTimeout(previewTimer)
  const old = clip
  clip = null
  $('#trailer').hidden = true
  if (!old) return
  old.pause()
  old.removeAttribute('src')
  old.load()
  old.remove()
}
function preview(item, expanded) {
  stopPreview()
  if (active !== item || modal || document.hidden || !item.preview) return
  const node = document.createElement('video')
  clip = node
  node.muted = true
  node.playsInline = true
  node.tabIndex = -1
  if (expanded) {
    $('#caption').textContent = item.title + '    •    Preview     |     OK  Play title     •     Back  Close'
    $('#meter').style.transform = 'scaleX(0)'
    $('#trailer').hidden = false
    $('#trailer').prepend(node)
    node.ontimeupdate = () => {
      if (clip === node && node.duration) $('#meter').style.transform = 'scaleX(' + node.currentTime / node.duration + ')'
    }
  } else $('#art').append(node)
  node.onplaying = () => node.classList.add('ready')
  node.onended = () => {
    if (clip !== node) return
    if (expanded) stopPreview()
    else {
      node.classList.remove('ready')
      previewTimer = setTimeout(stopPreview, 420)
    }
  }
  const failed = () => {
    if (clip !== node) return
    stopPreview()
    if (expanded) sheet('Preview unavailable', item.title, [['Close', () => {}]])
  }
  node.onerror = failed
  node.src = item.preview
  node.play().catch(failed)
}
function schedulePreview(item) {
  stopPreview()
  if (item?.preview && !reduced.matches && localStorage.getItem('previews') !== 'off') {
    previewTimer = setTimeout(() => preview(item, false), 1750)
  }
}
document.addEventListener('visibilitychange', stopPreview)
window.addEventListener('pagehide', stopPreview)
header.forEach(node => node.addEventListener('focus', stopPreview))
const minutes = item => Math.ceil((resume(item).duration - resume(item).position) / 60000)
function nodeFocus(node) { if (node) node.focus({preventScroll:true}) }
function picture(parent, item) {
  if (!item.art) return make(parent, 'div', 'DW', 'live')
  const image = make(parent, 'img')
  image.alt = ''
  image.src = item.art
  return image
}
function feature(item) {
  if (active !== item && !reduced.matches && $('main').animate) {
    $('main').animate([{opacity:.55, transform:'translateY(6px)'},{opacity:1, transform:'none'}],
      {duration:210, easing:'ease-out'})
  }
  active = item
  schedulePreview(item)
  const watched = item && resume(item)
  const seconds = item?.durationSeconds
  const duration = seconds ? Math.floor(seconds/60) + 'm ' + (seconds % 60) + 's' : ''
  $('#duration').textContent = watched ? minutes(item) + ' min left' : duration
  $('#watchProgress').hidden = !watched
  if (watched) $('#watchProgress span').style.width = 100 * watched.position / watched.duration + '%'
  images.forEach((img, id) => img.classList.toggle('selected', id === item?.id))
  $('#actions').replaceChildren()
  $('#category').textContent = item ? item.category : section
  $('h1').textContent = item ? item.title : section === 'Search' ? 'No matches' : 'Nothing saved'
  $('#summary').textContent = item ? item.summary : section === 'Search'
    ? 'Try another title or search by category.' : 'Choose + My List on a title to save it here on this TV.'
  if (!item) {
    button($('#actions'), section === 'Search' ? 'Search again' : 'Browse titles',
      () => section === 'Search' ? search() : browse('Home'))
    return
  }
  button($('#actions'), item.live ? 'Watch live' : resume(item) ? 'Resume' : 'Play', () => play(item))
  button($('#actions'), 'My List', () => {
    if (saved.has(item.id)) saved.delete(item.id)
    else saved.add(item.id)
    localStorage.setItem('watchlist', JSON.stringify([...saved]))
    browse(section, item.id, 1)
  })
  if (item.preview) button($('#actions'), 'Preview', () => preview(item, true))
  button($('#actions'), 'Details', () => {
    const choices = [[resume(item) ? 'Resume' : 'Play', () => play(item)]]
    if (resume(item)) choices.push(['Start over', () => play(item, true)])
    if (item.preview) choices.push(['Preview', () => preview(item, true)])
    choices.push(['Close', () => {}])
    sheet(item.title, [item.summary, item.credit].join('\n\n'), choices)
    const box = $('#sheet')
    box.classList.add('detail')
    const backdrop = make(box, 'div', '', 'backdrop')
    picture(backdrop, item)
    const meta = make(box, 'small', [item.category, duration].filter(Boolean).join('   •   '))
    box.prepend(backdrop,meta)
  })
  const icons = ['play', saved.has(item.id) ? 'saved' : 'add', ...(item.preview ? ['preview'] : []), 'details']
  Array.from($('#actions').children).forEach((node,i) => withIcon(node,icons[i]))
  $('#actions').children[1].setAttribute('aria-pressed', String(saved.has(item.id)))
}
function browse(name, preferred, actionIndex = 0) {
  section = name
  header.forEach((node, i) => node.classList.toggle('active', tabs[i] === name))
  const shelves = $('#shelves')
  shelves.replaceChildren()
  shelves.style.transform = ''
  rows = [header, []]
  const items = catalog.filter(item => {
    if (name === 'Home') return true
    if (name === 'My List') return saved.has(item.id)
    if (name === 'Search') {
      const text = [item.title, item.category, item.section].join(' ').toLowerCase()
      return query.trim().toLowerCase().split(/\s+/).every(word => text.includes(word))
    }
    return item.section === name
  })
  const ongoing = items.filter(resume).sort((a,b) => resume(b).updated - resume(a).updated)
  const shelf = (heading, titles) => {
    if (!titles.length) return
    const group = make(shelves, 'section')
    make(group, 'h2', heading)
    const cards = make(group, 'div', '', 'cards')
    const rowIndex = rows.length
    const nodes = titles.map((item, index) => {
      const card = button(cards, '', () => play(item))
      card.className = 'card'
      card.dataset.id = item.id
      picture(card, item)
      make(card, 'label', item.title)
      make(card, 'small', item.live ? '● LIVE' : resume(item) ? minutes(item) + ' min left' : item.section)
      if (saved.has(item.id)) withIcon(make(card, 'em'), 'saved')
      if (resume(item)) make(card, 'span').style.width = 100 * resume(item).position / resume(item).duration + '%'
      card.onfocus = () => {
        shelves.style.transform = 'translateY(-' + (rowIndex - 2) * 31 + 'vh)'
        cards.style.transform = 'translateX(-' + Math.max(0,index-3) * 23 + 'vw)'
        feature(item)
        rows[1] = [...$('#actions').children]
      }
      return card
    })
    rows.push(nodes)
  }
  shelf(name === 'Home' ? 'Watch now' : name === 'Search' ? 'Results for “' + query + '”' : name, items)
  if (name === 'Home') {
    shelf('Continue watching', ongoing)
    shelf('My List', items.filter(item => saved.has(item.id)))
  }
  const featured = items.find(i => i.id === preferred) || ongoing[0] || items[0]
  feature(featured)
  rows[1] = [...$('#actions').children]
  nodeFocus(rows[1][actionIndex] || rows[1][0])
}
function closeSheet() {
  if (!modal) return
  const node = modal.returnTo
  modal = null
  $('aside').hidden = true
  nodeFocus(node)
}
function sheet(title, text, choices, keyboard = false) {
  stopPreview()
  const box = $('#sheet')
  const returnTo = document.activeElement
  box.classList.remove('detail')
  box.replaceChildren()
  make(box, 'h2', title)
  const description = make(box, 'p', text)
  const grid = []
  if (keyboard) {
    const keys = make(box, 'div', '', 'keyboard')
    const update = value => { query = value.slice(0,32); description.textContent = query || 'Enter a title' }
    for (const char of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
      if (keys.childElementCount % 9 === 0) grid.push([])
      grid[grid.length - 1].push(button(keys, char, () => update(query + char)))
    }
    grid.push([button(box, 'Space', () => update(query + ' ')),button(box, 'Delete', () => update(query.slice(0,-1))),
      button(box, 'Clear', () => update(''))])
  }
  const controls = choices.map(([name, fn]) => button(box, name, () => { closeSheet(); fn() }))
  if (keyboard) grid[grid.length - 1].push(...controls)
  else {
    const byLine = new Map()
    $('aside').hidden = false
    for (const control of controls) {
      if (!byLine.has(control.offsetTop)) byLine.set(control.offsetTop, [])
      byLine.get(control.offsetTop).push(control)
    }
    grid.push(...byLine.values())
  }
  modal = { rows:grid, returnTo, keyboard }
  $('aside').hidden = false
  nodeFocus(grid[0][0])
}
function search() {
  sheet('Search', query || 'Enter a title', [
    ['Search', () => browse('Search')],
    ['YouTube ↗', () => AndroidHub.searchYoutube(query.trim())]
  ], true)
}
document.addEventListener('keydown', event => {
  if (!modal?.keyboard) return
  if (/^[A-Za-z0-9 ]$/.test(event.key)) query = (query + event.key.toUpperCase()).slice(0,32)
  else if (event.key === 'Backspace') query = query.slice(0,-1)
  else return
  event.preventDefault()
  $('#sheet p').textContent = query || 'Enter a title'
})
$('#youtube').onclick = () => AndroidHub.switchToYouTubeTV()
$('#settings').onclick = () => sheet('StreamOS', 'Playback   •   Left and Right skip 10 seconds. Down opens quality, audio and available subtitles. Up shows performance.\n\nYouTube opens the official TV app. If unsupported, check for an update in Google Play.', [
  ['Previews ' + (localStorage.getItem('previews') === 'off' ? 'off' : 'on'), () => {
    localStorage.setItem('previews', localStorage.getItem('previews') === 'off' ? 'on' : 'off')
    $('#settings').click()
  }],
  ['Connect server', () => AndroidHub.configureStreamOsUrl()],
  ['YouTube updates', () => AndroidHub.youtubeStore()],
  ['Close', () => {}]
])
window.__streamos_dpad = dir => {
  if (!$('#trailer').hidden) return
  const grid = modal?.rows || rows
  const current = document.activeElement
  const y = grid.findIndex(row => row.includes(current))
  if (y < 0) return nodeFocus(grid[0]?.[0])
  const x = grid[y].indexOf(current)
  const dy = dir === 'up' ? -1 : dir === 'down' ? 1 : 0
  const dx = dir === 'left' ? -1 : dir === 'right' ? 1 : 0
  const next = grid[y + dy]
  if (!next) return
  if (!modal && y === 1 && dy === -1) {
    $('#shelves').style.transform = ''
    return nodeFocus(header[tabs.indexOf(section)])
  }
  if (!modal && y === 1 && dy === 1) {
    return nodeFocus(next.find(card => card.dataset.id === active?.id) || next[0])
  }
  if (!modal && y === 2 && dy === -1) return nodeFocus(rows[1][0])
  nodeFocus(next[Math.min(next.length - 1, Math.max(0,x + dx))])
}
window.__streamos_activate = () => { $('#trailer').hidden ? document.activeElement?.click() : play(active); return 'handled' }
window.handleBack = () => {
  if (!$('#trailer').hidden) stopPreview()
  else if (modal) closeSheet()
  else if (section !== 'Home') browse('Home')
  else if (document.activeElement !== rows[1]?.[0]) {
    browse('Home', active?.id)
  } else AndroidHub.libraryBack()
  return true
}
window.updateProgress = (data, lastPlayed) => {
  progress = data
  if (catalog.length && !modal && !header.includes(document.activeElement)) browse(section, lastPlayed || active?.id)
}
fetch('catalog.json').then(res => res.json()).then(data => {
  catalog = data
  catalog.forEach(item => images.set(item.id, picture($('#art'), item)))
  browse('Home')
}).catch(() => { $('#summary').textContent = 'Could not open the library. Please reopen StreamOS.' })
