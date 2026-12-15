const commons = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/'
function film(path) {
  return commons + path + '/' + path.split('/').pop() + '.480p.vp9.webm'
}
const titles = [
  ['Big Buck Bunny', 'Short film', 'A gentle giant takes on three woodland bullies in this animated comedy.', 'Blender Foundation · CC BY 3.0', 'Big.jpg', film('c/c0/Big_Buck_Bunny_4K.webm')],
  ['Llamigos', 'Caminandes  •  Episode 3', 'One llama, one penguin and the last berry of winter in Patagonia.', 'Blender Foundation · CC BY 3.0', 'series.jpg', film('a/ab/Caminandes_3_-_Llamigos_-_Blender_Animated_Short.webm')],
  ['Morevna', 'Anime  •  Episode 3', 'A Russian folk tale reimagined in a world of machines. English edition.', 'Morevna Project · CC BY-SA 4.0', 'Morevna.jpg', film('a/a7/Morevna_Episode_3.0.2_%28English%29.webm')],
  ['DW Live', 'Live TV', 'Watch the current broadcast from Deutsche Welle.', 'Deutsche Welle · Availability varies by region', '', 'https://dwamdstream103.akamaized.net/hls/live/2015526/dwstream103/index.m3u8']
]
const el = selector => document.querySelector(selector)
const video = el('video')
const player = el('aside')
const message = el('#status')
const actions = [...document.querySelectorAll('header button')]
const cards = []
let current = 0
let timer
function announce(text, temporary = false) {
  clearTimeout(timer)
  message.textContent = text
  if (temporary) timer = setTimeout(() => announce(''), 3200)
}
function stop() {
  player.hidden = true
  video.pause()
  video.removeAttribute('src')
  video.load()
  cards[current].focus()
}
function toggle() {
  if (!video.paused) return video.pause()
  if (video.error) video.load()
  video.play().catch(error => {
    if (error.name !== 'AbortError') announce('Stream unavailable. OK to retry or Back to return.')
  })
}
video.onwaiting = () => {
  if (!video.paused && !player.hidden) announce('Buffering…')
}
video.ontimeupdate = () => {
  if (!video.paused && video.readyState >= 3 && message.textContent === 'Buffering…') announce('')
}
video.onplaying = () => announce('OK   Pause     •     Back   Exit' + (titles[current][1] !== 'Live TV' && Number.isFinite(video.duration) ? '     •     ◀ ▶   Skip 10s' : ''), true)
video.onpause = () => { if (!player.hidden) announce('Paused   •   OK to resume') }
video.onerror = () => announce('Stream unavailable. OK to retry or Back to return.')
video.onended = stop
document.addEventListener('visibilitychange', () => { if (document.hidden) video.pause() })
titles.forEach(([title, category, summary, credit, image, url], i) => {
  const card = document.createElement('button')
  card.dataset.label = title
  card.setAttribute('aria-label', title)
  if (image) card.style.background = 'url(' + image + ') center/cover'
  else card.textContent = '●  LIVE'
  card.onfocus = () => {
    current = i
    el('h1').textContent = title
    el('#category').textContent = category
    el('#summary').textContent = summary
    el('#credit').textContent = credit
    document.body.style.setProperty('--hero', image ? 'url(' + image + ')' : 'linear-gradient(125deg,#090a0c,#0086ae)')
  }
  card.onclick = () => {
    card.focus()
    player.hidden = false
    announce('Opening ' + title + '…')
    video.src = url
    toggle()
  }
  el('nav').append(card)
  cards.push(card)
})
el('#youtube').onclick = () => AndroidHub.switchToYouTubeTV()
el('#server').onclick = () => AndroidHub.configureStreamOsUrl()
window.__streamos_dpad = direction => {
  const delta = direction === 'left' ? -1 : direction === 'right' ? 1 : 0
  if (!player.hidden) {
    if (delta && titles[current][1] !== 'Live TV' && Number.isFinite(video.duration)) {
      video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + delta * 10))
      announce(Math.floor(video.currentTime) + 's / ' + Math.floor(video.duration) + 's', true)
    }
    return
  }
  const top = actions.includes(document.activeElement)
  if (direction === 'up' && !top) return actions[0].focus()
  if (direction === 'down') return cards[current].focus()
  const row = top ? actions : cards
  row[(row.indexOf(document.activeElement) + delta + row.length) % row.length].focus()
}
window.__streamos_activate = () => {
  if (player.hidden) document.activeElement.click()
  else toggle()
  return 'handled'
}
window.handleBack = () => {
  if (!player.hidden) stop()
  else if (actions.includes(document.activeElement)) cards[current].focus()
  else return false
  return true
}
cards[0].focus()
