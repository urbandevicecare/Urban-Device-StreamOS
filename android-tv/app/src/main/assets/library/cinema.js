// Keep the current title stable as soon as the viewer operates the remote.
let rotation, interacted = false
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
    if (!catalog.includes(active) || document.hidden || reduced.matches || modal || section !== 'Home' ||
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
function details(item, duration) {
  stopPreview()
  const returnTo = document.activeElement
  const box = $('#sheet')
  box.replaceChildren()
  box.className='detail'
  picture(make(box,'div','','backdrop'),item)
  make(box,'small',[advisory(item),item.year,item.category, duration, resume(item) && minutes(item)+' min left'].filter(Boolean).join('   •   '))
  make(box,'h2',item.title)
  make(box,'p',item.summary)
  if (item.formats?.length) {
    const badges=make(box,'div','','formats')
    for(const value of item.formats.slice(0,5)) make(badges,'span',value)
  }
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
  if (item.seriesId) action(reminders()[item.seriesId] ? 'Unfollow' : 'Notify me',
    reminders()[item.seriesId] ? 'saved' : 'add', () => followSeries(item))
  button(controls,'Film info',()=>{closeSheet();credits(item,duration)})
  if (!tv.child) button(controls,'More',()=>{ closeSheet();quick(item) })
  button(controls,'Close',closeSheet)
  make(box,'div',item.credit,'credit')
  $('aside').hidden = false
  const lines=new Map()
  for (const node of controls.children) {
    if(!lines.has(node.offsetTop)) lines.set(node.offsetTop,[])
    lines.get(node.offsetTop).push(node)
  }
  const grid = [...lines.values()]
  const others = similar(item,catalog)
  if (others.length) {
    const shelf = make(box,'div','','discover')
    make(shelf,'h2','More like this')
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
