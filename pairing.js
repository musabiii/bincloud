import {randomBytes,randomInt} from 'node:crypto'
import {isIP} from 'node:net'

function fail(status,message){
  throw Object.assign(Error(message),{status})
}

// Only a configured reverse proxy may supply the client address.
export function clientIp(req,hops){
  const peer=req.socket.remoteAddress
  const forwarded=hops && req.headers['x-forwarded-for']?.split(',').at(-hops)?.trim()
  const address=forwarded && isIP(forwarded)?forwarded:peer
  if(isIP(address)!==6) return address
  const canonical=new URL('http://['+address+']/').hostname.slice(1,-1)
  if(!canonical.startsWith('::ffff:')) return canonical
  const [hi,lo]=canonical.slice(7).split(':').map(part=>parseInt(part,16))
  return [hi>>8,hi&255,lo>>8,lo&255].join('.')
}

const secret=()=>randomBytes(24).toString('base64url')
const ttl=120000
const cooldown=600000

export function createPairing(find,db,{now=Date.now,hops=0,draw=()=>randomInt(1000000)}={}){
  if(!Number.isInteger(hops) || hops<0 || hops>16) throw Error('TRUSTED_PROXY_HOPS')
  // Only reservations persist. Tickets, ownership and links never go in this table.
  db.exec('CREATE TABLE IF NOT EXISTS pair_codes(code TEXT PRIMARY KEY, until_ms INTEGER NOT NULL)')
  const reserve=db.prepare('INSERT OR IGNORE INTO pair_codes VALUES(?,?)')
  const release=db.prepare('DELETE FROM pair_codes WHERE until_ms<=?')
  const sessions=new Map()
  const codes=new Map()
  const attempts=new Map()
  function forget(session){
    sessions.delete(session.ticket)
    codes.delete(session.code)
  }
  function clean(){
    const time=now()
    for(const s of sessions.values()) if(s.end<=time) forget(s)
    for(const [key,times] of attempts) if(times.at(-1)<=time-60000) attempts.delete(key)
    release.run(time)
  }
  function rate(key,max){
    const time=now()
    const times=(attempts.get(key)||[]).filter(t=>t>time-60000)
    if(times.length>=max) fail(429,'Слишком много попыток. Подождите минуту.')
    times.push(time)
    attempts.set(key,times)
  }
  function issue(req){
    const browser=req.headers['x-pair-browser']
    if(!/^[a-f0-9]{48}$/.test(browser||'')) fail(400,'Не удалось определить браузер.')
    const ip=clientIp(req,hops)
    const active=[...sessions.values()].filter(s=>s.end>now())
    if(active.filter(s=>s.ip===ip && s.browser!==browser).length>=3)
      fail(429,'Для этого IP уже открыты три кода. Закройте один из них или дождитесь истечения срока.')
    if(active.length>=500 && !active.some(s=>s.browser===browser)) fail(429,'Попробуйте позже.')
    rate('receive:'+ip,10)
    rate('receive',120)
    clean()
    const end=now()+ttl
    let code
    do {code=String(draw()).padStart(6,'0')} while(!reserve.run(code,end+cooldown).changes)
    for(const s of sessions.values()) if(s.browser===browser) forget(s)
    const ticket=secret()
    const session={code,ticket,end,browser,ip}
    sessions.set(ticket,session)
    codes.set(code,session)
    return {code,ticket,ttl}
  }
  function handle(req){
    const {method,headers}=req
    const action=headers['x-pair-action']
    if(method==='POST' && action==='receive') return issue(req)
    if(method==='POST' && ['send','confirm','cancel'].includes(action)){
      const id=headers['x-pair-bin']
      const bin=id && find(id)
      if(!bin || bin.owner!==headers['x-owner']) fail(403,'Передать ссылку может только создатель действующего хранилища.')
      const s=codes.get(headers['x-pair-code'])
      if(action==='send'){
        rate('bin:'+id,6)
        rate('send',120)
        if(!s || s.bin || s.end<=now()) fail(404,'Код неверный или уже недействителен.')
        s.bin=id
        s.proof=secret()
        return {proof:s.proof}
      }
      if(!s || s.end<=now() || s.bin!==id || !s.proof || s.proof!==headers['x-pair-proof'])
        fail(410,'Код больше не действует. Получите новый код.')
      if(action==='cancel'){
        forget(s)
        return {cancelled:true}
      }
      if(!s.seen) fail(409,'Дождитесь сообщения на принимающем устройстве и подтвердите ещё раз.')
      delete s.proof
      s.confirmed=true
      return {sent:true}
    }
    if(method!=='GET' && method!=='DELETE') fail(405,'Метод недоступен')
    const s=sessions.get(headers['x-pair-ticket'])
    if(!s || s.end<=now()) fail(410,'Код больше не действует.')
    if(method==='DELETE'){
      forget(s)
      return {cancelled:true}
    }
    if(!s.bin) return {waiting:true}
    if(!s.confirmed){
      s.seen=true
      return {confirming:true}
    }
    forget(s)
    if(!find(s.bin)) fail(410,'Хранилище уже недоступно.')
    return {id:s.bin}
  }
  return {handle,clean}
}
