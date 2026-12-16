let allTitles = []
let tv = {offline:[],recent:{},child:false}
let prefetchTimer
const native = (action,id='') => AndroidHub.libraryAction?.(action,id)
const available = item => tv.offline.includes(item.id)
const rowLabels = ['Continue watching','Recently watched','Recommendations','My List','Collections']
const hiddenRows = () => new Set(JSON.parse(localStorage.getItem('rows-'+viewer)||'[]'))
function refreshLibrary() {
  catalog = !tv.allowed || tv.blocked ? [] : allTitles.filter(item => tv.allowed.includes(item.id)).map(item=>{
    if (!tv.child) return item
    return {...item,preview:undefined,art:item.kidsArtwork===true?item.art:'',logo:''}
  })
  header.forEach(node => {
    if (node===header[2] || node.id==='youtube') node.hidden=tv.child
    if ([header[0],header[3],header[4],header[5],header[6],$('#surprise')].includes(node)) node.hidden=tv.child && !catalog.length
    if (tv.child && [header[3],header[4],header[5]].includes(node)) node.hidden=!catalog.some(item=>item.section===node.textContent)
  })
  $('#external').hidden=tv.child
  document.body.classList.toggle('child',tv.child)
}
function rowOptions() {
  const hidden=hiddenRows()
  sheet('Your home rows','Choose which rows appear for '+viewers[viewer].name+'.',[
    ...rowLabels.map((label,i)=>[(hidden.has(label)?'+ ':'✓ ')+label,()=>{
      if (hidden.has(label)) hidden.delete(label)
      else hidden.add(label)
      localStorage.setItem('rows-'+viewer,JSON.stringify([...hidden]))
      rowOptions()
      nodeFocus(modal.rows.flat()[i])
    }]),
    ['Done',()=>browse('Home',active?.id)]
  ])
}
function showHome(items,shelf,ongoing) {
  if(tv.child) {
    shelf('Keep watching',ongoing)
    shelf('For you',items)
    for(const topic of new Set(items.flatMap(t=>t.education||[]))) shelf(topic,items.filter(t=>t.education?.includes(topic)))
    shelf('My List',items.filter(t=>saved.has(t.id)))
    return
  }
  const hidden=hiddenRows()
  const recent=items.filter(item=>tv.recent[item.id]).sort((a,b)=>tv.recent[b.id]-tv.recent[a.id])
  const greeting=new Date().getHours()
  const name=viewers[viewer].name
  shelf((greeting<12?'Good morning':greeting<18?'Good afternoon':'Good evening')+
    (name==='Home'?'':', '+name)+'   ·   Watch now',items)
  shelf('Your reminders',newEpisodes())
  if (!hidden.has(rowLabels[0])) shelf(rowLabels[0],ongoing)
  if (!hidden.has(rowLabels[1])) shelf(rowLabels[1],recent)
  if (!hidden.has(rowLabels[2])) personalRows(items,shelf)
  if (!hidden.has(rowLabels[3])) shelf('My List',items.filter(i=>saved.has(i.id)))
  shelf('Available offline',items.filter(available))
  if (!hidden.has(rowLabels[4])) {
    const tags=new Set(items.flatMap(i=>i.tags || []))
    let count=0
    const seen=new Set()
    for (const tag of tags) {
      const titles=items.filter(i=>i.tags?.includes(tag))
      const key=titles.map(t=>t.id).join(',')
      if (titles.length<2 || seen.has(key)) continue
      seen.add(key)
      shelf(tag[0].toUpperCase()+tag.slice(1)+' collection',titles)
      if (++count===5) break
    }
  }
}
function quick(item) {
  const actions=[
    [resume(item)?'Resume':'Play',()=>play(item)],
    [saved.has(item.id)?'Remove from My List':item.live?'Favourite channel':'Add to My List',()=>{
      saved.has(item.id)?saved.delete(item.id):saved.add(item.id)
      localStorage.setItem(listKey(),JSON.stringify([...saved]))
      browse(section,item.id)
    }]
  ]
  if (!tv.child && item.download) {
    if (available(item)) actions.push(['Remove download',()=>native('remove',item.id)])
    else if (!tv.busy) actions.push(['Download',()=>native('download',item.id)])
  }
  if (!tv.child && (watched[item.id] || resume(item) || tv.recent[item.id])) {
    actions.push(['Forget title',()=>sheet('Forget '+item.title+'?','Remove its progress, watch time and recent activity for this profile.',[
      ['Cancel',()=>{}],['Forget',()=>native('forget',item.id)]
    ])])
  }
  actions.push(['Close',()=>{}])
  sheet(item.title, [item.category,available(item)?'On this TV':tv.busy===item.id?'Downloading…':''].filter(Boolean).join('   •   '),actions)
}
function offlineOptions() {
  const stored=catalog.filter(available)
  const current=catalog.find(i=>i.id===tv.busy)
  sheet('Storage & internet', (tv.free??'—')+' MB free   •   '+(tv.cache??0)+' MB cached\n'+
    (current?'Transfer in progress · '+current.title:'Test a 2 MB sample from the film provider or manage downloads on this TV.'),[
    ...(!tv.busy?[['Speed test',()=>native('speed','bunny')]]:[]),
    ...stored.map(i=>[i.title,()=>quick(i)]),
    ['Close',()=>{}]
  ])
}
function tvSettings() {
  const actions=[
    ['Picture & sound',ambienceSettings],
    ['Previews '+(localStorage.getItem('previews')==='off'?'off':'on'),()=>{
      localStorage.setItem('previews',localStorage.getItem('previews')==='off'?'on':'off')
      tvSettings()
    }],
    ['Home rows',rowOptions],
    ['Family settings',familySettings]
  ]
  if (!tv.child) actions.push(
    ['TV guide & sports',()=>{ guide('guide'); native('guide') }],
    ['Storage & internet',offlineOptions],
    ['Clear history',()=>sheet('Clear viewing history?','Clears progress and rankings for this profile. Saved titles stay in My List.',[
      ['Cancel',()=>{}],['Clear history',()=>native('clear')]
    ])],
    ['Updates & services',()=>sheet('Updates & services','Daily release checks require a published standalone release. Android asks before installing.',[
      ['Check now',()=>AndroidHub.checkForUpdates()],
      ['Daily checks '+(tv.updates?'on':'off'),()=>native('updates')],
      ['Companion',()=>native('companion')],
      ['Connect Hub',()=>AndroidHub.configureStreamOsUrl()],
      ['Local diagnostics',()=>native('diagnostics')],
      ['YouTube updates',()=>AndroidHub.youtubeStore()],
      ['Close',()=>{}]
    ])])
  actions.push(['Close',()=>{}])
  sheet('StreamOS','Hold OK on a title for quick actions. During playback press Down for controls or Up for diagnostics.',actions)
}
const palette=new Map()
function backdrop(item) {
  clearTimeout(prefetchTimer)
  let pictureNode=images.get(item?.id)
  if (item && !pictureNode) {
    pictureNode=picture($('#art'),item)
    images.set(item.id,pictureNode)
  }
  for (const [id,node] of images) node.classList.toggle('selected',id===item?.id)
  if(images.size>5) {
    const discard=[...images.keys()].find(id=>id!==item?.id)
    images.get(discard).remove()
    images.delete(discard)
  }
  const tint=color=>document.documentElement.style.setProperty('--tint',color)
  if(!item?.art) { tint('12,78,130'); return }
  const sample=()=>{
    if(active!==item) return
    if(!palette.has(item.id)) {
      try {
        const canvas=document.createElement('canvas')
        canvas.width=canvas.height=10
        const ctx=canvas.getContext('2d')
        ctx.drawImage(pictureNode,0,0,10,10)
        const data=ctx.getImageData(0,0,10,10).data
        let best=0
        for(let i=0;i<data.length;i+=4) {
          const rgb=Array.from(data.slice(i,i+3))
          const score=Math.max(...rgb)-Math.min(...rgb)
          if(score>best) {best=score;palette.set(item.id,rgb.join(','))}
        }
      } catch { /* Retain the neutral gradient when artwork cannot be sampled. */ }
    }
    tint(palette.get(item.id)||'32,42,65')
  }
  if(pictureNode.complete) sample()
  else pictureNode.onload=sample
  if(item.download && !available(item)) prefetchTimer=setTimeout(()=>{
    if (active===item && !modal && !document.hidden && $('#ambient').hidden) native('warm',item.id)
  },2200)
}
