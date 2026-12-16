const ambient = $('#ambient')
let idleTimer, slideTimer, slide = 0
const delay = () => Number(localStorage.getItem('idleDelay') ?? 120)
function armIdle() {
  clearTimeout(idleTimer)
  if (!document.hidden && delay()) idleTimer = setTimeout(showAmbient,delay()*1000)
}
function wake() {
  const asleep = !ambient.hidden
  clearInterval(slideTimer)
  ambient.hidden = true
  ambient.replaceChildren()
  armIdle()
  return asleep
}
function showAmbient() {
  clearTimeout(idleTimer)
  if (document.hidden || modal || !$('#trailer').hidden) return armIdle()
  const art = catalog.filter(item => item.art)
  if (!art.length) return
  cancelSpotlight()
  stopPreview()
  ambient.hidden = false
  function advance() {
    const item = art[slide++ % art.length]
    const panel = make(ambient,'div','','slide')
    picture(panel,item)
    const words = make(panel,'div')
    make(words,'small','StreamOS    /    '+item.section)
    make(words,'h2',item.title)
    make(words,'span','Press any button to return')
    if (ambient.childElementCount > 2) ambient.firstChild.remove()
  }
  advance()
  if (!reduced.matches && art.length > 1) slideTimer = setInterval(advance,14000)
}
document.addEventListener('visibilitychange',wake)
document.addEventListener('pointerdown',wake)
document.addEventListener('keydown',event => {
  if (wake()) { event.preventDefault(); event.stopImmediatePropagation() }
},true)
armIdle()
const sound = new Audio('signature.wav')
if (localStorage.getItem('sound') !== 'off' && !document.hidden) sound.play().catch(()=>{})
document.addEventListener('visibilitychange', () => { if (document.hidden) sound.pause() })
function ambienceSettings() {
  const seconds = delay()
  const enabled = localStorage.getItem('sound') !== 'off'
  sheet('Picture & sound','Screensaver starts after inactivity in the library.',[
    ['Startup sound '+(enabled?'on':'off'),() => {
      localStorage.setItem('sound',enabled?'off':'on')
      if (!enabled) { sound.currentTime=0; sound.play().catch(()=>{}) }
      else sound.pause()
      ambienceSettings()
    }],
    ['Idle '+({0:'off',30:'30 sec',120:'2 min',300:'5 min'})[seconds],() => {
      localStorage.setItem('idleDelay',({0:30,30:120,120:300,300:0})[seconds])
      armIdle()
      ambienceSettings()
      nodeFocus(modal.rows.flat()[1])
    }],
    ['Preview screensaver',showAmbient],
    ['Close',()=>{}]
  ])
}
