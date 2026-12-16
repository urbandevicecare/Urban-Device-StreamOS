const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
function app() {
  const c=vm.createContext({window:{},setInterval(){},document:{hidden:false}})
  for(const name of ['tv','family']) vm.runInContext(fs.readFileSync(path.join(__dirname,'app/src/main/assets/library',name+'.js'),'utf8'),c)
  return c
}
test('Unknown, missing and inconsistent ratings stay NR',()=>{
  const c=app()
  const rating={system:'KE',tier:'PG',code:'PG',source:'test only',verified:true}
  for (const item of [{},{rating:{...rating,verified:false}},{rating:{...rating,source:'  '}},{rating:{...rating,code:'GE'}}])
    assert.equal(c.rating(item).label,'NR')
  assert.equal(c.rating({rating}).label,'PG')
  assert.equal(c.rating({rating:{...rating,system:'US',code:'PG-13',tier:'16'}}).label,'US PG-13')
})
test('Profile changes discard restricted trailers, art, search and suggestions',()=>{
  const c=app()
  vm.runInContext(`
    const header=[], $=()=>({}), document={body:{classList:{toggle(){}}}}
    allTitles=[{id:'ok',title:'Cat',preview:'clip',art:'poster',tags:['animals']},{id:'other',title:'Other',tags:['animals']}]
    tv={child:true,allowed:['ok']}
    let catalog=[]
    refreshLibrary()
  `,c)
  assert.equal(vm.runInContext('catalog.length',c),1)
  assert.equal(vm.runInContext('catalog[0].art',c),'')
  assert.equal(vm.runInContext('catalog[0].preview',c),undefined)
  assert.equal(vm.runInContext('similar(catalog[0],catalog).length',c),0)
  vm.runInContext('tv.blocked="Bedtime"; refreshLibrary()',c)
  assert.equal(vm.runInContext('catalog.length',c),0)
})
test('Only authorized attributed scores display',()=>{
  const c=app()
  c.sheet=(_,text)=>{c.info=text}
  c.$=()=>({})
  c.credits({title:'test',scores:{IMDb:{value:4,authorized:false},TMDB:{value:8,authorized:true,source:'test'}}},'')
  assert.ok(!c.info.includes('IMDb'))
  assert.ok(c.info.includes('TMDB 8/10'))
})
