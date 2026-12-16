// Local viewing preferences, not account authentication.
let viewer = 0, watched = {}
const viewers = JSON.parse(localStorage.getItem('viewers') || '[{"name":"Home","avatar":0}]')
function listKey() { return viewer ? 'watchlist-' + viewer : 'watchlist' }
function paintAvatar(node, variant) {
  node.className = 'face face' + variant
  node.replaceChildren()
  make(node,'span','','eyes')
  make(node,'span','','smile')
}
function badge() {
  const person = viewers[viewer]
  paintAvatar($('#profile'), person.avatar)
  $('#profile').setAttribute('aria-label','Profiles, ' + person.name)
}
badge()
$('#profile').onclick = showViewers
function profilePanel(title, subtitle) {
  stopPreview()
  const box = $('#sheet')
  box.className = 'people'
  box.replaceChildren()
  make(box,'h2',title)
  make(box,'p',subtitle)
  $('aside').hidden = false
  modal = { rows:[], returnTo:$('#profile') }
  return box
}
function showViewers() {
  const box = profilePanel('Who’s watching?', 'Separate watch history and My List on this TV')
  const line = make(box,'div','','profiles')
  const choices = viewers.map((person,slot) => {
    const node = button(line,'',() => {
      closeSheet()
      AndroidHub.chooseViewer(slot)
    })
    paintAvatar(make(node,'div'),person.avatar)
    make(node,'span',person.name)
    if (slot === viewer) make(node,'small','Watching')
    return node
  })
  if (!tv.child && choices.length < 5) {
    const add = button(line,'',() => editViewer(viewers.length))
    make(add,'div','+','face more')
    make(add,'span','Add profile')
    choices.push(add)
  }
  modal.rows = [choices,[...(!tv.child?[button(box,'Edit current profile',() => editViewer(viewer))]:[]),button(box,'Family settings',()=>{closeSheet();familySettings()}),button(box,'Close',closeSheet)]]
  nodeFocus(choices[viewer])
}
function editViewer(slot) {
  const box = profilePanel(viewers[slot] ? 'Edit profile' : 'New profile','Choose an avatar and enter a name')
  let avatar = viewers[slot]?.avatar ?? slot
  let name = viewers[slot]?.name || ''
  const line = make(box,'div','','portraits')
  const choices = Array.from({length:6},(_,i) => {
    const node = button(line,'',() => {
      avatar = i
      choices.forEach((choice,j) => choice.setAttribute('aria-pressed',String(i === j)))
    })
    node.setAttribute('aria-label','Avatar '+(i+1))
    paintAvatar(node,i)
    return node
  })
  choices[avatar].click()
  const field = make(box,'div',name || 'Profile '+(slot+1),'nameField')
  const change = value => {
    name = value.trimStart().replace(/ +/g,' ').slice(0,12)
    field.textContent = name || 'Profile '+(slot+1)
  }
  const controls = make(box,'div','','editActions')
  const actions = [
    button(controls,'Save',() => {
      viewers[slot] = {name:name.trim() || 'Profile '+(slot+1),avatar}
      localStorage.setItem('viewers',JSON.stringify(viewers))
      badge()
      closeSheet()
      AndroidHub.chooseViewer(slot)
    }),
    button(controls,'Delete letter',() => change(name.slice(0,-1))),
    button(controls,'Space',() => change(name+' ')),
    button(controls,'Clear',() => change('')),
    button(controls,'Cancel',showViewers)
  ]
  modal.rows = [choices,actions]
  const pad = make(box,'div','','letters')
  for (const char of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
    if (pad.childElementCount % 9 === 0) modal.rows.push([])
    modal.rows[modal.rows.length-1].push(button(pad,char,() => change(name+char)))
  }
  modal.type = key => change(key === 'Backspace' ? name.slice(0,-1) : name+key)
  nodeFocus(choices[avatar])
}
document.addEventListener('keydown', event => {
  if (!modal?.type || event.altKey || event.ctrlKey || event.metaKey) return
  if (/^[a-z0-9 ]$/i.test(event.key) || event.key === 'Backspace') {
    event.preventDefault()
    modal.type(event.key)
  }
})
window.updateProgress = (data,lastPlayed,slot=0,totals={},status=tv,storageOnly=false) => {
  const changed=JSON.stringify(status.offline)!==JSON.stringify(tv.offline) || status.recent && JSON.stringify(status.recent)!==JSON.stringify(tv.recent)
  const initial = !tv.allowed
  const switched = viewer !== slot || tv.child!==status.child || tv.blocked!==status.blocked ||
    JSON.stringify(tv.allowed)!==JSON.stringify(status.allowed)
  if (slot<0 || slot>=5) return
  while (viewers.length<=slot) viewers.push({name:'Profile '+(viewers.length+1),avatar:viewers.length})
  tv = status
  refreshLibrary()
  viewer = slot
  watched = totals
  progress = data
  if (switched) {
    if(!initial) cancelSpotlight()
    wake()
    stopPreview()
    images.clear()
    $('#art').replaceChildren()
    $('#sheet').replaceChildren()
    saved.clear()
    JSON.parse(localStorage.getItem(listKey()) || '[]').forEach(id => saved.add(id))
    draft = query = ''
    $('#term').textContent = ''
    $('#hits').replaceChildren()
    badge()
    if (modal) closeSheet()
    if (allTitles.length) { browse('Home',lastPlayed); if(!tv.child) startSpotlight() }
  } else if (storageOnly) {
    if (!changed || modal || !catalog.length) return
    const focus = document.activeElement
    const heading = focus.closest('section')?.querySelector('h2')?.textContent
    const id = focus.dataset.id
    browse(section,active?.id,Math.max(0,rows[1]?.indexOf(focus) ?? 0))
    if (header.includes(focus)) nodeFocus(focus)
    if (id) {
      const row = rows.slice(2).find(r => r[0]?.closest('section')?.querySelector('h2')?.textContent === heading)
      nodeFocus(row?.find(n=>n.dataset.id===id) || rows.slice(2).flat().find(n=>n.dataset.id===id))
    }
  } else if (catalog.length && !modal && (changed || !header.includes(document.activeElement))) {
    browse(section,lastPlayed || active?.id)
  }
}
function personalRows(items,shelf) {
  const ranked = items.filter(item => watched[item.id] >= 10000)
    .sort((a,b) => watched[b.id]-watched[a.id]).slice(0,10)
  const source = ranked.find(item => !item.live) || items.filter(resume)
    .sort((a,b) => resume(b).updated-resume(a).updated)[0]
  if (source) {
    const score = item => (item.section === source.section ? 3 : 0) +
      (item.tags || []).filter(tag => source.tags?.includes(tag)).length
    const related = items.filter(item => item !== source && !item.live && score(item) > 0 &&
      !resume(item) && !(watched[item.id] >= 10000)).sort((a,b) => score(b)-score(a))
    shelf('Because you watched '+source.title,related)
  }
  if (ranked.length) {
    const heading = ranked.length === 1 ? 'Most watched' : 'Top '+ranked.length+' by watch time'
    shelf(heading+' · '+viewers[viewer].name,ranked,true)
  }
}
