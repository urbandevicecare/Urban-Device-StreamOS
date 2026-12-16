function rating(item) {
  const r=item?.rating
  if (r?.verified!==true || !r.source?.trim() || !r.system?.trim() || !r.code?.trim() || (r.system==='KE' && r.tier!==r.code) || !['GE','PG','16','18'].includes(r.tier))
    return {tier:'NR',label:'NR'}
  return {tier:r.tier,label:r.system==='KE'?r.tier:r.system+' '+r.code}
}
function advisory(item) {
  const r=rating(item)
  return [r.tier==='NR'?'NR · Rating unavailable':r.label,...(item.warnings||[])].join('   |   ')
}
function credits(item,duration) {
  const fields=[
    ['Director',item.directors],['Cast',item.cast],['Audio',item.languages],['Subtitles',item.subtitles],
    ['Formats',item.formats]
  ].filter(([,values])=>values?.length).map(([name,values])=>name+'   ·   '+values.join(', '))
  const scores=['IMDb','TMDB'].flatMap(name=>{
    const s=item.scores?.[name]
    return s?.authorized && s.source && Number.isFinite(s.value) && s.value>=0 && s.value<=10 ?
      [name+' '+s.value+'/10']:[]
  })
  const lines=[[item.year,duration,advisory(item)].filter(Boolean).join('   •   '),...fields.slice(0,5),scores.join('    '),item.credit]
  sheet(item.title,lines.filter(Boolean).join('\n'),[['Back to details',()=>details(item,duration)],['Close',()=>{}]])
  $('#sheet').className='credits'
}
function similar(item,items) {
  const score=t=>(item.seriesId && t.seriesId===item.seriesId?8:0)+(t.section===item.section?2:0)+
    (t.tags||[]).filter(tag=>item.tags?.includes(tag)).length+
    (t.moods||[]).filter(mood=>item.moods?.includes(mood)).length
  return items.filter(t=>t.id!==item.id && !t.live && score(t)>0).sort((a,b)=>score(b)-score(a)).slice(0,4)
}
const familySettings=()=>native('family',JSON.stringify(viewers.map(p=>p.name)))
window.checkKidsTime=reason=>{
  if (!tv.child || tv.blocked===reason) return
  tv.blocked=reason
  wake()
  stopPreview()
  if(modal) closeSheet()
  refreshLibrary()
  browse('Home')
}
setInterval(()=>{ if(tv.child && !document.hidden) native('limits') },15000)
const topics=[
  ['Numbers','1 + 2',[['What is 2 + 3?','5','4','6'],['What is 9 − 3?','6','7','5'],['Which number comes after 19?','20','18','21']]],
  ['Kiswahili','Aa',[['What does “maji” mean?','Water','Food','Sun'],['What does “kitabu” mean?','Book','Tree','School'],['What does “simba” mean?','Lion','Bird','Elephant']]],
  ['Nature','✿',[['Which animal has a trunk?','Elephant','Zebra','Lion'],['What do caterpillars grow into?','Butterflies or moths','Bees','Snails'],['Which of these is a planet?','Earth','Sun','Moon']]]
]
function lesson(topic,n=0,correct=0) {
  const [title,,questions]=topic
  if(n===questions.length) return sheet('Well done!',correct+' of '+n+' correct in '+title+'.',[['Play again',()=>lesson(topic)],['Home',()=>browse('Home')]])
  const [question,answer,...others]=questions[n]
  const choices=[...others]
  choices.splice(Math.floor(Math.random()*3),0,answer)
  sheet(title+'   ·   '+(n+1)+' / '+questions.length,question,choices.map(choice=>[choice,()=>{
    const right=choice===answer
    sheet(right?'That’s right!':'Good try!',question+'   '+answer,[
      ['Next',()=>lesson(topic,n+1,correct+Number(right))],['Done',()=>browse('Home')]
    ])
  }]).concat([['Close',()=>{}]]))
}
function learningRow(shelves) {
  const group=make(shelves,'section','','lessons')
  make(group,'h2','Learn & play')
  const cards=make(group,'div','','cards')
  const index=rows.length
  rows.push(topics.map(topic=>{
    const card=button(cards,'',()=>lesson(topic))
    card.className='topic'
    make(card,'b',topic[1])
    make(card,'label',topic[0])
    card.onfocus=()=>{shelves.style.transform='translateY(-'+(index-2)*34+'vh)'}
    return card
  }))
}
