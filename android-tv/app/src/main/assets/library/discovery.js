// Episode alerts are checked locally when the library or a profile opens.
function reminderKey() { return 'seriesAlerts-' + viewer }
function reminders() { return JSON.parse(localStorage.getItem(reminderKey()) || '{}') }
function latest(series) {
  return catalog.filter(title => title.seriesId === series)
    .sort((a,b) => b.season-a.season || b.episode-a.episode)[0]
}
function followSeries(item) {
  const follows = reminders()
  if (follows[item.seriesId]) delete follows[item.seriesId]
  else follows[item.seriesId] = latest(item.seriesId).id
  localStorage.setItem(reminderKey(),JSON.stringify(follows))
  browse(section,item.id)
}
function newEpisodes() {
  return Object.entries(reminders()).map(([series,id]) => {
    const newest = latest(series)
    return newest && newest.id !== id ? newest : null
  }).filter(Boolean)
}
function markEpisodeSeen(item) {
  if (!item.seriesId) return
  const follows = reminders()
  if (follows[item.seriesId] && latest(item.seriesId).id === item.id) {
    follows[item.seriesId] = item.id
    localStorage.setItem(reminderKey(),JSON.stringify(follows))
  }
}
function surprise() {
  const films = catalog.filter(title => !title.live)
  const fresh = films.filter(title => !resume(title) && !watched[title.id])
  const pool = fresh.length ? fresh : films
  if (!pool.length) return
  const preferences = new Map()
  for (const title of films) {
    const weight = (saved.has(title.id) ? 2 : 0) + (resume(title) || watched[title.id] >= 10000 ? 1 : 0)
    for (const tag of title.tags || []) preferences.set(tag,(preferences.get(tag)||0) + weight)
  }
  const scores = pool.map(item => 1 + (item.tags || []).reduce((sum,t) => sum+(preferences.get(t)||0),0))
  let ticket = Math.random()*scores.reduce((a,b)=>a+b,0)
  const pick = pool.find((_,i) => (ticket -= scores[i]) < 0) || pool[0]
  browse('Home',pick.id)
  $('#actions .detailsButton').click()
}
