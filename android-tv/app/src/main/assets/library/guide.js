// UTC service timestamps are displayed in the TV's local time zone.
let listings = []
let guideOpen = null
const clockTime = time => new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})
const reminderList = () => JSON.parse(localStorage.getItem('events-'+viewer)||'{}')
function programmeTime(event) {
  const mins=Math.ceil((event.start-Date.now())/60000)
  if(event.end<=Date.now())return 'Ended'
  if(mins<=0)return 'Live now'
  if(mins<60)return 'In '+mins+' min'
  return new Date(event.start).toLocaleDateString([], {weekday:'short'})+' '+clockTime(event.start)
}
function guide(kind,page=0) {
  if(tv.child)return
  const sports=kind==='sports'
  const events=listings.filter(e=>e.end>Date.now() && (!sports || e.sport))
    .sort((a,b)=>a.start-b.start)
  const actions=[]
  const reminders=reminderList()
  const message=events.length ? 'Choose a programme to watch or set a reminder.' :
    (sports?'No verified sports fixtures or scores are available.':'No programme listings are available.')+' Connect a companion server with a licensed feed.'
  sheet(sports?'Sports':'TV guide',message,[['Close',()=>{}]])
  const box=$('#sheet')
  box.className='guide'
  for(const event of events.slice(page*4,page*4+4)) {
    const channel=catalog.find(i=>i.live && i.id===event.channel)
    const line=button(box,'',()=>{
      closeSheet()
      const choices=[]
      if(channel && event.start<=Date.now())choices.push(['Watch '+channel.title,()=>play(channel)])
      if(event.start>Date.now())choices.push([reminders[event.id]?'Cancel reminder':'Remind me',()=>{
        if(reminders[event.id])delete reminders[event.id]
        else reminders[event.id]=event
        localStorage.setItem('events-'+viewer,JSON.stringify(reminders))
        guide(kind,page)
      }])
      choices.push(['Back',()=>guide(kind,page)])
      sheet(event.name, [channel?.title,programmeTime(event),event.score].filter(Boolean).join('   •   '),choices)
    })
    line.className='fixture'
    make(line,'span',event.name)
    make(line,'small',[channel?.title,event.score,programmeTime(event),reminders[event.id]?'Reminder on':''].filter(Boolean).join('  •  '))
    actions.push([line])
  }
  const close=box.querySelector('button')
  const footer=make(box,'div')
  const controls=[]
  if(page>0)controls.push(button(footer,'Previous',()=>guide(kind,page-1)))
  if((page+1)*4<events.length)controls.push(button(footer,'Next',()=>guide(kind,page+1)))
  controls.push(button(footer,sports?'TV guide':'Sports',()=>guide(sports?'guide':'sports')))
  controls.push(button(footer,'Refresh',()=>native('guide')))
  footer.append(close)
  actions.push([...controls,close])
  modal.rows=actions
  modal.guide={kind,page}
  nodeFocus(actions[0][0])
}
window.receiveGuide = data => {
  listings=(Array.isArray(data)?data:[]).filter(e=>e && typeof e.name==='string' && typeof e.id==='string' &&
    Number.isFinite(e.start) && e.end>e.start).slice(0,500)
  if(modal?.guide) {
    const {kind,page}=modal.guide
    const previous=modal.returnTo
    guide(kind,page)
    modal.returnTo=previous
  }
}
function checkReminders() {
  if(document.hidden || tv.child)return
  const events=reminderList()
  for(const [key,event] of Object.entries(events)) {
    if(event.start>Date.now()+300000)continue
    delete events[key]
    localStorage.setItem('events-'+viewer,JSON.stringify(events))
    if(event.end>Date.now()) {
      $('#alerts').textContent=event.name+'  ·  '+programmeTime(event)
      break
    }
  }
}
setInterval(checkReminders,30000)
setInterval(()=>{if(!document.hidden && !tv.child && modal?.guide)native('guide')},60000)
