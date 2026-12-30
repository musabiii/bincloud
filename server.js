import http from 'node:http'
import fs from 'node:fs'
import {join} from 'node:path'
import {randomBytes, timingSafeEqual, createHash, scrypt} from 'node:crypto'
import {promisify} from 'node:util'
import {DatabaseSync} from 'node:sqlite'
import {pipeline} from 'node:stream/promises'
import QRCode from 'qrcode'
import {ZipFile} from 'yazl'
import {antivirus} from './antivirus.js'
import {createPairing} from './pairing.js'

const env = process.env
function number(key, fallback) {
  const value = Number(env[key] ?? fallback)
  if (!Number.isSafeInteger(value) || value <= 0) throw Error(key)
  return value
}
const MB = 1048576
const origin = env.PUBLIC_URL ? new URL(env.PUBLIC_URL).origin : ''
if(origin && !/^https?:\/\//.test(origin)) throw Error('PUBLIC_URL must use HTTP or HTTPS')
const site=origin?origin.replaceAll('&','&amp;')+'/':''
const dir = env.DATA_DIR || 'data'
const blob = id => join(dir,'bincloud-'+id+'.blob')
fs.mkdirSync(dir, {recursive:true})
const db = new DatabaseSync(join(dir,'index.sqlite'))
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS limits(id INTEGER PRIMARY KEY, perBin INTEGER, total INTEGER);
CREATE TABLE IF NOT EXISTS retention(id INTEGER PRIMARY KEY, minutes INTEGER, maxMinutes INTEGER);
CREATE TABLE IF NOT EXISTS credentials(id INTEGER PRIMARY KEY, salt TEXT, digest BLOB);
CREATE TABLE IF NOT EXISTS bins(id TEXT PRIMARY KEY, owner TEXT, expires INTEGER);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, bin TEXT REFERENCES bins(id) ON DELETE CASCADE, name TEXT, size INTEGER);
CREATE INDEX IF NOT EXISTS by_bin ON files(bin);`)
const query = sql => db.prepare(sql)
const scanner = antivirus(db,blob)
const token = () => randomBytes(18).toString('base64url')
const saved = query('SELECT * FROM limits WHERE id=1').get()
const retention = query('SELECT * FROM retention WHERE id=1').get()
let maxMinutes = retention?.maxMinutes ?? number('MAX_MINUTES',10080)
let minutes = retention?.minutes ?? Math.min(maxMinutes,number('DEFAULT_MINUTES',60))
let limit = (saved?.perBin ?? number('MAX_MB',1024))*MB
let capacity = (saved?.total ?? number('TOTAL_MB',20480))*MB
function adminPassword() {
  if (env.ADMIN_PASSWORD) return env.ADMIN_PASSWORD
  const path = join(dir,'admin-password.txt')
  if (!fs.existsSync(path)) fs.writeFileSync(path,token(),{flag:'wx',mode:0o600})
  return fs.readFileSync(path,'utf8').trim()
}
const hash = value => createHash('sha256').update(value).digest()
const derive = promisify(scrypt)
let credential = query('SELECT salt,digest FROM credentials WHERE id=1').get()
let expected
if (!credential) {
  const password = adminPassword()
  if (!password) throw Error('Empty admin password')
  expected = hash(encodeURIComponent(password))
}
let checks=0
async function authenticate(key) {
  if (!expected && key) {
    check(checks<4,429,'Повторите вход через несколько секунд')
    const saved=credential
    checks++
    try {
      const digest=await derive(key,saved.salt,32)
      if (saved===credential && timingSafeEqual(digest,saved.digest)) expected=hash(key)
    } finally { checks-- }
  }
  check(expected && timingSafeEqual(hash(key),expected),401,'Неверный пароль')
}
async function changePassword(req,key) {
  check(Number(req.headers['content-length'])<=8192,400,'Проверьте длину пароля')
  const chunks=[]
  for await (const chunk of req) chunks.push(chunk)
  let data
  try { data=JSON.parse(Buffer.concat(chunks).toString()) } catch {}
  check(typeof data?.current==='string' && encodeURIComponent(data.current)===key,400,'Текущий пароль неверен')
  const next=data.next
  check(typeof next==='string' && next.trim().length>=12 && next.length<=256 && next!==data.current,400,'Введите другой пароль длиной от 12 до 256 символов')
  const encoded=encodeURIComponent(next)
  const salt=token()
  const digest=await derive(encoded,salt,32)
  check(timingSafeEqual(hash(key),expected),401,'Пароль уже изменён')
  query('INSERT OR REPLACE INTO credentials VALUES(1,?,?)').run(salt,digest)
  credential={salt,digest}
  expected=hash(encoded)
  return {changed:true}
}
async function admin(req,url) {
  const key=req.headers['x-admin'] || ''
  await authenticate(key)
  const path = url.pathname
  const params = url.searchParams
  if (path==='/api/admin/antivirus' && req.method==='PUT') return scanner.save(params)
  if (path==='/api/admin/antivirus' && req.method==='GET') return scanner.status()
  if (path==='/api/admin/retry' && req.method==='POST') {
    scanner.retry()
    return {ok:true}
  }
  if (req.method==='PUT' && path==='/api/admin/password') return changePassword(req,key)
  if (req.method==='PUT' && path==='/api/admin/retention') {
    const normal=Number(params.get('minutes'))
    const maximum=Number(params.get('maxMinutes'))
    check(Number.isInteger(normal) && Number.isInteger(maximum) && normal>=1 && maximum<=100000000 && normal<=maximum,400,'Укажите целые минуты от 1 до 100 000 000. Срок по умолчанию не должен превышать максимальный.')
    query('INSERT OR REPLACE INTO retention VALUES(1,?,?)').run(normal,maximum)
    minutes=normal
    maxMinutes=maximum
    return {minutes,maxMinutes}
  }
  if (req.method==='PUT' && path==='/api/admin/limits') {
    const perBin = Number(params.get('perBin'))
    const total = Number(params.get('total'))
    check([perBin,total].every(n=>n>0 && Number.isSafeInteger(n) && Number.isSafeInteger(n*MB)) && perBin<=total,400,'Укажите целые МБ. Лимит ссылки не должен превышать общий объём.')
    query('INSERT OR REPLACE INTO limits VALUES(1,?,?)').run(perBin,total)
    limit = perBin*MB
    capacity = total*MB
    return {perBin,total}
  }
  const match = path.match(/^\/api\/admin\/([\w-]{24})$/)
  if (req.method==='DELETE' && match) {
    const id = match[1]
    check(find(id),404,'Хранилище уже недоступно')
    const files = list(id)
    check(files.length===Number(params.get('count')),409,'Состав хранилища изменился. Обновите список.')
    removeContent(id,files)
    return {deleted:id}
  }
  check(req.method==='GET' && path==='/api/admin',404,'Нет такой страницы')
  const now=Date.now()
  const stats=query(`SELECT count(DISTINCT b.id) AS count, count(f.id) AS files,
    coalesce(sum(f.size),0) AS used FROM bins b LEFT JOIN files f ON b.id=f.bin WHERE b.expires>?`).get(now)
  const pages=Math.max(1,Math.ceil(stats.count/25))
  const page=Math.min(pages,Math.max(1,parseInt(params.get('page'),10)||1))
  const bins=query(`SELECT b.id,b.expires,count(f.id) AS count,coalesce(sum(f.size),0) AS size
    FROM bins b LEFT JOIN files f ON b.id=f.bin WHERE b.expires>?
    GROUP BY b.id ORDER BY b.rowid DESC LIMIT 25 OFFSET ?`).all(now,(page-1)*25)
  return {stats,bins,page,pages,perBin:limit/MB,total:capacity/MB,minutes,maxMinutes,antivirus:scanner.settings}
}
const pending = new Map()
const list = id => query('SELECT id,name,size,scan,scanMs FROM files WHERE bin=? ORDER BY rowid').all(id).map(scanner.visible)
const find = id => query('SELECT * FROM bins WHERE id=? AND expires>?').get(id,Date.now())
const pairing=createPairing(find,db,{hops:Number(env.TRUSTED_PROXY_HOPS??0)})
const summary=query(`SELECT b.id,b.rowid AS seq,b.expires,count(f.id) AS count,
  coalesce(sum(f.size),0) AS size,
  (SELECT name FROM files WHERE bin=b.id ORDER BY rowid LIMIT 1) AS name
  FROM bins b LEFT JOIN files f ON f.bin=b.id
  WHERE b.id=? AND b.owner=? AND b.expires>? GROUP BY b.id`)
async function ownedBins(req) {
  check(Number(req.headers['content-length'])<=16384,413,'Слишком большой запрос')
  const chunks=[]
  for await(const chunk of req) chunks.push(chunk)
  let entries
  try {entries=JSON.parse(Buffer.concat(chunks).toString())} catch {}
  check(Array.isArray(entries) && entries.length<=100,400,'Некорректный список хранилищ')
  const now=Date.now()
  const bins=[]
  for(const entry of entries){
    check(typeof entry?.id==='string' && typeof entry.owner==='string',400,'Некорректный ключ')
    const bin=summary.get(entry.id,entry.owner,now)
    if(bin) bins.push(bin)
  }
  return {now,bins}
}
const revision=files=>hash(files.map(f=>f.id).join(',')).toString('hex')
function removeContent(id,files,fileId){
  if(fileId){
    files=files.filter(f=>f.id===fileId)
    check(files.length,404,'Файл уже недоступен')
    query('DELETE FROM files WHERE bin=? AND id=?').run(id,fileId)
  } else {
    query('DELETE FROM bins WHERE id=?').run(id)
  }
  for(const file of files){
    try {fs.rmSync(blob(file.id),{force:true})} catch(e){console.error(e.message)}
  }
}
function clean() {
  pairing.clean()
  query('DELETE FROM bins WHERE expires <= ?').run(Date.now())
  const live = new Set(query("SELECT id FROM files WHERE scan!='infected'").all().map(f=>f.id))
  for (const name of fs.readdirSync(dir)) {
    const id = /^bincloud-([\w-]{24})\.blob$/.exec(name)?.[1]
    if (id && !pending.has(id) && !live.has(id)) {
      try { fs.unlinkSync(blob(id)) } catch(e) { console.error(e.message) }
    }
  }
}
clean()
setInterval(clean,30000).unref()
function check(condition,status,message) {
  if (!condition) throw Object.assign(Error(message),{status})
}
async function upload(req,id,url) {
  const owner = req.headers['x-owner']
  check(/^[a-f0-9]{48}$/.test(owner || ''),403,'Нет ключа владельца')
  const bin = id && find(id)
  check(!id || bin,404,'Ссылка недоступна')
  check(!bin || bin.owner === owner,403,'Добавлять файлы может только владелец')
  const name = url.searchParams.get('name')?.replace(/[\\/\x00-\x1f\x7f]/g,'_')
  check(name && name.length<=255,400,'Некорректное имя файла')
  const ttl = Number(url.searchParams.get('minutes') ?? minutes)
  check(id || (Number.isInteger(ttl) && ttl>=1 && ttl<=maxMinutes),400,'Проверьте срок хранения. Максимум — '+maxMinutes+' мин. Обновите страницу для выбора нового срока.')
  const size = Number(req.headers['content-length'])
  check(Number.isSafeInteger(size) && size>=0,411,'Не указан размер')
  const active = [...pending.values()]
  const current = id ? [...list(id),...active.filter(f=>f.bin===id)] : []
  const sum = files => files.reduce((n,f)=>n+f.size,0)
  check(current.length<200 && sum(current)+size<=limit,413,'Превышен лимит ссылки')
  const total = query('SELECT SUM(size) AS bytes, COUNT(*) AS count FROM files').get()
  check(total.count+active.length<50000 && total.bytes+sum(active)+size<=capacity,507,'Хранилище заполнено')
  const file = token()
  const key = id || token()
  pending.set(file,{bin:key,size})
  const output=fs.createWriteStream(blob(file),{flags:'wx'})
  let created=false
  output.once('open',()=>{created=true})
  let saved=false
  try {
    await pipeline(req,output)
    check(!id || find(id),410,'Срок хранения истёк')
    db.exec('BEGIN')
    try {
      if (!id) query('INSERT INTO bins VALUES (?,?,?)').run(key,owner,Date.now()+ttl*60000)
      query('INSERT INTO files(id,bin,name,size,scan) VALUES (?,?,?,?,?)').run(file,key,name,size,scanner.initial(size))
      db.exec('COMMIT')
      saved=true
    } catch(e) { db.exec('ROLLBACK'); throw e }
    scanner.wake()
    return key
  } finally {
    pending.delete(file)
    const discard=()=>{
      if(!created) return
      try {fs.rmSync(blob(file),{force:true})} catch(e){console.error(e.message)}
    }
    if(!saved){
      if(output.closed) discard()
      else output.once('close',discard)
    }
  }
}
function archiveName(original,used) {
  let name=original.normalize().replace(/[\\/:*?"<>|]/g,'_').trim().replace(/[. ]+$/,'') || 'file'
  if(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) name='_'+name
  const dot=name.lastIndexOf('.')
  const ext=dot>0 && name.length-dot<=32?name.slice(dot):''
  let stem=name.slice(0,name.length-ext.length)
  for(let n=1;;n++){
    const tail=(n===1?'':' ('+n+')')+ext
    while(Buffer.byteLength(stem+tail)>255) stem=stem.replace(/.$/su,'')
    const entry=stem+tail
    if(!used.has(entry.toLowerCase())){
      used.add(entry.toLowerCase())
      return entry
    }
  }
}
async function downloadZip(res,id,files) {
  const available=files.filter(f=>f.allowed)
  check(available.length,403,'Нет доступных файлов для архива')
  const archive=new ZipFile()
  const used=new Set()
  let current
  archive.on('error',err=>archive.outputStream.destroy(err))
  archive.outputStream.on('close',()=>current?.destroy())
  res.writeHead(200,{'Content-Type':'application/zip',
    'Content-Disposition':'attachment; filename="BinCloud-'+id.slice(0,8)+'.zip"'})
  const finished=pipeline(archive.outputStream,res)
  for(const file of available){
    archive.addReadStreamLazy(archiveName(file.name,used),{size:file.size,compressionLevel:1},open=>{
      if(archive.outputStream.destroyed) return
      const live=query('SELECT scan FROM files WHERE id=?').get(file.id)
      if(!live || !scanner.visible(live).allowed) return open(Error('Файл недоступен'))
      current=fs.createReadStream(blob(file.id))
      current.on('error',err=>archive.outputStream.destroy(err))
      open(null,current)
    })
  }
  archive.end()
  await finished
}
const assets = {'/':'text/html','/admin.html':'text/html','/admin.js':'text/javascript','/admin.css':'text/css','/app.js':'text/javascript','/style.css':'text/css','/folder.svg':'image/svg+xml','/favicon.svg':'image/svg+xml'}
const server = http.createServer(async (req,res)=>{
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
  function send(data,status=200) {
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
    res.end(JSON.stringify(data))
  }
  try {
    const url = new URL(req.url,'http://localhost')
    const path = url.pathname
    if(path!=='/' && path!=='/robots.txt' && path!=='/sitemap.xml' && (!Object.hasOwn(assets,path) || path==='/admin.html')){
      res.setHeader('X-Robots-Tag','noindex, nofollow')
    }
    if (path.startsWith('/api/admin')) return send(await admin(req,url))
    if (path==='/pair') return send(pairing.handle(req))
    if (path==='/mine' && req.method==='POST') return send(await ownedBins(req))
    if (req.method==='GET') {
      if(path==='/robots.txt'){
        res.setHeader('Content-Type','text/plain; charset=utf-8')
        return res.end('User-agent: *\nAllow: /\n'+(origin?'Sitemap: '+origin+'/sitemap.xml\n':''))
      }
      if(path==='/sitemap.xml' && site){
        res.setHeader('Content-Type','application/xml; charset=utf-8')
        return res.end(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${site}</loc></url></urlset>`)
      }
      const asset = path==='/admin' ? '/admin.html' : /^\/b\/[\w-]{24}$/.test(path) ? '/' : path
      if (Object.hasOwn(assets,asset)) {
        res.setHeader('Content-Type',assets[asset]+'; charset=utf-8')
        if(path==='/' && site){
          const html=fs.readFileSync('public/index.html','utf8')
          return res.end(html.replace('<!-- site-url -->',()=>`<link rel="canonical" href="${site}"><meta property="og:url" content="${site}">`))
        }
        return res.end(fs.readFileSync('public'+(asset==='/'?'/index.html':asset)))
      }
      if (path==='/config') return send({limit,minutes,maxMinutes,origin})
      if (path==='/qr') {
        const link = new URL(url.searchParams.get('link'),'http://localhost')
        check(['http:','https:'].includes(link.protocol) && /^\/b\/[\w-]{24}$/.test(link.pathname) && find(link.pathname.slice(3)),404,'Нет ссылки')
        return send(await QRCode.toDataURL(link.origin+link.pathname,{width:420}))
      }
    }
    const match = path.match(/^\/bins(?:\/([\w-]{24})(?:\/([\w-]{24}|all\.zip))?)?$/)
    check(match,404,'Нет такой страницы')
    let [,id,file] = match
    if (req.method==='POST' && !file) id = await upload(req,id,url)
    else check(req.method==='GET' || req.method==='DELETE',405,'Метод недоступен')
    const bin = find(id || '')
    check(bin,404,'Ссылка недоступна')
    const files = list(id)
    const owner=bin.owner===req.headers['x-owner']
    if(req.method==='DELETE'){
      check(owner,403,'Удалять файлы и хранилище может только создатель')
      if(!file) check(url.searchParams.get('revision')===revision(files),409,'Состав хранилища изменился. Проверьте список и повторите удаление.')
      removeContent(id,files,file)
      return send({deleted:file || id})
    }
    if (file==='all.zip') return await downloadZip(res,id,files)
    if (!file) return send({id,limit,expires:bin.expires,remaining:bin.expires-Date.now(),files,owner,revision:owner?revision(files):undefined})
    const item = files.find(f=>f.id===file)
    check(item,404,'Файл недоступен')
    check(item.allowed,403,'Скачивание заблокировано антивирусной политикой')
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':item.size,
      'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(item.name).replace(/'/g,'%27')})
    await pipeline(fs.createReadStream(blob(file)),res)
  } catch(e) {
    if (!e.status && !req.aborted) console.error(e.message)
    if (!res.headersSent) send({error:e.status?e.message:'Ошибка сервера'},e.status||500)
  }
})
server.requestTimeout = 3600000
server.listen(Number(env.PORT ?? 3000),env.HOST || '0.0.0.0',()=>console.log('BinCloud http://localhost:'+server.address().port))
