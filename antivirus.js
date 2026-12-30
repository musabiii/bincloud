import fs from 'node:fs'
import net from 'node:net'
import {once} from 'node:events'

const host=process.env.CLAMAV_HOST || '127.0.0.1'
const port=Number(process.env.CLAMAV_PORT || 3310)

// clamd INSTREAM frames start with a 32-bit big-endian byte count.
async function command(path) {
  const socket=net.createConnection({host,port})
  const timeout=setTimeout(()=>socket.destroy(Error('ClamAV timeout')),path?240000:3500)
  const reply=new Promise((resolve,reject)=>{
    let response=''
    socket.on('error',reject)
    socket.on('close',()=>reject(Error('Incomplete ClamAV response')))
    socket.on('data',chunk=>{
      response+=chunk.toString()
      if(response.length>4096) socket.destroy(Error('Invalid ClamAV response'))
      else if(response.includes('\0')) resolve(response.split('\0')[0].trim())
    })
  })
  async function send(){
    await once(socket,'connect')
    socket.write(path?'zINSTREAM\0':'zVERSION\0')
    if(!path) return
    for await(const chunk of fs.createReadStream(path)) {
      if(socket.destroyed) throw Error('ClamAV disconnected')
      const header=Buffer.alloc(4)
      header.writeUInt32BE(chunk.length)
      socket.write(header)
      if(!socket.write(chunk)) await once(socket,'drain')
    }
    socket.write(Buffer.alloc(4))
  }
  try {
    const [,result]=await Promise.all([send(),reply])
    return result
  } finally {clearTimeout(timeout);socket.destroy()}
}

export function antivirus(db,blob) {
  const sql=s=>db.prepare(s)
  db.exec(`CREATE TABLE IF NOT EXISTS antivirus(id INTEGER PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS threats(id INTEGER PRIMARY KEY, time INTEGER, bin TEXT, name TEXT, signature TEXT);`)
  if(!sql("PRAGMA table_info(files)").all().some(c=>c.name==='scan')){
    db.exec(`ALTER TABLE files ADD COLUMN scan TEXT NOT NULL DEFAULT 'off'`)
  }
  if(!sql('PRAGMA table_info(files)').all().some(c=>c.name==='scanMs')){
    db.exec('ALTER TABLE files ADD COLUMN scanMs INTEGER')
  }
  db.exec('CREATE INDEX IF NOT EXISTS scan_queue ON files(scan)')
  let settings=JSON.parse(sql('SELECT settings FROM antivirus WHERE id=1').get()?.settings || 'null') ??
    {enabled:false,maxMB:100,blockUnknown:true,blockEncrypted:true}
  let running=false, active=null
  // Estimate fixed request latency separately from the time per MiB.
  let overhead=150, perMB=100
  function learn(size,ms){
    if(size<65536) overhead=0.8*overhead+0.2*ms
    if(size>=1048576) perMB=0.8*perMB+0.2*Math.max(1,(ms-overhead)*1048576/size)
  }
  const recent=sql("SELECT size,scanMs FROM files WHERE scan='clean' AND scanMs IS NOT NULL ORDER BY rowid DESC LIMIT 50").all()
  for(const sample of recent.reverse()) learn(sample.size,sample.scanMs)
  const estimate=size=>Math.min(240000,Math.ceil(overhead+size/1048576*perMB))
  const queue=sql(`SELECT f.id,f.bin,f.name,f.size FROM files f JOIN bins b ON b.id=f.bin
    WHERE f.scan='pending' AND b.expires>? ORDER BY f.rowid LIMIT 1`)
  const setState=sql('UPDATE files SET scan=?,scanMs=? WHERE id=?')
  function initial(size){
    if(!settings.enabled) return 'off'
    return size>settings.maxMB*1048576?'large':'pending'
  }
  function visible(file){
    const status=file.scan
    let allowed=status==='clean' || !settings.enabled
    if(status==='infected') allowed=false
    else if(status==='encrypted') allowed=!settings.blockEncrypted && (!settings.enabled || !settings.blockUnknown)
    else if(settings.enabled && ['large','error','off'].includes(status)) allowed=!settings.blockUnknown
    if(status==='pending'){
      const scanning=active?.id===file.id
      const elapsed=scanning?performance.now()-active.start:0
      return {...file,allowed,scanning,elapsedMs:Math.floor(elapsed),estimateMs:estimate(file.size)}
    }
    return {...file,allowed}
  }
  function detected(file,signature,ms){
    db.exec('BEGIN')
    try {
      sql("UPDATE files SET scan='infected',size=0,scanMs=? WHERE id=?").run(ms,file.id)
      sql('INSERT INTO threats(time,bin,name,signature) VALUES(?,?,?,?)').run(Date.now(),file.bin,file.name,signature)
      sql('DELETE FROM threats WHERE id <= (SELECT max(id) FROM threats)-500').run()
      db.exec('COMMIT')
    } catch(e){db.exec('ROLLBACK');throw e}
    try {fs.unlinkSync(blob(file.id))} catch(e){console.error(e.message)}
  }
  async function work(){
    if(running || !settings.enabled) return
    running=true
    try {
      while(settings.enabled) {
        const file=queue.get(Date.now())
        if(!file) break
        let result
        active={id:file.id,start:performance.now()}
        try {result=await command(blob(file.id))} catch {result=''}
        const ms=Math.max(1,Math.round(performance.now()-active.start))
        active=null
        if(!sql('SELECT id FROM files WHERE id=?').get(file.id)) continue
        const signature=/^stream: (.+) FOUND$/.exec(result)?.[1]
        if(signature && !/^Heuristics\.(Encrypted|Limits\.Exceeded)/i.test(signature)) {
          detected(file,signature,ms)
        } else if(/^Heuristics\.Encrypted/i.test(signature || '')) {
          setState.run('encrypted',ms,file.id)
        } else if(result==='stream: OK') {
          setState.run('clean',ms,file.id)
          learn(file.size,ms)
        } else {
          const state=initial(file.size)
          setState.run(state==='pending'?'error':state,state==='pending'?ms:null,file.id)
          if(!result) {
            sql("UPDATE files SET scan='error' WHERE scan='pending'").run()
            break
          }
        }
      }
    } finally {running=false}
  }
  const wake=()=>work().catch(e=>console.error(e.message))
  function retry(){
    if(!settings.enabled) return
    sql("UPDATE files SET scan='pending',scanMs=NULL WHERE scan='error'").run()
    wake()
  }
  function save(params){
    const maxMB=Number(params.get('maxMB'))
    const flags=['enabled','blockUnknown','blockEncrypted']
    if(!Number.isInteger(maxMB) || maxMB<1 || maxMB>1024 || flags.some(k=>!['0','1'].includes(params.get(k))))
      throw Object.assign(Error('Лимит проверки — от 1 до 1024 МБ'),{status:400})
    const next={maxMB,...Object.fromEntries(flags.map(k=>[k,params.get(k)==='1']))}
    db.exec('BEGIN')
    try {
      sql('INSERT OR REPLACE INTO antivirus VALUES(1,?)').run(JSON.stringify(next))
      sql(`UPDATE files SET scanMs=NULL,scan=CASE WHEN ?=0 THEN 'off' WHEN size>? THEN 'large' ELSE 'pending' END
        WHERE scan IN ('off','pending','error','large')`).run(+next.enabled,maxMB*1048576)
      db.exec('COMMIT')
    } catch(e){db.exec('ROLLBACK');throw e}
    settings=next
    wake()
    return settings
  }
  async function status(){
    let version=''
    try {version=await command()} catch {}
    const [engine,revision,date]=version.split('/')
    const online=engine.startsWith('ClamAV ')
    return {online,engine:online?engine:null,revision,date,
      threats:sql('SELECT time,bin,name,signature FROM threats ORDER BY id DESC LIMIT 500').all(),
      counts:sql('SELECT scan,count(*) AS n FROM files GROUP BY scan').all()}
  }
  setInterval(retry,60000).unref()
  setImmediate(retry)
  return {initial,visible,wake,save,status,retry,get settings(){return settings}}
}
