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
  const svg = $('#iconTemplate').content.firstElementChild.cloneNode(false)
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
$('#surprise').onclick = () => surprise()
header.push($('#surprise'), $('#youtube'), $('#settings'), $('#profile'))
let catalog = [], progress = {}, rows = [], active, section = 'Home', query = ''
let modal = null
const images = new Map()
const resume = item => progress[item.id]
const play = (item, restart = false) => {
  stopPreview()
  const start = rewind => {
    markEpisodeSeen(item)
    AndroidHub.playLibraryItem(item.id, restart, rewind)
  }
  if (!restart && resume(item)?.night) {
    sheet('Welcome back',item.title+'   ·   Night Cinema stopped here.',[
      ['Resume',()=>start(false)],['Rewind 30 seconds',()=>start(true)],['Cancel',()=>{}]
    ])
  } else start(false)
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
  const release = () => {
    old.removeAttribute('src')
    old.load()
    old.remove()
  }
  if (old.parentElement === $('#art') && !reduced.matches && old.classList.contains('ready')) {
    old.classList.remove('ready')
    setTimeout(release,420)
  } else release()
}
function preview(item, expanded) {
  stopPreview()
  if (tv.child || !catalog.includes(item) || active !== item || modal || document.hidden || !item.preview) return
  const node = document.createElement('video')
  clip = node
  node.muted = true
  node.playsInline = true
  node.tabIndex = -1
  if (expanded) {
    $('#caption').textContent = item.title + '    •    '+advisory(item)+'    •    Preview     |     OK  Play title     •     Back  Close'
    $('#meter').style.transform = 'scaleX(0)'
    $('#trailer').hidden = false
    $('#trailer').prepend(node)
    node.ontimeupdate = () => {
      if (clip === node && node.duration) $('#meter').style.transform = 'scaleX(' + node.currentTime / node.duration + ')'
    }
  } else $('#art').append(node)
  node.onplaying = () => { if (clip === node) node.classList.add('ready') }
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
  if (!item.art && !item.logo) return make(parent,'div',item.id==='dw'?'DW':item.title,'live')
  const image = make(parent, 'img')
  if (parent.classList.contains('card')) image.loading='lazy'
  image.decoding='async'
  image.alt = ''
  image.src = item.art || item.logo
  return image
}
function feature(item) {
  if (active !== item && !reduced.matches && $('main').animate) {
    $('main').animate([{opacity:.55, transform:'translateY(6px)'},{opacity:1, transform:'none'}],
      {duration:210, easing:'ease-out'})
  }
  active = item
  showSpotlight(item)
  schedulePreview(item)
  const watched = item && resume(item)
  const seconds = item?.durationSeconds
  const duration = seconds ? Math.floor(seconds/60) + 'm ' + (seconds % 60) + 's' : ''
  $('#duration').textContent = watched ? minutes(item) + ' min left' : duration
  $('#watchProgress').hidden = !watched
  if (watched) $('#watchProgress span').style.width = 100 * watched.position / watched.duration + '%'
  backdrop(item)
  $('#actions').replaceChildren()
  $('#meta .rating')?.remove()
  if(item) make($('#meta'),'b',rating(item).label,'rating').dataset.tier=rating(item).tier
  $('#category').textContent = item ? item.category : section
  $('h1').textContent = item ? item.title : section === 'Search' ? 'No matches' : 'Nothing saved'
  $('#summary').textContent = item ? item.summary : section === 'Search'
    ? 'Try another title or search by category.' : 'Choose + My List on a title to save it here on this TV.'
  if (!item && tv.child && section==='Home') {
    $('#category').textContent='STREAMOS KIDS'
    $('h1').textContent=tv.blocked || 'Hello, '+viewers[viewer].name+'!'
    $('#summary').textContent=tv.blocked ? 'Take a break. Your stories will be here later.' : 'Pick a challenge below. Videos will appear here when they have a verified rating that fits your profile.'
    if(!tv.blocked) button($('#actions'),'Let’s play',()=>lesson(topics[0]))
    button($('#actions'),'Switch profile',showViewers)
    button($('#actions'),'Parents',familySettings)
    return
  }
  if (!item) {
    button($('#actions'), section === 'Search' ? 'Search again' : 'Browse titles',
      () => section === 'Search' ? search() : browse('Home'))
    return
  }
  button($('#actions'), item.live ? 'Watch live' : resume(item) ? 'Resume' : 'Play', () => play(item))
  button($('#actions'), 'My List', () => {
    if (saved.has(item.id)) saved.delete(item.id)
    else saved.add(item.id)
    localStorage.setItem(listKey(), JSON.stringify([...saved]))
    browse(section, item.id, 1)
  })
  if (item.live) {
    button($('#actions'),'TV guide',()=>guide('guide'))
    button($('#actions'),'Sports',()=>guide('sports'))
  }
  if (item.preview) button($('#actions'), 'Preview', () => preview(item, true))
  button($('#actions'), 'Details', () => details(item, duration)).className = 'detailsButton'
  const icons = ['play', saved.has(item.id) ? 'saved' : 'add', ...(item.live ? ['preview','preview'] : []), ...(item.preview ? ['preview'] : []), 'details']
  Array.from($('#actions').children).forEach((node,i) => withIcon(node,icons[i]))
  $('#actions').children[1].setAttribute('aria-pressed', String(saved.has(item.id)))
}
function decorateCard(card, item) {
  card.className = 'card'
  card.dataset.id = item.id
  picture(card, item)
  make(card, 'label', item.title)
  make(card,'b',rating(item).label,'rating').dataset.tier=rating(item).tier
  const status=make(card, 'small', item.live ? '● LIVE' : available(item) ? '↓ Offline' : resume(item) ? minutes(item) + ' min left' : item.section)
  if(status.textContent===item.section) status.className='genre'
  if (saved.has(item.id)) withIcon(make(card, 'em'), 'saved')
  if (resume(item)) make(card, 'span').style.width = 100 * resume(item).position / resume(item).duration + '%'
}
function browse(name, preferred, actionIndex = 0) {
  section = name
  header.forEach((node, i) => node.classList.toggle('active', tabs[i] === name))
  const shelves = $('#shelves')
  shelves.replaceChildren()
  shelves.style.transform = ''
  rows = [header.filter(node=>!node.hidden), []]
  const items = name === 'Search' ? matches(query) : catalog.filter(item => {
    if (name === 'Home') return true
    if (name === 'My List') return saved.has(item.id)
    return item.section === name
  })
  const ongoing = items.filter(resume).sort((a,b) => resume(b).updated - resume(a).updated)
  const shelf = (heading, titles, ranked = false) => {
    if (!titles.length) return
    const group = make(shelves, 'section')
    make(group, 'h2', heading)
    if (heading.endsWith(' collection')) group.classList.add('collection')
    const cards = make(group, 'div', '', 'cards')
    const rowIndex = rows.length
    const nodes = titles.map((item, index) => {
      const card = button(cards, '', () => play(item))
      decorateCard(card, item)
      if (ranked) {
        card.classList.add('ranked')
        make(card,'strong',String(index+1),'rank')
      }
      card.onfocus = () => {
        shelves.style.transform = 'translateY(-' + (rowIndex - 2) * (tv.child?34:31) + 'vh)'
        cards.style.transform = 'translateX(-' + Math.max(0,index-(tv.child?2:3)) * (tv.child?30:23) + 'vw)'
        feature(item)
        rows[1] = [...$('#actions').children]
      }
      return card
    })
    rows.push(nodes)
  }
  if (name !== 'Home') shelf(name === 'Search' ? 'Results for “' + query + '”' : name, items)
  if (name==='Home') showHome(items,shelf,ongoing)
  if (name==='Home' && tv.child && !tv.blocked) learningRow(shelves)
  if (name==='Live TV') native('guide')
  if (name==='Live TV') shelf('Favourite channels',items.filter(i=>saved.has(i.id)))
  const alerts = name === 'Home' ? newEpisodes() : []
  $('#alerts').textContent = alerts.length ? 'New episode · '+alerts[0].title : ''
  checkReminders()
  const featured = items.find(i => i.id === preferred) || ongoing[0] || items[0]
  feature(featured)
  rows[1] = [...$('#actions').children]
  nodeFocus(rows[1][actionIndex] || rows[1][0])
}
function closeSheet() {
  if (!modal) return
  const node = modal.returnTo
  modal = null
  $("#sheet").classList.remove("people")
  $('#finder').hidden = true
  $('aside').hidden = true
  nodeFocus(node)
}
function sheet(title, text, choices) {
  stopPreview()
  const box = $('#sheet')
  const returnTo = document.activeElement
  box.className = ''
  box.replaceChildren()
  make(box, 'h2', title)
  make(box, 'p', text)
  const controls = choices.map(([name, fn]) => button(box, name, () => { closeSheet(); fn() }))
  const byLine = new Map()
  $('aside').hidden = false
  for (const control of controls) {
    if (!byLine.has(control.offsetTop)) byLine.set(control.offsetTop, [])
    byLine.get(control.offsetTop).push(control)
  }
  modal = { rows:[...byLine.values()], returnTo }
  nodeFocus(controls[0])
}
$('#youtube').onclick = () => AndroidHub.switchToYouTubeTV()
$('#settings').onclick = () => tv.child ? familySettings() : native('settings')
window.__streamos_dpad = dir => {
  if (wake()) return true
  cancelSpotlight()
  if (!$('#trailer').hidden) return
  if (modal?.finder) return moveSearch(dir)
  const grid = modal?.rows || rows
  const current = document.activeElement
  const y = grid.findIndex(row => row.includes(current))
  if (y < 0) return nodeFocus(grid[0]?.[0])
  const x = grid[y].indexOf(current)
  const dy = dir === 'up' ? -1 : dir === 'down' ? 1 : 0
  const dx = dir === 'left' ? -1 : dir === 'right' ? 1 : 0
  if (!modal && y === 1 && dy === -1) {
    $('#shelves').style.transform = ''
    return nodeFocus(header[tabs.indexOf(section)])
  }
  if (!modal && y === 0 && dy === 1) return nodeFocus(rows[1][0])
  const next = grid[y + dy]
  if (!next) return
  if (!modal && y === 1 && dy === 1) {
    return nodeFocus(next.find(card => card.dataset.id === active?.id) || next[0])
  }
  if (!modal && y === 2 && dy === -1) return nodeFocus(rows[1][0])
  nodeFocus(next[Math.min(next.length - 1, Math.max(0,x + dx))])
}
window.__streamos_activate = held => {
  if (wake()) return 'handled'
  cancelSpotlight()
  if (!$('#trailer').hidden) play(active)
  else if (held && !modal && active && (document.activeElement?.classList.contains('card') || $('#actions').contains(document.activeElement))) quick(active)
  else document.activeElement?.click()
  return 'handled'
}
window.handleBack = () => {
  if (wake()) return true
  cancelSpotlight()
  if (!$('#trailer').hidden) stopPreview()
  else if (modal) closeSheet()
  else if (header.includes(document.activeElement)) nodeFocus(rows[1][0])
  else if (section !== 'Home') browse('Home')
  else if (document.activeElement !== rows[1]?.[0]) {
    browse('Home', active?.id)
  } else AndroidHub.libraryBack()
  return true
}
window.addEventListener('DOMContentLoaded', loadLibrary)
function loadLibrary() {
  fetch('catalog.json').then(res => res.json()).then(data => {
    allTitles = data
    refreshLibrary()
    if(tv.allowed) { browse('Home'); startSpotlight() }
  }).catch(() => { $('#summary').textContent = 'Could not open the library. Please reopen StreamOS.' })
}
