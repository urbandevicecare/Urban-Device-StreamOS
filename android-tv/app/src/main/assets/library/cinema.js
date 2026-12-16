// Keep the current title stable as soon as the viewer operates the remote.
let rotation, interacted = false, railOrigin
const intro = $('#intro')
function cancelSpotlight() {
  interacted = true
  clearInterval(rotation)
  intro.remove()
}
document.addEventListener('pointerdown', cancelSpotlight)
document.addEventListener('keydown', cancelSpotlight)
document.addEventListener('visibilitychange', () => { if (document.hidden) cancelSpotlight() })
intro.addEventListener('animationend', event => { if (event.target === intro) intro.remove() })
setTimeout(() => intro.remove(), 1800)
function startSpotlight() {
  const titles = catalog.filter(item => item.preview)
  if (interacted || reduced.matches || titles.length < 2 || localStorage.getItem('previews') === 'off') return
  rotation = setInterval(() => {
    if (document.hidden || reduced.matches || modal || section !== 'Home' ||
        document.activeElement !== rows[1][0] || !$('#trailer').hidden) return cancelSpotlight()
    const index = (titles.indexOf(active) + 1) % titles.length
    feature(titles[index])
    rows[1] = [...$('#actions').children]
    nodeFocus(rows[1][0])
  }, 14000)
}
function showSpotlight(item) {
  const strip = $('#spotlight')
  strip.replaceChildren()
  if (section !== 'Home' || !item?.preview) return
  for (const title of catalog.filter(entry => entry.preview)) {
    make(strip,'span','',title === item ? 'current' : '')
  }
}
function leaveRail() {
  nodeFocus(railOrigin?.isConnected ? railOrigin : rows[1][0])
}
Object.assign(paths, {
  Home:'M3 10l9-8 9 8v11h-6v-8H9v8H3Z',
  'Live TV':'M3 7h18v14H3ZM8 2l4 5 4-5M9 11l6 3-6 3Z',
  Movies:'M2 8h20v13H2ZM2 8l19-4-.5-3-19 4ZM8 8l2-4M15 6l2-4',
  Series:'M2 10h20v11H2ZM5 6h14M8 2h8',
  Anime:'M10 3l2.5 7L20 13l-7.5 2.5L10 23l-2.5-7.5L1 13l6.5-3ZM19 1v6M16 4h6',
  'My List':'M5 3h14v18l-7-5-7 5Z',
  YouTube:'M2 5h20v14H2ZM10 9l5 3-5 3Z',
  Settings:'M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7ZM13 15h4v4h-4Z'
})
header.slice(1).forEach(node => withIcon(node,node.textContent))

function details(item, duration) {
  stopPreview()
  const returnTo = document.activeElement
  const box = $('#sheet')
  box.replaceChildren()
  box.classList.add('detail')
  picture(make(box,'div','','backdrop'),item)
  make(box,'small',[item.category, duration, resume(item) && minutes(item)+' min left'].filter(Boolean).join('   •   '))
  make(box,'h2',item.title)
  make(box,'p',item.summary)
  const controls = make(box,'div','','controls')
  const action = (name, icon, fn) => {
    const node = button(controls,name,() => { closeSheet(); fn() })
    withIcon(node,icon)
    return node
  }
  action(item.live ? 'Watch live' : resume(item) ? 'Resume' : 'Play','play',() => play(item))
  if (resume(item)) action('Start over','play',() => play(item,true))
  if (item.preview) action('Preview','preview',() => preview(item,true))
  action(saved.has(item.id) ? 'Remove from My List' : 'My List',saved.has(item.id) ? 'saved' : 'add',
    () => $('#actions').children[1].click())
  button(controls,'Close',closeSheet)
  make(box,'div',item.credit,'credit')
  const grid = [[...controls.children]]
  const others = catalog.filter(entry => entry !== item && !entry.live).slice(0,4)
  if (others.length) {
    const shelf = make(box,'div','','discover')
    make(shelf,'h2','Explore more')
    const cards = make(shelf,'div','','cards')
    grid.push(others.map(entry => {
      const card = button(cards,'',() => {
        closeSheet()
        browse('Home',entry.id)
        $('#actions').lastElementChild.click()
      })
      decorateCard(card,entry)
      return card
    }))
  }
  modal = { rows:grid, returnTo }
  $('aside').hidden = false
  nodeFocus(grid[0][0])
}
