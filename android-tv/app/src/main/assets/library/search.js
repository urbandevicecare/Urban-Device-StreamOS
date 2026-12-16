let draft = ""
// Keep the query on this TV unless the viewer explicitly selects YouTube.
withIcon($('#field'), 'search')
const normalize = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
function matches(value) {
  const term = normalize(value)
  if (!term) return catalog
  const words = term.split(' ')
  const ranked = []
  for (const item of catalog) {
    const title = normalize(item.title)
    const fields = normalize([title, item.category, item.section, item.year||'', ...(item.cast||[]), ...(item.directors||[]), ...(item.education||[]), ...(item.tags||[]), ...(item.moods||[])].join(' '))
    if (!words.every(word => fields.includes(word))) continue
    const rank = title === term ? 0 : title.startsWith(term) ? 1 : title.includes(term) ? 2 : 3
    ranked.push({ item, rank })
  }
  return ranked.sort((a,b) => a.rank - b.rank).map(hit => hit.item)
}
function search() {
  stopPreview()
  modal = { finder:true, returnTo:document.activeElement, lastKey:keys[0][0] }
  $('#finder').hidden = false
  updateSearch(draft)
  nodeFocus(modal.lastKey)
}
function updateSearch(value) {
  draft = value.toUpperCase().replace(/^ +/, '').replace(/ +/g,' ').slice(0,40)
  const term = $('#term')
  term.textContent = draft || 'Title, genre or mood'
  term.scrollLeft = term.scrollWidth
  const results = matches(draft)
  const count = results.length
  $('#resultTitle h2').textContent = !draft ? 'Explore StreamOS' :
    count ? count + (count === 1 ? ' result' : ' results') : 'No matches'
  const hits = $('#hits')
  hits.replaceChildren()
  modal.cards = results.map((item, index) => {
    const card = button(hits, '', () => {
      closeSheet()
      query = draft.trim()
      browse('Search', item.id)
    })
    decorateCard(card, item)
    card.onfocus = () => {
      hits.scrollTop = Math.max(0,Math.floor(index/2)-1) * (hits.children[2]?.offsetTop - hits.children[0].offsetTop || 0)
      $('#hint').textContent = item.category + '    •    OK to view title'
    }
    return card
  })
  if (!count) make(hits, 'p', tv.child?'Try another title.':'Try a shorter title, a category like Anime, or search YouTube.')
  searchHint()
}
function searchHint() {
  $('#hint').textContent = !draft ? 'Try a mood   •   Funny, relaxing or adventurous' : modal.cards.length ? 'Move right to browse titles' : 'Clear to explore all titles'
}
const keys = []
for (const char of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
  if ($('#keys').childElementCount % 6 === 0) keys.push([])
  keys[keys.length-1].push(button($('#keys'), char, () => updateSearch(draft + char)))
}
keys.push([button($('#edits'), 'Space', () => updateSearch(draft + ' ')),
  button($('#edits'), 'Delete', () => updateSearch(draft.slice(0,-1))),
  button($('#edits'), 'Clear', () => updateSearch(''))])
$('#external').onclick = () => draft.trim() ? AndroidHub.searchYoutube(draft.trim()) : AndroidHub.switchToYouTubeTV()
keys.push([$('#external')])
function moveSearch(dir) {
  const {cards,lastKey} = modal
  const current = document.activeElement
  const i = cards.indexOf(current)
  if (i >= 0) {
    if (dir === 'left' && i % 2 === 0) {
      searchHint()
      return nodeFocus(lastKey)
    }
    if (dir === 'right' && i % 2 === 1) return
    const next = i + ({left:-1,right:1,up:-2,down:2})[dir]
    return nodeFocus(cards[next] || (dir === 'down' && i % 2 ? cards[next-1] : null))
  }
  const y = keys.findIndex(row => row.includes(current))
  if (y < 0) return nodeFocus(lastKey)
  const x = keys[y].indexOf(current)
  if (dir === 'right' && x === keys[y].length-1) return nodeFocus(cards[0])
  const row = keys[y + (dir === 'down' ? 1 : dir === 'up' ? -1 : 0)]
  if (!row) return
  const next = row === keys[y] ? row[x + (dir === 'left' ? -1 : 1)] :
    row[Math.floor(x * row.length / keys[y].length)]
  if (next) nodeFocus(modal.lastKey = next)
}
document.addEventListener('keydown', event => {
  if (!modal?.finder || event.altKey || event.ctrlKey || event.metaKey) return
  if (/^[a-z0-9 ]$/i.test(event.key) || event.key === 'Backspace') {
    event.preventDefault()
    nodeFocus(modal.lastKey)
    updateSearch(event.key === 'Backspace' ? draft.slice(0,-1) : draft + event.key)
  }
})
