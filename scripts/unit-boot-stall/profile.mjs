/** node profile.mjs <file.cpuprofile>: milliseconds by function, own time first, then including what it called. */
import fs from 'node:fs'
const p=JSON.parse(fs.readFileSync(process.argv[2])),by=new Map(p.nodes.map(n=>[n.id,n])),parent=new Map();for(const n of p.nodes)for(const c of n.children||[])parent.set(c,n.id)
const self=new Map();let total=0;p.samples.forEach((s,i)=>{const d=p.timeDeltas[i]/1000;self.set(s,(self.get(s)||0)+d);total+=d})
const name=n=>`${n.callFrame.functionName||'(anon)'} ${n.callFrame.url.split('/').slice(-3).join('/')}:${n.callFrame.lineNumber+1}`
const agg=(f)=>{const m=new Map();for(const[id,ms]of self){for(const k of f(id))m.set(k,(m.get(k)||0)+ms)}return[...m].sort((a,b)=>b[1]-a[1])}
console.log('total ms',Math.round(total));console.log('--self');for(const[k,v]of agg(id=>[name(by.get(id))]).slice(0,22))console.log(Math.round(v),k)
console.log('--inclusive');for(const[k,v]of agg(id=>{const s=new Set();for(let c=id;c;c=parent.get(c))s.add(name(by.get(c)));return s}).slice(0,45))console.log(Math.round(v),k)
