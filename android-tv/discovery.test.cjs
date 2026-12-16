// Run with node --test android-tv/discovery.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const library = path.join(__dirname,'app/src/main/assets/library')
function app() {
  const store = new Map()
  const context = vm.createContext({
    catalog: JSON.parse(fs.readFileSync(path.join(library,'catalog.json'),'utf8')),
    viewer: 0, saved: new Set(), watched: {}, section: 'Home',
    resume: () => null,
    $: () => ({click(){}}),
    browse: (name,id) => { context.selected=id },
    localStorage: { getItem: key => store.get(key), setItem: (key,value) => store.set(key,value) }
  })
  vm.runInContext(fs.readFileSync(path.join(library,'discovery.js'),'utf8'),context)
  const search = fs.readFileSync(path.join(library,'search.js'),'utf8')
  vm.runInContext(search.slice(search.indexOf('const normalize'),search.indexOf('function search()')),context)
  return context
}
test('Following a series notifies only that viewer, once per new release', () => {
  const tv = app()
  const title = tv.catalog.find(x=>x.seriesId)
  tv.followSeries(title)
  assert.equal(tv.newEpisodes().length,0)
  const next = {...title,episode:title.episode+1,id:'sample-next'}
  tv.catalog.push(next)
  assert.equal(tv.newEpisodes()[0].id,next.id)
  tv.viewer=1
  assert.equal(tv.newEpisodes().length,0)
  tv.viewer=0
  tv.markEpisodeSeen(title)
  assert.equal(tv.newEpisodes().length,1)
  tv.markEpisodeSeen(next)
  assert.equal(tv.newEpisodes().length,0)
})
test('Surprise selects the only unwatched movie and skips live television', () => {
  const tv=app()
  const fresh=tv.catalog.find(x=>!x.live)
  for(const item of tv.catalog) if(item!==fresh) tv.watched[item.id]=30000
  tv.surprise()
  assert.equal(tv.selected,fresh.id)
})
test('Mood queries combine with title words and do not invent matches', () => {
  const tv=app()
  assert.equal(tv.matches('funny bunny')[0].id,'bunny')
  assert.equal(tv.matches('impossiblemood').length,0)
})
