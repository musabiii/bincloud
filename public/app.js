const $ = id => document.getElementById(id)
const paths = {
  devices:'M14 16H3V4h16v3M6 20h6m-3-4v4M15 10h7v11h-7zM18 18h1',
  folder:'M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20',
  arrow:'M9 5l7 7-7 7',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  settings:'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  storage:'M3 13l3-9h12l3 9v6H3zM3 13h18m-14 3h.1m3 0h.1',
  plus:'M12 4v16M4 12h16',shield:'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6',
  copy:'M8 8h13v13H8zM4 16H3V3h13v1',qr:'M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h2v3h4v3m0-7v1m-6 6h1',
  file:'M5 2h9l5 5v15H5zM14 2v6h5M9 13h6m-6 4h4',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5'
}
const icon = key => `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`
for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon))

let config, bin, end, busy=false, expired=false
let id = location.pathname.slice(3)
const key = 'bincloud.owner.'
let owner = id ? localStorage.getItem(key+id) : null
const report = e => $('error').textContent=e.message
async function request(path,method='GET',signal) {
  const res = await fetch(path,{method,signal,headers:owner?{'X-Owner':owner}:{}})
  const data = await res.json()
  if(!res.ok) throw Object.assign(Error(data.error),{status:res.status})
  return data
}
const get=path=>request(path)
let deleting=false
function askDelete(file){
  if(!bin?.owner || expired || deleting) return
  const target='/bins/'+id+(file?'/'+file.id:'?revision='+bin.revision)
  $('deleteTitle').textContent=file?'Удалить файл?':'Удалить хранилище?'
  $('deleteInfo').textContent=file
    ? '«'+file.name+'»\nФайл исчезнет у всех получателей. Ссылка останется действующей.'
    : 'Файлов — '+bin.files.length+' · '+bytes(bin.files.reduce((n,f)=>n+f.size,0))+'\nСсылка перестанет работать. Восстановить файлы будет невозможно.'
  $('confirmDelete').onclick=async()=>{
    $('deletion').close()
    deleting=true
    $('error').textContent=''
    try {
      await request(target,'DELETE')
      if(file) await refresh(true)
      else {
        expire()
        $('title').textContent='Хранилище удалено'
        $('intro').textContent='Ссылка больше не действует.'
      }
    } catch(e){report(e);await refresh(true)}
    finally {deleting=false}
  }
  $('deletion').showModal()
}
$('deleteBin').onclick=()=>askDelete()
$('cancelDelete').onclick=()=>$('deletion').close()
function bytes(n) {
  const i = n ? Math.min(3,Math.floor(Math.log(n)/Math.log(1024))) : 0
  return +(n/1024**i).toFixed(2)+' '+['Б','КБ','МБ','ГБ'][i]
}
function clockText(seconds){
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(x=>String(x).padStart(2,'0')).join(':')
}
function tickMine(){
  if(id) return
  for(const time of $('mineList').querySelectorAll('time')){
    const left=Math.ceil((Number(time.dataset.end)-Date.now())/1000)
    if(left<=0) time.closest('a').remove()
    else time.textContent=clockText(left)
  }
  const count=$('mineList').childElementCount
  $('mineCount').textContent=count
  $('mine').hidden=!count
}
function ownedRow(item){
  const link=document.createElement('a')
  link.className='owned'
  link.href='/b/'+item.id
  link.innerHTML=icon('folder')+'<span><b></b><small></small></span><time></time>'+icon('arrow')
  link.querySelector('b').textContent=item.name || 'Пустое хранилище'
  link.querySelector('small').textContent='Файлов — '+item.count+' · '+bytes(item.size)+' · '+item.id.slice(0,6)
  const time=link.querySelector('time')
  time.dataset.end=item.end
  time.title='Доступно до '+new Date(item.end).toLocaleString('ru-RU')
  time.setAttribute('aria-label',time.title)
  return link
}
let mineVersion=0
async function refreshMine(){
  if(id || document.hidden) return
  const version=++mineVersion
  const entries=Object.keys(localStorage).filter(k=>k.startsWith(key)).map(k=>({
    id:k.slice(key.length),owner:localStorage.getItem(k)
  })).filter(e=>/^[\w-]{24}$/.test(e.id) && /^[a-f0-9]{48}$/.test(e.owner))
  const items=[]
  try {
    for(let i=0;i<entries.length;i+=100){
      const batch=entries.slice(i,i+100)
      const res=await fetch('/mine',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(batch),redirect:'error'})
      if(!res.ok) throw Error()
      const {now,bins}=await res.json()
      if(id || version!==mineVersion) return
      const active=new Set(bins.map(b=>b.id))
      for(const entry of batch){
        if(!active.has(entry.id) && localStorage.getItem(key+entry.id)===entry.owner) localStorage.removeItem(key+entry.id)
      }
      for(const b of bins) items.push({...b,end:Date.now()+b.expires-now})
    }
    items.sort((a,b)=>b.seq-a.seq)
    const focused=$('mineList').contains(document.activeElement)?document.activeElement.href:null
    $('mineList').replaceChildren(...items.map(ownedRow))
    tickMine()
    if(focused) Array.from($('mineList').children).find(a=>a.href===focused)?.focus({preventScroll:true})
    if($('error').textContent==='Не удалось обновить список хранилищ') $('error').textContent=''
  } catch {
    if(!id && version===mineVersion) $('error').textContent='Не удалось обновить список хранилищ'
  }
}
function duration(n) {
  return n%1440===0 ? n/1440+' дн.' : n===60 ? '1 час' : n%60===0 ? n/60+' ч' : n+' мин'
}
function expire() {
  expired=true
  $('card').hidden=$('note').hidden=true
  $('new').hidden=false
  $('code').close()
  $('sendDialog').close()
  $('deletion').close()
  $('title').textContent='Ссылка недоступна'
  $('intro').textContent='Срок хранения истёк или ссылка неверна.'
  localStorage.removeItem(key+id)
}
function scanTime(ms,approx=false) {
  if(ms<1000) return approx?'меньше секунды':ms+' мс'
  if(ms<60000 && !approx) return (ms/1000).toLocaleString('ru-RU',{maximumFractionDigits:2})+' с'
  const seconds=Math.ceil(ms/1000)
  return seconds<60?seconds+' с':Math.floor(seconds/60)+' мин '+seconds%60+' с'
}
function updateScans(){
  for(const el of document.querySelectorAll('[data-scan-start]')){
    const elapsed=Math.max(0,performance.now()-Number(el.dataset.scanStart))
    const left=Number(el.dataset.estimate)-elapsed
    el.textContent=left>0?(left<1000?' · Осталось меньше секунды':' · Осталось примерно '+scanTime(left,true)):
      ' · Дольше ожидаемого, прошло '+scanTime(Math.floor(elapsed/1000)*1000,true)
  }
}
function tick() {
  if(!bin || expired) return
  updateScans()
  const n = Math.ceil((end-Date.now())/1000)
  if(n<=0) return expire()
  $('timer').innerHTML=icon('clock')+clockText(n)
}
function render(data) {
  $('mine').hidden=true
  config.limit=data.limit
  id=data.id
  bin=data
  end=Date.now()+bin.remaining
  $('card').hidden=$('new').hidden=$('share').hidden=false
  $('options').hidden=true
  $('drop').hidden=!bin.owner
  $('deleteBin').hidden=!bin.owner
  $('sendCode').hidden=!bin.owner
  $('receiveCode').hidden=true
  $('drop').classList.add('compact')
  $('pick').innerHTML=icon('plus')+'Добавить файлы'
  $('title').textContent=bin.owner?'Ссылка готова':'Файлы для скачивания'
  $('intro').textContent=bin.owner?'Отправьте ссылку или покажите QR-код':'Скачайте файлы до окончания срока хранения'
  $('link').value=(config.origin || location.origin)+'/b/'+id
  const used=bin.files.reduce((n,f)=>n+f.size,0)
  $('usage').textContent=bytes(used)+' из '+bytes(config.limit)
  $('meter').max=config.limit
  $('meter').value=used
  const available=bin.files.filter(f=>f.allowed).length
  $('fileCount').textContent='Файлы · '+bin.files.length
  $('zip').hidden=!available
  $('zip').href='/bins/'+id+'/all.zip'
  $('zipLabel').textContent=available===bin.files.length?'Скачать всё (ZIP)':'Скачать доступные (ZIP) · '+available
  $('list').replaceChildren(...bin.files.map(f=>{
    const row=document.createElement('div')
    row.className='file'
    row.innerHTML=icon('file')+'<span></span><a>'+icon('download')+'</a>'
    const name=row.querySelector('span')
    name.textContent=f.name
    const size=document.createElement('small')
    const labels={off:'Проверка отключена',pending:'Проверяется',clean:'Угроз не обнаружено',large:'Превышен лимит проверки',error:'Не удалось проверить',encrypted:'Архив с паролем',infected:'Обнаружена угроза, файл удалён'}
    const blocked=!f.allowed && !['infected','pending'].includes(f.scan)
    size.className=f.scan
    size.textContent=(f.scan==='infected'?'':bytes(f.size)+' · ')+labels[f.scan]+(blocked?' · Скачивание заблокировано':'')
    if(f.scan==='pending'){
      if(f.scanning){
        const countdown=document.createElement('span')
        countdown.dataset.scanStart=performance.now()-f.elapsedMs
        countdown.dataset.estimate=f.estimateMs
        size.append(countdown)
      } else {
        size.textContent=bytes(f.size)+' · В очереди · Проверка займёт '+(f.estimateMs>=1000?'примерно ':'')+scanTime(f.estimateMs,true)
      }
    } else if(f.scanMs!=null) {
      size.textContent+=(f.scan==='error'?' · Попытка заняла ':' · Проверка заняла ')+scanTime(f.scanMs)
    }
    name.append(size)
    const a=row.querySelector('a')
    if(bin.owner){
      const remove=document.createElement('button')
      remove.className='removeFile'
      remove.title='Удалить '+f.name
      remove.setAttribute('aria-label',remove.title)
      remove.innerHTML=icon('trash')
      remove.onclick=()=>askDelete(f)
      row.append(remove)
    }
    if(!f.allowed) {a.remove();return row}
    if(f.scan==='clean'){
      const badge=document.createElement('span')
      badge.className='verified'
      badge.title='Проверено ClamAV. Угроз не обнаружено'
      badge.setAttribute('role','img')
      badge.setAttribute('aria-label',badge.title)
      badge.innerHTML=icon('shield')
      a.before(badge)
    }
    a.href='/bins/'+id+'/'+f.id
    a.download=f.name
    a.title='Скачать '+f.name
    return row
  }))
  if(!bin.files.length) $('list').append(Object.assign(document.createElement('p'),{textContent:'В хранилище пока нет файлов'}))
  tick()
}
async function refresh(afterDelete=false) {
  if(!id || expired || (deleting && !afterDelete)) return
  const previous=bin
  try {
    const data=await get('/bins/'+id)
    if(!expired && (afterDelete || (!deleting && bin===previous)) && (JSON.stringify(previous?.files)!==JSON.stringify(data.files) || previous?.limit!==data.limit)) render(data)
  } catch(e) { if(e.status===404) expire(); else report(e) }
}
async function init() {
  config=await get('/config')
  const saved=Number(localStorage.getItem('minutes'))
  const choices=[...new Set([15,30,60,180,360,720,1440,4320,10080,config.minutes,config.maxMinutes])].filter(n=>n<=config.maxMinutes).sort((a,b)=>a-b)
  for(const select of [$('ttl'),$('defaultTime')]){
    for(const n of choices) select.add(new Option(duration(n),n))
    select.value=choices.includes(saved)?saved:config.minutes
  }
  $('limit').textContent=bytes(config.limit)
  if(id) await refresh()
  else {
    $('card').hidden=false
    $('receiveCode').hidden=false
    refreshMine()
    setInterval(refreshMine,30000)
    setInterval(tickMine,1000)
    document.addEventListener('visibilitychange',refreshMine)
    window.addEventListener('storage',e=>{if(!e.key || e.key.startsWith(key)) refreshMine()})
    window.addEventListener('pageshow',e=>{if(e.persisted) refreshMine()})
  }
  setInterval(tick,1000)
  setInterval(refresh,10000)
  setInterval(()=>{if(bin?.files.some(f=>f.scan==='pending')) refresh()},1500)
}
function upload(file,signal,hasMore) {
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest()
    const params=new URLSearchParams({name:file.name,minutes:$('ttl').value})
    xhr.open('POST','/bins'+(id?'/'+id:'')+'?'+params)
    xhr.setRequestHeader('X-Owner',owner)
    xhr.responseType='json'
    const abort=()=>xhr.abort()
    signal.addEventListener('abort',abort,{once:true})
    xhr.onloadend=()=>signal.removeEventListener('abort',abort)
    xhr.onabort=()=>reject(signal.reason)
    xhr.upload.onload=()=>{
      // The server may already have saved the file. Keep its response and owner key.
      signal.removeEventListener('abort',abort)
      $('cancelUpload').hidden=!hasMore
      $('cancelUpload').textContent='Отменить очередь'
    }
    xhr.upload.onprogress=e=>{ if(e.lengthComputable) $('percent').value=e.loaded/e.total*100 }
    xhr.onload=()=>xhr.status===200 && xhr.response?.id ? resolve(xhr.response) : reject(Error(xhr.response?.error || 'Загрузка отклонена сервером'))
    xhr.onerror=()=>reject(Error('Не удалось загрузить файл. Проверьте соединение.'))
    xhr.send(file)
  })
}
async function add(files) {
  if(!files.length || busy || deleting || expired || !config || (id && !bin?.owner)) return
  const controller=new AbortController()
  const {signal}=controller
  $('cancelUpload').onclick=()=>{
    $('cancelUpload').disabled=true
    controller.abort()
  }
  $('uploadNotice').textContent=''
  $('deleteBin').disabled=true
  $('receiveCode').disabled=true
  busy=$('pick').disabled=$('ttl').disabled=true
  $('busy').hidden=false
  $('error').textContent=''
  owner ||= Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>x.toString(16).padStart(2,'0')).join('')
  const errors=[]
  const reveal=setTimeout(()=>$('busy').scrollIntoView({block:'nearest'}),300)
  try {
    for(const [index,file] of files.entries()) {
      if(signal.aborted) break
      $('cancelUpload').hidden=$('cancelUpload').disabled=false
      $('cancelUpload').textContent='Отменить'
      $('state').textContent=(files.length>1?'Загрузка '+(index+1)+' из '+files.length:'Загрузка')+' · '+file.name
      $('percent').value=0
      try {
        if(file.size+(bin?.files.reduce((n,f)=>n+f.size,0)||0)>config.limit) {
          config.limit=(await request('/config','GET',signal)).limit
          $('limit').textContent=bytes(config.limit)
          if(file.size+(bin?.files.reduce((n,f)=>n+f.size,0)||0)>config.limit) throw Error('Недостаточно места по этой ссылке')
        }
        const data=await upload(file,signal,index+1<files.length)
        if(!id) {
          history.replaceState(null,'','/b/'+data.id)
          localStorage.setItem(key+data.id,owner)
        }
        render(data)
      } catch(e) {
        if(e===signal.reason) break
        errors.push(file.name+' — '+e.message)
      }
    }
  } finally {
    clearTimeout(reveal)
    $('error').textContent=errors.join(' · ')
    busy=$('pick').disabled=$('ttl').disabled=false
    $('deleteBin').disabled=false
    $('receiveCode').disabled=false
    $('busy').hidden=true
    $('cancelUpload').onclick=null
    if(signal.aborted) $('uploadNotice').textContent='Загрузка отменена.'
  }
}
$('drop').onclick=e=>{if(e.target!==$('files')) $('files').click()}
$('files').onchange=e=>{add([...e.target.files]);e.target.value=''}
window.ondragover=e=>{ e.preventDefault();$('drop').classList.add('over') }
window.ondragleave=()=>$('drop').classList.remove('over')
window.ondrop=e=>{e.preventDefault();window.ondragleave();add([...e.dataTransfer.files])}
$('prefs').onclick=()=>{
  $('defaultTime').value=$('defaultTime').dataset.saved || $('defaultTime').value
  $('defaultTime').dataset.saved=$('defaultTime').value
  $('settings').showModal()
}
$('settings').onclose=()=>{
  if($('settings').returnValue==='save') {
    localStorage.setItem('minutes',$('defaultTime').value)
    $('defaultTime').dataset.saved=$('defaultTime').value
    if(!id) $('ttl').value=$('defaultTime').value
  }
  $('settings').returnValue=''
}
$('copy').onclick=async()=>{
  try { await navigator.clipboard.writeText($('link').value) }
  catch {
    $('link').select()
    if(!document.execCommand('copy')) return report(Error('Скопируйте выделенную ссылку вручную'))
  }
  $('copy').textContent='Скопировано'
  setTimeout(()=>$('copy').innerHTML=icon('copy')+'Копировать',1800)
}
$('qr').onclick=async()=>{
  const link=$('link').value
  try {
    $('matrix').src=await get('/qr?link='+encodeURIComponent(link))
    $('hint').textContent=['localhost','127.0.0.1','[::1]'].includes(new URL(link).hostname)?'Этот адрес работает только на компьютере. Откройте сервис по сетевому адресу или задайте PUBLIC_URL.':'Наведите камеру телефона на QR-код'
    $('code').showModal()
  } catch(e) {report(e)}
}
async function pairRequest(method,headers){
  const res=await fetch('/pair',{method,headers,redirect:'error',keepalive:method==='DELETE'||headers['X-Pair-Action']==='cancel',signal:AbortSignal.timeout(8000)})
  const data=await res.json()
  if(!res.ok) throw Object.assign(Error(data.error),{status:res.status})
  return data
}
let receiver,transfer
const receiveHint=$('receiveHint').textContent
const sendHint=$('sendHint').textContent
function browserKey(){
  const name='bincloud.pair.browser'
  if(!localStorage.getItem(name)){
    const value=Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>x.toString(16).padStart(2,'0')).join('')
    localStorage.setItem(name,value)
  }
  return localStorage.getItem(name)
}
function cancelReceive(){
  const current=receiver
  receiver=null
  if(!current) return
  clearInterval(current.timer)
  if(current.ticket) pairRequest('DELETE',{'X-Pair-Ticket':current.ticket}).catch(()=>{})
}
function endReceive(message){
  cancelReceive()
  $('pairCode').hidden=true
  $('pairWait').textContent=message
  $('renewPair').hidden=false
}
async function receive(){
  if(id || busy) return
  cancelReceive()
  const current=receiver={}
  $('renewPair').hidden=$('pairCode').hidden=true
  $('pairWait').textContent='Получаем код…'
  $('receiveHint').textContent=receiveHint
  $('receiveDialog').showModal()
  try {
    const {ticket,code,ttl}=await pairRequest('POST',{'X-Pair-Action':'receive','X-Pair-Browser':browserKey()})
    if(current!==receiver) return pairRequest('DELETE',{'X-Pair-Ticket':ticket}).catch(()=>{})
    current.ticket=ticket
    $('pairCode').textContent=code.slice(0,3)+' '+code.slice(3)
    $('pairCode').hidden=false
    const until=Date.now()+ttl
    async function poll(){
      const seconds=Math.ceil((until-Date.now())/1000)
      if(seconds<=0) return endReceive('Время ожидания истекло.')
      $('pairWait').textContent=(current.confirming?'Ждём подтверждения':'Ожидаем ссылку')+' · '+clockText(seconds).slice(3)
      if(current.checking) return
      current.checking=true
      try{
        const data=await pairRequest('GET',{'X-Pair-Ticket':ticket})
        if(receiver!==current || !$('receiveDialog').open) return
        if(data.confirming){
          current.confirming=true
          $('receiveHint').textContent='Запрос получен. Подтвердите передачу на отправляющем устройстве. Если вы не ждали запрос, нажмите «Отмена».'
        }
        if(/^[\w-]{24}$/.test(data.id)){
          current.ticket=null
          cancelReceive()
          location.assign('/b/'+data.id)
        }
      }catch(e){
        if(receiver!==current) return
        if(e.status===410) endReceive(e.message)
        else $('pairWait').textContent='Нет связи. Повторяем запрос…'
      }finally{current.checking=false}
    }
    current.timer=setInterval(poll,1000)
    poll()
  }catch(e){
    if(current===receiver) endReceive(e.status?e.message:'Не удалось получить код. Проверьте соединение.')
  }
}
$('receiveCode').onclick=$('renewPair').onclick=receive
$('receiveDialog').onclose=cancelReceive
$('cancelPair').onclick=()=>$('receiveDialog').close()
window.addEventListener('pagehide',()=>{
  cancelReceive()
  cancelTransfer()
  $('sendDialog').close()
  $('receiveDialog').close()
})
function cancelTransfer(){
  const pending=transfer
  transfer=null
  if(pending?.proof && !pending.submitting) sendAction(pending,'cancel').catch(()=>{})
}
function sendAction(pending,action){
  return pairRequest('POST',{'X-Pair-Action':action,'X-Pair-Code':pending.code,'X-Pair-Bin':id,
    'X-Owner':owner,'X-Pair-Proof':pending.proof||''})
}
$('sendDialog').onclose=cancelTransfer
$('sendCode').onclick=()=>{
  $('pairForm').reset()
  $('pairInput').readOnly=false
  $('sendHint').textContent=sendHint
  $('submitPair').textContent='Продолжить'
  $('pairInput').hidden=$('submitPair').hidden=false
  $('cancelSend').textContent='Отмена'
  $('pairResult').removeAttribute('data-error')
  $('pairResult').removeAttribute('data-sent')
  $('pairResult').textContent='Получатель сможет только скачивать файлы.'
  $('sendDialog').showModal()
  $('pairInput').focus()
}
$('cancelSend').onclick=()=>$('sendDialog').close()
$('pairInput').oninput=e=>{e.target.value=e.target.value.replace(/\s/g,'')}
$('pairForm').onsubmit=async e=>{
  e.preventDefault()
  if(!bin?.owner || expired || $('submitPair').disabled || $('submitPair').hidden) return
  $('submitPair').disabled=$('sendCode').disabled=true
  const result=$('pairResult')
  const pending=transfer??={code:$('pairInput').value}
  const confirming=!!pending.proof
  pending.submitting=true
  $('pairInput').readOnly=true
  try{
    const data=await sendAction(pending,confirming?'confirm':'send')
    if(transfer!==pending || !$('sendDialog').open){
      if(data.proof) sendAction({...pending,proof:data.proof},'cancel').catch(()=>{})
      return
    }
    result.removeAttribute('data-error')
    if(!confirming){
      pending.proof=data.proof
      $('sendHint').textContent='Сверьте код с экраном получателя.'
      $('pairInput').value=pending.code.slice(0,3)+' '+pending.code.slice(3)
      result.textContent='Подтвердите передачу, только если на нужном устройстве появилось сообщение «Запрос получен».'
      $('submitPair').textContent='Передать'
      $('cancelSend').focus()
      return
    }
    transfer=null
    $('sendHint').textContent=''
    result.dataset.sent=''
    result.textContent='Ссылка передана. Хранилище откроется на другом устройстве.'
    $('pairInput').hidden=$('submitPair').hidden=true
    $('cancelSend').textContent='Готово'
  }catch(e){
    result.dataset.error=''
    result.textContent=e.status?e.message:'Не удалось передать ссылку. Проверьте соединение.'
    if(!confirming || e.status===410){
      transfer=null
      $('pairInput').readOnly=false
      $('pairInput').value=pending.code
      $('pairInput').select()
      $('sendHint').textContent=sendHint
      $('submitPair').textContent='Продолжить'
    }
  }finally{
    pending.submitting=false
    $('submitPair').disabled=$('sendCode').disabled=false
  }
}
init().catch(report)
