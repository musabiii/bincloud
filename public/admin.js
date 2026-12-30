const $=id=>document.getElementById(id)
let secret='', page=1, selected
const flags=['enabled','blockUnknown','blockEncrypted']
let monitoring=false
async function monitor(){
  const key=secret
  if(!key || monitoring) return
  monitoring=true
  try {
    const data=await request('/antivirus')
    if(key!==secret) return
    const counts=Object.fromEntries(data.counts.map(c=>[c.scan,c.n]))
    const status=$('avStatus')
    status.className=data.online?'online':'offline'
    const stamp=Date.parse(data.date+' UTC')
    const date=Number.isFinite(stamp)?new Date(stamp).toLocaleString('ru-RU'):data.date || '—'
    status.textContent=(data.online?data.engine+' · База №'+(data.revision || '—')+' от '+date:'Нет связи с ClamAV')+
      ' · В очереди — '+(counts.pending||0)+' · Ошибок — '+(counts.error||0)
    $('events').textContent=data.threats.length
    $('threats').replaceChildren(...data.threats.map(t=>{
      const p=document.createElement('p')
      p.textContent=new Date(t.time).toLocaleString('ru-RU')+' · '+t.name+' · '+t.signature+' · '+t.bin
      return p
    }))
    if(!data.threats.length) $('threats').textContent='Угроз пока не обнаружено'
  } catch(e) {if(key===secret) $('avStatus').textContent=e.message}
  finally {monitoring=false}
}
const bytes=n=>n<1024?n+' Б':n<1048576?(n/1024).toFixed(1)+' КБ':n<1073741824?(n/1048576).toFixed(2)+' МБ':(n/1073741824).toFixed(2)+' ГБ'
const describe=bin=>'Файлов — '+bin.count+' · '+bytes(bin.size)
function logout(){
  secret=''
  $('changePassword').reset()
  $('changePassword').parentElement.open=false
  $('notice').textContent=''
  $('panel').hidden=true
  $('login').hidden=false
  $('rows').replaceChildren()
  $('threats').replaceChildren()
  $('avMessage').textContent=''
  $('confirm').close()
  $('error').textContent=''
  $('password').focus()
}
async function request(path='',method='GET',body){
  const res=await fetch('/api/admin'+path,{method,body,headers:{'X-Admin':secret},redirect:'error'})
  if(res.status===401) logout()
  const data=await res.json()
  if(!res.ok) throw Error(data.error)
  return data
}
function row(bin){
  const el=document.createElement('div')
  el.className='bin'
  el.innerHTML='<div><a target="_blank" rel="noopener"></a><span></span></div><p></p><button class="danger">Удалить</button>'
  const link=el.querySelector('a')
  link.href='/b/'+bin.id
  link.textContent=bin.id+' ↗'
  el.querySelector('span').textContent='До '+new Date(bin.expires).toLocaleString('ru-RU')
  el.querySelector('p').textContent=describe(bin)
  el.querySelector('button').onclick=()=>{
    selected=bin
    $('details').textContent=bin.id+' · '+describe(bin)
    $('confirm').showModal()
  }
  return el
}
async function load(n,reset=false){
  const key=secret
  const data=await request('?page='+n)
  if(!key || key!==secret) return
  page=data.page
  $('login').hidden=true
  $('panel').hidden=false
  if(reset){
    $('perBin').value=data.perBin
    $('total').value=data.total
    $('minutes').value=data.minutes
    $('maxMinutes').value=data.maxMinutes
    for(const k of flags) $(k).checked=data.antivirus[k]
    $('maxMB').value=data.antivirus.maxMB
    $('avStatus').textContent='Проверяем подключение…'
    monitor()
  }
  $('count').textContent=data.stats.count
  $('summary').textContent='Занято '+bytes(data.stats.used)+' из '+bytes(data.total*1048576)+' · Всего файлов — '+data.stats.files
  $('space').max=data.total*1048576
  $('space').value=data.stats.used
  $('rows').replaceChildren(...data.bins.map(row))
  if(!data.bins.length) $('rows').append(Object.assign(document.createElement('p'),{textContent:'Активных хранилищ пока нет'}))
  $('pages').hidden=data.pages<=1
  $('page').textContent=page+' / '+data.pages
  $('prev').disabled=page===1
  $('next').disabled=page===data.pages
}
function action(fn){
  return async event=>{
    event.preventDefault()
    $('error').textContent=''
    try { await fn() }
    catch(e){ $('error').textContent=e.message; $('error').scrollIntoView({block:'center'}) }
  }
}
$('auth').onsubmit=action(async()=>{
  $('notice').textContent=''
  secret=encodeURIComponent($('password').value)
  $('password').value=''
  await load(1,true)
})
$('logout').onclick=logout
$('avRefresh').onclick=monitor
setInterval(()=>{if(!document.hidden && !$('panel').hidden) monitor()},30000)
$('antivirus').oninput=()=>$('avMessage').textContent=''
$('antivirus').onsubmit=action(async()=>{
  const params=new URLSearchParams({maxMB:$('maxMB').value})
  for(const k of flags) params.set(k,Number($(k).checked))
  const saved=await request('/antivirus?'+params,'PUT')
  $('avMessage').textContent=saved.enabled?'Проверка включена':'Проверка отключена'
  monitor()
})
$('retry').onclick=action(async()=>{
  await request('/retry','POST')
  await monitor()
})
$('refresh').onclick=action(()=>load(page,true))
$('prev').onclick=action(()=>load(page-1))
$('next').onclick=action(()=>load(page+1))
$('limits').onsubmit=action(async()=>{
  const params=new URLSearchParams({perBin:$('perBin').value,total:$('total').value})
  await request('/limits?'+params,'PUT')
  $('message').textContent='Лимиты сохранены'
  await load(page)
})
$('retention').onsubmit=action(async()=>{
  const params=new URLSearchParams({minutes:$('minutes').value,maxMinutes:$('maxMinutes').value})
  await request('/retention?'+params,'PUT')
  $('timeMessage').textContent='Сроки сохранены для новых ссылок'
})
$('changePassword').onsubmit=action(async()=>{
  const next=$('nextPassword').value
  if(next!==$('repeat').value) throw Error('Новые пароли не совпадают')
  const button=$('changePassword').querySelector('button')
  button.disabled=true
  try {
    await request('/password','PUT',JSON.stringify({current:$('current').value,next}))
    logout()
    $('notice').textContent='Пароль изменён. Войдите с новым паролем.'
  } finally { button.disabled=false }
})
$('cancel').onclick=()=>$('confirm').close()
$('remove').onclick=action(async()=>{
  const bin=selected
  $('confirm').close()
  await request('/'+bin.id+'?count='+bin.count,'DELETE')
  await load(page)
})
window.addEventListener('pagehide',logout)
